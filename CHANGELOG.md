# Changelog

All notable changes to this project are documented here. The project follows semantic versioning after the first stable release; pre-1.0 releases may change integration details.

## 0.1.5 - 2026-12-12

### Added

- **VS Code Custom Editor support (Issue #4)**: include `TabInputCustom` tabs in open editors and `closeTab`, and expose a public extension API (`registerSelectionProvider(viewType, provider)`) via `activate()` exports so custom/webview editors can report active selections without tight coupling.
- **JetBrains automatic Diff Review (PR #3)**: add the optional `showDiff` capability and a tabbed, nonmodal native Diff Review window per project with **Accept** and safe **Refuse** actions (verifying disk snapshots off the EDT and blocking on unsaved editor or newer disk changes), restricted to open workspace roots and configurable under **Settings | Tools | OMP IDE Bridge** (or `OMP_IDE_AUTO_DIFF=0`).

### Changed

- **Per-turn focus injection & pull-only diagnostics (PR #6)**: inject `<ide-focus>` (active file + selection + snapshot time) instead of `<ide-context>`; collapse workspace roots to one line reported only on change; keep open tabs and diagnostics pull-only via `ide_get_editor_context` / `ide_get_diagnostics`.
- Enhance `ide_get_diagnostics` with optional `severity` filtering, error-first sorting, and JetBrains HTML/entity/hint cleanup.

### Fixed

- Fix `ui.theme.symbol is not a function` crashes on OMP 19.2+ while retaining fallbacks for older OMP versions (`theme.symbols.symbol` -> `theme.symbol` -> `theme.icon.file`) and guarding status updates from ever throwing (PR #5).
- Scope per-turn focus and status line to the workspace roots containing the agent cwd in multi-root IDE windows, clear cached status selection when its tab is closed, reset workspace-root dedupe state on reconnect, and keep initial stale selections out of `<ide-focus>`.

### Compatibility

- OMP extension: 0.1.5; VS Code extension: 0.1.2; JetBrains plugin: 0.1.2.
- Updating the IDE plugins is optional for basic bridge use, and required for VS Code custom editor support (0.1.2) or JetBrains automatic Diff Review (0.1.2).

## 0.1.4 - 2026-11-09

### Fixed

- Keep cross-platform file URI decoding compatible with Bun 1.3.14, which ignores the `fileURLToPath` platform option used in 0.1.3. Decode URI paths independently of the runtime while rejecting encoded path separators.

### Changed

- Add manual, main-branch-only VS Code Marketplace publishing through GitHub Actions OIDC, without stored PAT credentials.
- IDE plugin versions remain 0.1.1; the runtime compatibility correction is in the OMP extension.

## 0.1.3 - 2026-11-09

### Fixed

- Fix Windows context/status rendering throwing `File URL path must be an absolute path` for POSIX file URIs (issue #2); decode POSIX, Windows drive, and UNC paths independently of the OMP host OS.
- Refresh VS Code discovery lockfiles when workspace folders are added or removed.
- Include JetBrains module content roots in IDE discovery, track root changes, and route file operations to the project with the most specific matching root.

### Changed

- Include all workspace folders in OMP's injected context and refresh them on workspace changes. Cross-repository files retain unambiguous absolute paths outside OMP's cwd.
- Dynamic multi-root discovery requires updating both the OMP extension and the relevant IDE plugin.

## 0.1.2 - 2026-10-07

### Fixed

- Read status-bar theme symbols from the host UI context, avoiding an unresolved runtime import of `@oh-my-pi/pi-coding-agent` in standalone OMP installations.

### Compatibility

- This release updates only the OMP extension. The VS Code and JetBrains plugins remain at 0.1.0 and require no update.

## 0.1.1 - 2026-09-27

### Fixed

- Status-bar file icons now follow OMP's active theme symbols instead of requiring Nerd Font; path truncation accounts for the icon's display width.

### Changed

- File status width now scales to 80% of terminal columns and refreshes on resize, preserving the first directory and filename before intermediate directories.

### Compatibility

- This release updates only the OMP extension. The VS Code and JetBrains plugins remain at 0.1.0 and require no update.

## 0.1.0 - 2026-08-17

### Added

- OMP extension with live editor context, diagnostics, IDE tools, and `/ide` discovery.
- VS Code-compatible extension with authenticated loopback JSON-RPC and native diff review.
- JetBrains plugin with editor context, diagnostics, file operations, and mention actions.
- Protocol v1 documentation, Windows/macOS/Linux CI, security policy, and contribution guide.

### Security

- Loopback-only WebSocket servers with per-window bearer tokens.
- Protocol-version and initialization-order validation.
- 16 MiB incoming-message limit.

### Fixed

- Windows drive, UNC, Unicode, and path-boundary handling.
- Automatic reconnection after abrupt WebSocket closure.
- Refused document saves no longer report success.

### Changed

- The project is explicitly branded as an unofficial community integration.
- OMP can install the extension from the repository root.
- Dependency locks use public registries; generated artifacts and local caches are excluded.
