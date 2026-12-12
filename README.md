# OMP IDE Bridge

[English](README.md) | [简体中文](README.zh-CN.md)

> [!CAUTION]
> **This is currently a pure Vibe Coding project.** Its code, tests,
> documentation, and visual assets have all been generated and iterated by AI
> coding agents under human direction. Automated checks pass, but the project
> has not received an independent human code or security audit. Review it
> carefully before production use.

> Unofficial community integration for [Oh My Pi](https://github.com/can1357/oh-my-pi).
> This project is not affiliated with or endorsed by the Oh My Pi maintainers.

Live IDE integration for the OMP coding agent: every turn the agent knows **which
file you are looking at and what you have selected**, and can pull open tabs or
diagnostics on demand.

## Install

### IDE plugin from a marketplace

Install the IDE-side plugin first if you prefer one-click installation:

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=502y.omp-ide-bridge)
  for VS Code, Cursor, Windsurf, and other VS Code-compatible editors.
- [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/33610)
  for IntelliJ IDEA, PyCharm, WebStorm, GoLand, Rider, CLion, and other
  IntelliJ Platform IDEs (2023.1+).

### OMP side

Install from the public repository:

```sh
omp plugin install github:502y/omp-ide-bridge
```

To test a local checkout instead:

```sh
omp plugin install /absolute/path/to/omp-ide-bridge
```

### VS Code / Cursor / Windsurf from source

```sh
cd packages/vscode-extension
npm ci
npm run typecheck && npm run compile && npm run smoke
npx @vscode/vsce package
code --install-extension omp-ide-bridge-*.vsix
```

The same VSIX works in every VS Code fork. New integrated terminals get
`OMP_IDE_PORT` injected automatically; older terminals are discovered via the
lockfile scan (workspace match).

### JetBrains (IDEA, PyCharm, WebStorm, GoLand, Rider, CLion, …)

```sh
cd packages/jetbrains-plugin
./gradlew buildPlugin
./gradlew verifyPlugin
# Settings → Plugins → ⚙ → Install Plugin from Disk → build/distributions/*.zip
```

The committed Gradle wrapper uses JDK 17. Compatibility is verified against
IntelliJ IDEA Community 2023.1.7 and 2024.3.1. Runtime-only checks are tracked in
`packages/jetbrains-plugin/DEV-NOTE.md`.

```
┌─────────────────────────┐          ┌──────────────────────────┐
│  IDE (server)           │          │  OMP terminal (client)   │
│  vscode-extension /     │  ws://   │  packages/omp-extension  │
│  jetbrains-plugin       │ ◀──────▶ │                          │
│  WS server 127.0.0.1    │ JSON-RPC │  · injects <ide-focus>   │
│  writes ~/.omp/ide/     │          │    before every turn     │
│  <port>.lock            │          │  · ide_* tools, /ide cmd │
└─────────────────────────┘          └──────────────────────────┘
```

Wire contract: [docs/protocol.md](docs/protocol.md). Packages:

| Package | Role | Status |
|---|---|---|
| `packages/omp-extension` | OMP-side client + focus injection + tools | TypeScript checks + Bun integration suite |
| `packages/vscode-extension` | VS Code / Cursor / Windsurf / VSCodium server | TypeScript checks + cross-platform smoke suite |
| `packages/jetbrains-plugin` | IntelliJ-platform server (IDEA, PyCharm, …) | `buildPlugin` + verifier coverage for IC 2023.1.7 and 2024.3.1 |

## How it works

1. The IDE plugin starts a WebSocket server on `127.0.0.1` (random port 10000–65535)
   and writes `~/.omp/ide/<port>.lock` containing its PID, workspace folders, IDE
   name, and a per-window `authToken`. POSIX systems enforce directory mode `0700`
   and file mode `0600`; Windows relies on the current user's profile ACL.
2. OMP scans that directory on session start, chooses the IDE whose workspace
   contains the agent's cwd (or `$OMP_IDE_PORT` for a newly opened integrated
   terminal), and connects with the token in the
   `x-omp-ide-authorization` upgrade header.
3. Before every agent turn, the extension injects one hidden focus message:

   ```
   <ide-focus source="VS Code" at="10:46:43Z">
   Workspace: /projects/repo-a (3 folders)
   File: src/foo.ts (selection lines 12-34)
   <selection language="ts">…</selection>
   </ide-focus>
   ```

   Only the file and selection are pushed; the workspace line appears once per
   root change. Re-injection is deduped — an unchanged focus costs zero tokens.
4. The IDE pushes `selection_changed` / `editors_changed` / `diagnostics_changed`
   notifications. Open tabs, workspace roots, and diagnostics are pull-only through
   `ide_get_editor_context` / `ide_get_diagnostics` and never enter the per-turn message.
5. Selecting code and running **"OMP: Mention Selection"** in the IDE queues the
   snippet into the next turn (`at_mentioned`).

## Usage in OMP

- Just talk — the agent sees your active file/selection each turn.
- Multi-repository workspaces: add folders to a VS Code workspace, or attach modules/content roots in JetBrains. OMP can discover the IDE from any listed root and reports the roots once when they change. Focus stays scoped to the roots that contain OMP's cwd, so a shared window never pushes another project's active file; other roots are pull-only. In-scope files outside OMP's cwd use absolute paths; relative tool paths still resolve against its cwd.
- One IDE connection is active at a time; use `/ide <n>` to switch between separate IDE servers. Update the OMP extension and the relevant IDE plugin to get dynamic multi-root discovery.
- The status-bar file icon follows OMP's current symbol preset (Unicode, Nerd Font, or ASCII) and theme overrides on each IDE selection update.
- The status line keeps the last selection seen inside the session's own project (until its tab is closed); another project's focus in a shared IDE window never overwrites it.
- The file status uses at most 80% of the terminal width and refreshes on resize. Long paths preserve the first directory and filename before intermediate directories; extremely narrow terminals shorten directory context, then the filename. Without terminal dimensions, an 80-column terminal is assumed.
- `/ide` — connection status + discovered IDEs; `/ide 2` — connect to #2; `/ide off`.
- Tools the model can call while connected:
  `ide_get_editor_context`, `ide_open_file`, `ide_get_diagnostics` (supports optional `severity` filter),
  `ide_save_document`, `ide_open_diff` (VS Code only; waits for accept/reject).
- **JetBrains automatic Diff Review**: after OMP's `edit` or `write` tool changes a local UTF-8 file inside an open workspace root, JetBrains opens a tabbed, nonmodal native **Diff Review** window with read-only before/after panes and **Accept** / **Refuse** buttons (Refuse verifies disk bytes and unsaved editor state before reverting). Configurable under **Settings | Tools | OMP IDE Bridge**, or disabled on the OMP side with `OMP_IDE_AUTO_DIFF=0`.
- **VS Code Custom Editors**: `TabInputCustom` tabs are reported in open editors automatically, and third-party custom editor extensions (such as visual LaTeX or Markdown editors) can register a selection provider via `vscode.extensions.getExtension('502y.omp-ide-bridge')?.exports?.registerSelectionProvider(viewType, provider)`.

## Development

Prerequisites: Node.js 22+, Bun 1.3.14+, and JDK 17.

```sh
cd packages/vscode-extension
npm ci && npm run typecheck && npm run compile && npm run smoke

cd ../omp-extension
bun install --frozen-lockfile && bunx tsc --noEmit && bun test

cd ../jetbrains-plugin
./gradlew buildPlugin verifyPlugin
```

CI runs the TypeScript suites on Windows, macOS, and Linux, and verifies the
JetBrains plugin on Linux.

## Security and privacy

- The server binds only to `127.0.0.1`.
- Every IDE window generates a random authentication token.
- Incoming WebSocket messages are capped at 16 MiB.
- No telemetry or remote service calls are implemented.
- The focus message (file path + selected text) is sent only to the locally running
  OMP process; OMP's configured model provider may then receive it as part of the
  agent context. Diagnostics and open tabs are sent only when the model calls the
  corresponding tool.
- `executeCode` is intentionally unsupported.

See [SECURITY.md](SECURITY.md) for reporting and threat-model details.

## Design lineage

The architecture is inspired by terminal-mode IDE bridges: IDE as a loopback
WebSocket server, lockfile discovery, and authenticated JSON-RPC. This project is
an independent community implementation for OMP and uses its own namespace:
`~/.omp/ide/`, `OMP_IDE_PORT`, and `x-omp-ide-authorization`.

Licensed under the [MIT License](LICENSE).
