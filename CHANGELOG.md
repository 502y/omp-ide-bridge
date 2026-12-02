# Changelog

All notable changes to this project are documented here. The project follows semantic versioning after the first stable release; pre-1.0 releases may change integration details.

## Unreleased

### Fixed

- Adapt the status-bar file symbol lookup to OMP 19.2.0, which moved `theme.symbol(key)` to `theme.symbols.symbol(key)`. Older OMP releases remain supported through a fallback, and a missing theme no longer throws during selection updates.

## 0.1.5 - 2026-11-10

### Changed

- Inject only the IDE focus (active file + selection) each turn, stamped with the snapshot time. Workspace roots collapse to one line and are reported only when they change; open tabs and diagnostics are pull-only through `ide_get_editor_context` / `ide_get_diagnostics`. The injected message is now `<ide-focus>` (`customType: "ide-focus"`), replacing `<ide-context>` and its per-turn folder, tab, and diagnostics lists. On a 19-root JetBrains workspace this cuts the per-turn payload from ~1.4k tokens to roughly 50–120.
- `ide_get_diagnostics` accepts an optional `severity` filter, sorts errors first, and strips JetBrains HTML markup and `(Ctrl+F1)` hints. Diagnostics are no longer cached or pulled eagerly after `diagnostics_changed`.

### Fixed

- Scope the per-turn focus to the workspace roots that contain the agent cwd. A shared multi-root IDE window no longer pushes another project's active file or selection into the session; pull tools still see the whole window.
- Keep the status line on the last selection seen inside the session's project, so two OMP windows on one IDE window neither mirror another project's focus nor lose their own last path.
- Ambient focus uses the IDE's current selection instead of the last non-empty one, so a stale selection is no longer presented as the current focus. The status line still keeps the last selection.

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
