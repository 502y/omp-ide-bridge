/**
 * Renders the cached IDE focus — the file and selection the user is looking
 * at — into the `<ide-focus>` message injected before each agent run.
 * Format is normative (docs/protocol.md §6).
 */

import { relative, sep } from "node:path";
import { pathContains, uriToPath, type Editor, type Selection } from "./protocol";

export interface IdeSnapshot {
	editors: Editor[];
	selection: Selection | null;
}

const MAX_SELECTION_CHARS = 2000;

const LANG_BY_EXT: Record<string, string> = {
	ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js",
	py: "py", java: "java", kt: "kotlin", kts: "kotlin", go: "go", rs: "rust",
	c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", cs: "csharp",
	rb: "ruby", php: "php", swift: "swift", md: "markdown", json: "json",
	yaml: "yaml", yml: "yaml", sh: "bash", zsh: "bash", sql: "sql",
	css: "css", scss: "scss", html: "html", vue: "vue", svelte: "svelte",
	xml: "xml", toml: "toml",
};

function displayPath(uri: string, cwd: string): string {
	const nativePath = uriToPath(uri);
	const pathRelativeToCwd = relative(cwd, nativePath);
	const displayedPath =
		pathRelativeToCwd !== "" && pathContains(cwd, nativePath)
			? pathRelativeToCwd
			: nativePath;
	return sep === "\\" ? displayedPath.replaceAll("\\", "/") : displayedPath;
}

function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max)}\n… (truncated)`;
}

function langOf(uri: string): string {
	const ext = uriToPath(uri).split(".").pop()?.toLowerCase() ?? "";
	return LANG_BY_EXT[ext] ?? "";
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Fit a single name without splitting a wide character or emoji sequence. */
function fitName(name: string, budget: number): string {
	if (budget <= 0) return "";
	if (Bun.stringWidth(name) <= budget) return name;
	let shown = "";
	let width = 1; // Reserve the ellipsis.
	for (const { segment } of graphemes.segment(name)) {
		const nextWidth = Bun.stringWidth(segment);
		if (width + nextWidth > budget) break;
		shown += segment;
		width += nextWidth;
	}
	return `${shown}…`;
}

/** Drop intermediate directories before shortening the first directory or filename. */
function fitPath(path: string, budget: number): string {
	if (Bun.stringWidth(path) <= budget) return path;
	const lastSlash = path.lastIndexOf("/");
	if (lastSlash < 0) return fitName(path, budget);
	const filename = path.slice(lastSlash + 1);
	// Keep the filesystem root with the first directory for absolute/UNC paths.
	const first = path.match(/^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/|\/)?[^/]+/)?.[0] ?? "";
	if (first.length < lastSlash) {
		let rest = path.slice(first.length + 1);
		while (rest.includes("/")) {
			rest = rest.slice(rest.indexOf("/") + 1);
			const candidate = `${first}/…/${rest}`;
			if (Bun.stringWidth(candidate) <= budget) return candidate;
		}
	}
	const separator = first.length < lastSlash ? "/…/" : "/";
	const firstBudget = budget - Bun.stringWidth(filename) - separator.length;
	if (firstBudget > 0) {
		return `${fitName(first, firstBudget)}${separator}${filename}`;
	}
	// At very narrow widths the filename takes priority over directory context.
	return fitName(filename, budget);
}

/**
 * One-line status for the TUI status bar, Claude-Code style:
 * ` src/foo.ts:12-34` for a range, ` src/foo.ts:7` for a caret/same-line
 * range. ANSI is stripped by the status sanitizer, so decoration is limited
 * to the current theme's file symbol + smart truncation.
 */
export function formatSelectionStatus(sel: Selection, cwd: string, icon: string, columns: number): string {
	const startLine = sel.start.line + 1;
	const endLine = sel.end.line + 1;
	const suffix = startLine === endLine ? `:${startLine}` : `:${startLine}-${endLine}`;
	const path = displayPath(sel.uri, cwd);
	const budget = Math.max(0, Math.floor(columns * 0.8));
	if (budget < suffix.length) return fitName(suffix, budget);
	const prefix = icon && Bun.stringWidth(icon) + 1 + suffix.length < budget ? `${icon} ` : "";
	const shown = fitPath(path, budget - Bun.stringWidth(prefix) - suffix.length);
	return `${prefix}${shown}${suffix}`;
}

/**
 * Collapse nested roots — JetBrains reports every module content root — into
 * their deepest common directory; fall back to the first root plus a count.
 */
export function summarizeFolders(folders: string[]): string {
	const paths = folders.map((uri) => uriToPath(uri).replaceAll("\\", "/").replace(/\/+$/, ""));
	if (paths.length <= 1) return paths[0] ?? "";
	let common = paths[0] ?? "";
	for (const path of paths) {
		while (common !== "" && path !== common && !path.startsWith(`${common}/`)) {
			const cut = common.lastIndexOf("/");
			common = cut > 0 ? common.slice(0, cut) : "";
		}
		if (common === "") break;
	}
	// A bare drive or filesystem root is not a useful summary; keep the first root.
	if (/\/./.test(common)) return `${common} (${paths.length} folders)`;
	return `${paths[0]} (+${paths.length - 1} more)`;
}

// Case-sensitive on purpose: JetBrains emits lowercase markup, while generic
// type arguments keep their case (`List<A>`, `Promise<P>`). The `i` flag would
// turn those generics into tags and delete them.
const HTML_ANCHOR = /<a\b[^>]*>.*?<\/a>/gs;
const HTML_TAG =
	/<\/?(?:html|a|b|i|em|strong|code|p|br|span|div|ul|ol|li|table|tr|td|pre|kbd)\b[^>]*>/g;
const HTML_ENTITY: Record<string, string> = {
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
	"&nbsp;": " ",
	"&amp;": "&",
};

/** JetBrains wraps inspection messages in HTML; the model wants plain text. */
export function stripMarkup(message: string): string {
	return message
		.replace(HTML_ANCHOR, "")
		.replace(HTML_TAG, "")
		.replace(/&(?:lt|gt|quot|#39|nbsp|amp);/g, (entity) => HTML_ENTITY[entity] ?? entity)
		.replace(/\s*\(Ctrl\+F1\)\s*/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** One-line workspace summary, injected only when the roots changed. */
export function workspaceSummary(folders: string[]): string | null {
	return folders.length === 0 ? null : `Workspace: ${summarizeFolders(folders)}`;
}

/**
 * Focus body without the `<ide-focus>` envelope. Null when there is no file or
 * selection to anchor a reference to.
 */
export function buildIdeFocus(snap: IdeSnapshot, cwd: string): string | null {
	const active = snap.editors.find((e) => e.isActive) ?? null;
	const sel = snap.selection;
	if (sel === null && active === null) return null;

	const lines: string[] = [];

	if (sel) {
		const path = displayPath(sel.uri, cwd);
		const hasRange =
			sel.start.line !== sel.end.line || sel.start.character !== sel.end.character;
		lines.push(
			hasRange
				? `File: ${path} (selection lines ${sel.start.line + 1}-${sel.end.line + 1})`
				: `File: ${path} (cursor at line ${sel.start.line + 1})`,
		);
		if (sel.text.length > 0) {
			const lang = langOf(sel.uri);
			lines.push(
				`<selection${lang ? ` language="${lang}"` : ""}>\n${truncate(sel.text, MAX_SELECTION_CHARS)}\n</selection>`,
			);
		}
	} else if (active) {
		lines.push(`File: ${displayPath(active.uri, cwd)}`);
	}

	return lines.join("\n");
}

/** Wrap a focus body into the message injected on `before_agent_start`. */
export function wrapIdeFocus(ideName: string, at: string, body: string): string {
	return `<ide-focus source="${ideName}" at="${at}">\n${body}\n</ide-focus>`;
}
