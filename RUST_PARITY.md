# Rust branch parity

The `rust` branch integrates main `452c14c` (Pello 0.1.20). The renderer,
shared types and Electron reference implementation are kept at that revision;
the renderer adds only the Tauri bootstrap and its IPC adapter.

## Implemented in the native backend

- Terminal text library: tree operations, migration, validation and document saves.
- Native sidebar, file, terminal and structured-document menus.
- Git discovery, nested repository ownership, diff, guarded discard, deletion and
  index-safe ignore operations, locally and over SSH.
- Local and remote temporary sessions and isolated executor session directories.
- Password and native key/agent SSH terminals, resize, connection state, nested
  routing, prompt tracking, ordered input, history flushing and secret redaction.
- Persistent Codex native thread allocation and custom executor session protocols.
- Stable release checks, verified update downloads, progress/retry and explicit
  install handoff after draft confirmation and terminal cleanup.
- Windows DPAPI password storage, Electron v10 password migration, and native file
  change stamps. Existing Rust encrypted passwords remain readable.
- Windows NSIS packaging with latest.yml and compatible v2 blockmaps.

## Reproducible checks

- `npm run lint` and `npm run typecheck`.
- `npm run check:rust:parity`: core unit/parity tests and 97 preload/bridge contracts.
- `npm run check:rust:release`: update manifest, SHA512 and blockmap validation.
- `npm run build:tauri:web`, `cargo build -p pello --manifest-path src-tauri/Cargo.toml`.
- `npm run check:rust:ui`: actual native window, snippet edits, persistence, native
  menu selection and JSON formatting; light/dark screenshots at 1440x900 and
  1024x680 with UI font sizes 12 and 16.
- `AWB_SHELL=tauri node scripts/editor-check.mjs`: actual Markdown/text editing,
  undo/redo, autosave, composition, conflicts, BOM/EOL and sandboxed HTML preview.
- `.github/workflows/rust-parity.yml` also runs the complete core behavior suite
  on Windows and builds/drives the actual WebView2 application.

## Validation still required before declaring full equivalence

A passing bridge contract does not prove every interaction. Windows installation,
upgrade from original Electron releases, uninstall/data retention, real DPI/IME,
and credential migration must be checked on Windows. Linux in this workspace
cannot run the named-pipe/Unix-socket SSH-agent fixtures because socket creation is
restricted. These failures must not be reported as passes. Native performance and
all platform-specific behavior must be assessed before releasing this branch.

The Linux password store still uses the existing Rust encrypted-store format;
matching Electron's desktop keyring behavior remains separate work. Terminal
journal write-failure recovery also needs explicit fault-injection coverage.
