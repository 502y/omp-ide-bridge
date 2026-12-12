/**
 * Host-agnostic orchestration: lockfile discovery, (re)connect, state cache,
 * per-turn focus injection, and JSON-RPC tool proxying.
 *
 * No OMP imports — this module is driven by index.ts inside the agent and by
 * tests against a mock IDE server.
 */

import { isAbsolute, resolve, win32 } from "node:path";
import { BridgeClient } from "./bridge-client";
import { buildIdeFocus, stripMarkup, workspaceSummary, wrapIdeFocus } from "./context";
import { pickCandidate, scanCandidates, type IdeCandidate } from "./lockfile";
import {
	diagnosticList,
	editorList,
	readField,
	selectionOrNull,
	stringList,
} from "./parse";
import {
	pathContains,
	pathToUri,
	uriToPath,
	type AtMention,
	type DiagnosticSeverity,
	type Editor,
	type Selection,
} from "./protocol";

export interface BridgeEvents {
	/** Human-readable status transitions, e.g. connected/disconnected. */
	onStatus(text: string): void;
	onAtMentioned(mention: AtMention): void;
	/**
	 * Live selection for the status line: fired with the effective selection
	 * (current, else last seen in this session's project) when it belongs to
	 * this session's project, and with `null` otherwise or when the connection
	 * drops.
	 */
	onSelectionStatus(sel: Selection | null): void;
}

export interface BridgeStatus {
	connected: boolean;
	ideName: string | null;
	port: number | null;
	candidates: Array<{ port: number; ideName: string; folders: string[] }>;
}

const RECONNECT_BACKOFF_MS = [1000, 2000, 5000, 10000] as const;
const SEVERITY_ORDER: Record<DiagnosticSeverity, number> = {
	error: 0,
	warning: 1,
	information: 2,
	hint: 3,
};
const SEVERITIES = Object.keys(SEVERITY_ORDER) as DiagnosticSeverity[];

export class OmpIdeBridge {
	private cwd = "";
	private client: BridgeClient | null = null;
	private reconnectTimer: NodeJS.Timeout | null = null;
	private reconnectAttempt = 0;
	private stopped = true;

	private folders: string[] = [];
	private editors: Editor[] = [];
	private currentSelection: Selection | null = null;
	/** Last selection seen inside this session's project; drives the status line. */
	private latestScopedSelection: Selection | null = null;
	/** Body of the last injected focus; the envelope carries a fresh timestamp. */
	private lastInjectionBody: string | null = null;
	/** Workspace roots key already reported to the model. */
	private lastFoldersKey: string | null = null;

	constructor(
		private readonly events: BridgeEvents,
		private readonly lockDir?: string,
	) {}

	get connected(): boolean {
		return this.client?.connected ?? false;
	}

	get ideName(): string | null {
		return this.client?.ide?.ideName ?? null;
	}

	get supportsDiff(): boolean {
		return this.client?.ide?.capabilities.openDiff ?? false;
	}

	get supportsShowDiff(): boolean {
		return this.connected && this.client?.ide?.capabilities.showDiff === true;
	}

	/**
	 * True when `path` belongs to any declared workspace folder of the connected
	 * IDE (or to `cwd` when connected to a folderless window).
	 */
	isPathInWorkspace(path: string): boolean {
		if (this.folders.length > 0) {
			return this.folders.some((folder) => pathContains(uriToPath(folder), path));
		}
		return this.cwd !== "" ? pathContains(this.cwd, path) : true;
	}

	start(cwd: string): void {
		this.cwd = cwd;
		this.stopped = false;
		void this.tryConnect();
	}

	stop(): void {
		this.stopped = true;
		this.clearTimers();
		this.client?.close();
		this.client = null;
		this.resetSessionState();
	}

	disconnect(): void {
		// User-initiated: stop reconnecting until start()/connectTo() runs again.
		this.stop();
		this.events.onStatus("IDE bridge disconnected");
	}

	/** Connect to a specific discovered port (from `/ide <n>`). */
	connectTo(port: number): Promise<boolean> {
		this.stopped = false;
		const hit = scanCandidates(this.lockDir).find((c) => c.port === port);
		if (!hit) return Promise.resolve(false);
		return this.open(hit);
	}

	status(): BridgeStatus {
		return {
			connected: this.connected,
			ideName: this.ideName,
			port: this.client?.connected ? this.client.port : null,
			candidates: scanCandidates(this.lockDir).map((c) => ({
				port: c.port,
				ideName: c.lock.ideName,
				folders: c.lock.workspaceFolders,
			})),
		};
	}

	/** Side-effect-free view of the pending focus message (for status/tests). */
	peekContextInjection(): string | null {
		return this.pendingFocus()?.text ?? null;
	}

	/**
	 * Status line selection: the current in-scope selection, else the last one
	 * seen inside this session's project. Another project's focus never
	 * overwrites what this window shows.
	 */
	private statusSelection(): Selection | null {
		if (this.editors.length === 0) return null;
		const scoped = this.scopedFolders();
		const current = this.currentSelection;
		if (current !== null && this.inScope(current.uri, scoped)) return current;
		const latest = this.latestScopedSelection;
		return latest !== null && this.inScope(latest.uri, scoped) ? latest : null;
	}

	/**
	 * Workspace roots that contain the agent cwd — the project tree this session
	 * belongs to. A multi-root window can also hold unrelated projects; their
	 * focus is not an ambient referent for this session.
	 */
	private scopedFolders(): string[] {
		if (this.folders.length === 0) return [];
		const scoped = this.folders.filter((folder) =>
			pathContains(uriToPath(folder), this.cwd),
		);
		// Forced connections may sit outside every declared root; keep the window.
		return scoped.length > 0 ? scoped : this.folders;
	}

	private inScope(uri: string, scoped: string[]): boolean {
		// A folderless window (forced connection) declares no project boundary.
		if (scoped.length === 0) return true;
		const file = uriToPath(uri);
		return scoped.some((folder) => pathContains(uriToPath(folder), file));
	}

	/**
	 * Per-turn message: focus body plus a fresh `at` stamp. The timestamp and
	 * the workspace line sit outside the dedupe key so unchanged focus stays cheap.
	 */
	private pendingFocus(): { body: string; key: string; foldersKey: string; text: string } | null {
		if (!this.connected) return null;
		const scoped = this.scopedFolders();
		const editors = this.editors.filter((editor) => this.inScope(editor.uri, scoped));
		const selection =
			this.currentSelection !== null && this.inScope(this.currentSelection.uri, scoped)
				? this.currentSelection
				: null;
		const key = buildIdeFocus({ editors, selection }, this.cwd);
		const foldersKey = scoped.join("\n");
		const rootsChanged = scoped.length > 0 && foldersKey !== this.lastFoldersKey;
		if (key === null || (key === this.lastInjectionBody && !rootsChanged)) return null;
		const workspace = rootsChanged ? workspaceSummary(scoped) : null;
		const body = workspace === null ? key : `${workspace}\n${key}`;
		const at = `${new Date().toISOString().slice(11, 19)}Z`;
		return { body, key, foldersKey, text: wrapIdeFocus(this.ideName ?? "IDE", at, body) };
	}

	/** Message for `before_agent_start`; consumes the pending injection. */
	getContextInjection(): string | null {
		const pending = this.pendingFocus();
		if (pending === null) return null;
		this.lastInjectionBody = pending.key;
		this.lastFoldersKey = pending.foldersKey;
		return pending.text;
	}

	// ---- LLM-callable operations (thin proxies over JSON-RPC) ----

	async getEditorContext(): Promise<unknown> {
		const c = this.requireClient();
		const [folders, editors, selection] = await Promise.all([
			c.call("getWorkspaceFolders"),
			c.call("getOpenEditors"),
			c.call("getCurrentSelection"),
		]);
		return {
			folders: readField(folders, "folders", stringList).map(uriToPath),
			editors: readField(editors, "editors", editorList),
			// Wire-native LSP shape, 0-based — matches model priors; presenting
			// line+1 is then the correct, habitual conversion.
			selection: readField(selection, "selection", selectionOrNull),
			positionConvention: "0-based (LSP)",
		};
	}

	/** [line]/[character] are 0-based (LSP convention), passed straight through. */
	openFile(path: string, line?: number, character?: number): Promise<unknown> {
		return this.requireClient().call("openFile", {
			uri: this.toUri(path),
			...(line !== undefined ? { line } : {}),
			...(character !== undefined ? { character } : {}),
		});
	}

	/** Diagnostics are pull-only; they never enter the per-turn message. */
	async getDiagnostics(path?: string, severity?: string): Promise<unknown> {
		if (!(this.client?.ide?.capabilities.diagnostics ?? false)) {
			throw new Error("Connected IDE does not support diagnostics");
		}
		if (severity !== undefined && !SEVERITIES.includes(severity as DiagnosticSeverity)) {
			throw new Error(`Unknown diagnostic severity: ${severity}`);
		}
		const requestedUri = path === undefined ? undefined : this.toUri(path);
		const res = await this.requireClient().call("getDiagnostics", {
			...(requestedUri !== undefined ? { uri: requestedUri } : {}),
		});
		const diagnostics = readField(res, "diagnostics", diagnosticList)
			.map((d) => ({ ...d, path: uriToPath(d.uri), message: stripMarkup(d.message) }))
			.filter((d) => severity === undefined || d.severity === severity)
			.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
		return {
			// Wire-native LSP shape, 0-based (see getEditorContext).
			diagnostics,
			positionConvention: "0-based (LSP)",
		};
	}

	async saveDocument(path: string): Promise<void> {
		const result = await this.requireClient().call("saveDocument", { uri: this.toUri(path) });
		const saved = readField(result, "saved", (value) => value === true);
		if (!saved) throw new Error(`IDE did not save ${path}`);
	}

	openDiff(path: string, newText: string, tabName?: string): Promise<unknown> {
		if (!this.supportsDiff) {
			throw new Error("Connected IDE does not support openDiff");
		}
		return this.requireClient().callDiff({
			uri: this.toUri(path),
			newText,
			...(tabName !== undefined ? { tabName } : {}),
		});
	}

	async showDiff(
		path: string,
		oldText: string,
		newText: string,
		oldExists: boolean,
		newExists: boolean,
		tabName?: string,
	): Promise<{ opened: true }> {
		if (!this.supportsShowDiff) {
			throw new Error("Connected IDE does not support showDiff");
		}
		const result = await this.requireClient().call("showDiff", {
			uri: this.toUri(path),
			oldText,
			newText,
			oldExists,
			newExists,
			...(tabName !== undefined ? { tabName } : {}),
		});
		if (!readField(result, "opened", (value) => value === true)) {
			throw new Error(`IDE did not open diff for ${path}`);
		}
		return { opened: true };
	}

	// ---- internals ----

	private resetSessionState(): void {
		this.editors = [];
		this.currentSelection = null;
		this.latestScopedSelection = null;
		this.lastInjectionBody = null;
		this.lastFoldersKey = null;
	}

	private requireClient(): BridgeClient {
		if (!this.client?.connected) throw new Error("IDE not connected");
		return this.client;
	}

	private toUri(pathOrUri: string): string {
		if (pathOrUri.startsWith("file:")) return pathOrUri;
		// A Windows drive/UNC workspace stays Windows-shaped even on POSIX runtimes
		// (cross-runtime tests, or POSIX OMP attached to a remote Windows workspace).
		const remoteWindowsWorkspace = win32.isAbsolute(this.cwd);
		if (remoteWindowsWorkspace ? win32.isAbsolute(pathOrUri) : isAbsolute(pathOrUri)) {
			return pathToUri(pathOrUri);
		}
		return pathToUri(
			(remoteWindowsWorkspace
				? win32.resolve(this.cwd, pathOrUri)
				: resolve(this.cwd, pathOrUri)).replaceAll("\\", "/"),
		);
	}

	private clearTimers(): void {
		clearTimeout(this.reconnectTimer ?? undefined);
		this.reconnectTimer = null;
	}

	private async tryConnect(): Promise<void> {
		if (this.stopped || this.connected) return;
		const envPort = process.env.OMP_IDE_PORT
			? Number(process.env.OMP_IDE_PORT)
			: undefined;
		const candidate = pickCandidate(
			this.cwd,
			Number.isInteger(envPort) ? envPort : undefined,
			this.lockDir,
		);
		if (candidate) {
			await this.open(candidate);
			return;
		}
		this.scheduleReconnect();
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.reconnectTimer) return;
		const delay =
			RECONNECT_BACKOFF_MS[
				Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)
			];
		this.reconnectAttempt += 1;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			void this.tryConnect();
		}, delay);
	}

	private async open(candidate: IdeCandidate): Promise<boolean> {
		this.client?.close();
		this.resetSessionState();
		this.folders = candidate.lock.workspaceFolders.map(pathToUri);
		const client = new BridgeClient(candidate.port, candidate.lock.authToken, {
			onSelectionChanged: (sel) => {
				this.currentSelection = sel;
				if (sel !== null && this.inScope(sel.uri, this.scopedFolders())) {
					this.latestScopedSelection = sel;
				}
				this.events.onSelectionStatus(this.statusSelection());
			},
			onEditorsChanged: (editors) => {
				this.editors = editors;
				if (editors.length === 0) {
					this.currentSelection = null;
					this.latestScopedSelection = null;
					this.events.onSelectionStatus(null);
					return;
				}
				// Clear a cached status-line selection once its tab has been closed.
				const openUris = new Set(editors.map((e) => e.uri));
				let changed = false;
				if (this.latestScopedSelection !== null && !openUris.has(this.latestScopedSelection.uri)) {
					this.latestScopedSelection = null;
					changed = true;
				}
				if (this.currentSelection !== null && !openUris.has(this.currentSelection.uri)) {
					this.currentSelection = null;
					changed = true;
				}
				if (changed) {
					this.events.onSelectionStatus(this.statusSelection());
				}
			},
			onWorkspaceChanged: (folders) => {
				this.folders = folders;
				this.events.onSelectionStatus(this.statusSelection());
			},
			onAtMentioned: (m) => this.events.onAtMentioned(m),
			onClose: () => {
				this.client = null;
				this.resetSessionState();
				this.events.onSelectionStatus(null);
				this.events.onStatus("IDE bridge disconnected");
				this.scheduleReconnect();
			},
		});
		this.client = client;
		try {
			const ide = await client.connect();
			this.reconnectAttempt = 0;
			this.lastInjectionBody = null;
			this.lastFoldersKey = null;
			this.events.onStatus(`IDE bridge connected: ${ide.ideName} ${ide.ideVersion}`);
			await this.pullInitialState(client);
			this.events.onSelectionStatus(this.statusSelection());
			return true;
		} catch {
			if (this.client === client) this.client = null;
			if (!this.stopped) this.scheduleReconnect();
			return false;
		}
	}

	private async pullInitialState(client: BridgeClient): Promise<void> {
		const safe = async (fn: () => Promise<unknown>) => {
			try {
				return await fn();
			} catch {
				return null;
			}
		};
		// A notification arriving during the pull is newer than its response.
		const initialFolders = this.folders;
		const folders = await safe(() => client.call("getWorkspaceFolders"));
		if (folders !== null && this.folders === initialFolders) {
			this.folders = readField(folders, "folders", stringList);
		}
		const editors = await safe(() => client.call("getOpenEditors"));
		if (editors !== null) {
			this.editors = readField(editors, "editors", editorList);
		}
		// Ambient focus uses the IDE's live selection (`getCurrentSelection`) so a
		// stale selection never enters `<ide-focus>`. Fall back to `getLatestSelection`
		// only for the status line when no editor currently holds focus.
		const curRes = await safe(() => client.call("getCurrentSelection"));
		const cur = curRes === null ? null : readField(curRes, "selection", selectionOrNull);
		if (cur !== null) {
			this.currentSelection = cur;
			if (this.inScope(cur.uri, this.scopedFolders())) {
				this.latestScopedSelection = cur;
			}
		} else {
			const latestRes = await safe(() => client.call("getLatestSelection"));
			const latest = latestRes === null ? null : readField(latestRes, "selection", selectionOrNull);
			if (latest !== null && this.inScope(latest.uri, this.scopedFolders())) {
				this.latestScopedSelection = latest;
			}
		}
	}
}
