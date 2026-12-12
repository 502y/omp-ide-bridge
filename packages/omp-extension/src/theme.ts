/**
 * Access to the host's live theme symbols across OMP versions.
 *
 * - OMP 19.2+: glyphs live on `theme.symbols.symbol(key)`
 * - OMP <= 19.1: glyphs lived on `theme.symbol(key)`
 * - Fallback: `theme.icon.file` when exposed as a static field
 *
 * Runs inside WebSocket/resize callbacks where an uncaught throw can tear down
 * the session, so lookup is guarded and always degrades to "".
 */

export interface HostThemeSymbols {
	symbol?(key: string): string;
}

export interface HostTheme {
	readonly symbols?: HostThemeSymbols;
	readonly symbol?: (key: string) => string;
	readonly icon?: { readonly file?: string };
}

/** File glyph of the active symbol preset/theme overrides; "" when unavailable. */
export function themeFileIcon(theme: HostTheme | null | undefined): string {
	try {
		if (typeof theme?.symbols?.symbol === "function") {
			return theme.symbols.symbol("icon.file") ?? "";
		}
		if (typeof theme?.symbol === "function") {
			return theme.symbol("icon.file") ?? "";
		}
		if (typeof theme?.icon?.file === "string") {
			return theme.icon.file;
		}
	} catch {
		// Theme lookup must never take down the session; fall through to empty.
	}
	return "";
}
