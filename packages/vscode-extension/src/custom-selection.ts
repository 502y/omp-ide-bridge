/**
 * Registry for VS Code Custom Editor selection providers (Issue #4).
 *
 * Kept free of `vscode` runtime imports so the validation, isolation, and
 * lifecycle logic can be exercised directly under Node in smoke tests.
 */

import type { Position, Selection } from './adapter';

export interface PositionLike {
  readonly line: number;
  readonly character: number;
}

export interface RangeLike {
  readonly start: PositionLike;
  readonly end: PositionLike;
}

export interface TextDocumentLike {
  readonly uri: string | { toString(): string };
  getText(range?: unknown): string;
}

/**
 * Supported selection shapes returned by a custom editor provider:
 * 1. TextDocument-backed: `{ document, selection }` (reuses VS Code's TextDocument/Selection)
 * 2. Direct range/text:   `{ uri?, range, text }` or `{ uri?, start, end, text }`
 */
export type CustomSelectionSnapshot =
  | {
      readonly document: TextDocumentLike;
      readonly selection: RangeLike;
    }
  | {
      readonly uri?: string | { toString(): string };
      readonly range: RangeLike;
      readonly text: string;
    }
  | {
      readonly uri?: string | { toString(): string };
      readonly start: PositionLike;
      readonly end: PositionLike;
      readonly text: string;
    };

export interface DisposableLike {
  dispose(): unknown;
}

export interface CustomSelectionProviderLike<TUri = unknown> {
  getSelection(uri: TUri): CustomSelectionSnapshot | null | undefined;
  readonly onDidChangeSelection?: (listener: (uri?: TUri) => unknown) => DisposableLike;
}

interface RegisteredProvider {
  readonly provider: CustomSelectionProviderLike;
  readonly subscription?: DisposableLike;
}

function uriString(value: string | { toString(): string } | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : value.toString();
}

function validPosition(pos: unknown): Position | null {
  if (typeof pos !== 'object' || pos === null) return null;
  const { line, character } = pos as Record<string, unknown>;
  if (
    typeof line !== 'number' ||
    typeof character !== 'number' ||
    !Number.isInteger(line) ||
    !Number.isInteger(character) ||
    line < 0 ||
    character < 0
  ) {
    return null;
  }
  return { line, character };
}

function normalizeSnapshot(snapshot: unknown, activeUri: string): Selection | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null;
  const obj = snapshot as Record<string, unknown>;

  // Shape 1: { document, selection }
  if ('document' in obj && 'selection' in obj && typeof obj.document === 'object' && obj.document !== null) {
    const doc = obj.document as TextDocumentLike;
    const docUri = uriString(doc.uri);
    if (docUri !== activeUri) return null;
    const sel = obj.selection as RangeLike | null | undefined;
    const start = validPosition(sel?.start);
    const end = validPosition(sel?.end);
    if (!start || !end || typeof doc.getText !== 'function') return null;
    const text = doc.getText(sel);
    if (typeof text !== 'string') return null;
    return { uri: activeUri, start, end, text };
  }

  // Shape 2 & 3: { uri?, range, text } or { uri?, start, end, text }
  const declaredUri = uriString(obj.uri as string | { toString(): string } | undefined);
  if (declaredUri !== undefined && declaredUri !== activeUri) return null;

  const rangeObj =
    'range' in obj && typeof obj.range === 'object' && obj.range !== null
      ? (obj.range as Record<string, unknown>)
      : obj;
  const start = validPosition(rangeObj.start);
  const end = validPosition(rangeObj.end);
  if (!start || !end || typeof obj.text !== 'string') return null;
  return { uri: activeUri, start, end, text: obj.text };
}

export class CustomSelectionRegistry {
  private readonly providers = new Map<string, RegisteredProvider>();
  private readonly listeners = new Set<(viewType: string) => void>();

  register(viewType: string, provider: CustomSelectionProviderLike): { dispose(): void } {
    const key = viewType.trim();
    if (!key) {
      throw new Error('viewType must be a non-empty string');
    }
    if (!provider || typeof provider.getSelection !== 'function') {
      throw new Error('provider.getSelection must be a function');
    }

    // Replace any previous registration for the same viewType cleanly.
    this.unregister(key);

    let subscription: DisposableLike | undefined;
    if (typeof provider.onDidChangeSelection === 'function') {
      try {
        subscription = provider.onDidChangeSelection(() => this.notify(key));
      } catch {
        // Provider event wiring must not break registration or the bridge.
      }
    }

    const entry: RegisteredProvider = { provider, subscription };
    this.providers.set(key, entry);
    this.notify(key);

    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (this.providers.get(key) === entry) {
          this.unregister(key);
          this.notify(key);
        }
      },
    };
  }

  resolve(viewType: string, activeUri: string, uriArg: unknown = activeUri): Selection | null {
    const entry = this.providers.get(viewType);
    if (!entry) return null;
    try {
      const snapshot = entry.provider.getSelection(uriArg);
      return normalizeSnapshot(snapshot, activeUri);
    } catch {
      return null;
    }
  }

  onChanged(listener: (viewType: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    for (const key of [...this.providers.keys()]) {
      this.unregister(key);
    }
    this.listeners.clear();
  }

  private unregister(viewType: string): void {
    const existing = this.providers.get(viewType);
    if (!existing) return;
    this.providers.delete(viewType);
    try {
      existing.subscription?.dispose();
    } catch {
      /* ignore provider dispose failure */
    }
  }

  private notify(viewType: string): void {
    for (const listener of this.listeners) {
      try {
        listener(viewType);
      } catch {
        /* isolate listener failures */
      }
    }
  }
}
