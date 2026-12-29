# CipherLoom

Desktop toolkit: Tauri 2, React 19 and TypeScript in `src/`, Rust in `src-tauri/src/`. The repo is public. `README.md` covers setup and structure.

## Rules

- **Merging can publish.** When `master` gets a version that has no GitHub release yet, CI publishes it and the app offers it to every user. Never merge or push to `master` without the owner's yes for that pull request. Releases follow `.claude/skills/release/SKILL.md`, which the owner starts with `/release`.
- **Check changes in the real app.** `invoke` returns `null` in a plain browser tab, so a browser preview never runs the backend.
- **Never lose a user's file.** Write to a `NamedTempFile` in the target's folder and finish with `exports::publish`, which picks a new name instead of overwriting. Rename with `rename_noreplace`. To update a file in place, keep the previous version beside it, as `replace` in `zipedit.rs` does.

## Checks

`npm run lint`, `npm test`, `npm run build`, and for Rust, in PowerShell:

```powershell
. ./src-tauri/target/toolchain/env.ps1
cargo test --lib --manifest-path src-tauri/Cargo.toml
```

`env.ps1` is a local file that `cargo clean` deletes. Without it, set `LIBCLANG_PATH` to the folder holding `libclang.dll`, and `BINDGEN_EXTRA_CLANG_ARGS` to `-I` flags for the Windows SDK `ucrt` and MSVC `include` folders.

## Drive the real app (Windows)

Start a test copy, then use the `playwright` MCP tools, which connect to its window:

```powershell
. ./src-tauri/target/toolchain/env.ps1
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
$env:WEBVIEW2_USER_DATA_FOLDER = "$env:TEMP\cipherloom-test\webview"
$env:APPDATA = "$env:TEMP\cipherloom-test\appdata"
npm run tauri dev
```

The last two folders keep the test copy away from the installed app's settings and presets. Playwright can't use native file dialogs. To save, `invoke` the tool's save command with a path, and report the Save button itself as not verified. To open a file, emit the drop event instead, then pick the tool in the **Choose a tool** window that opens:

```js
await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
  event: "tauri://drag-drop",
  payload: { paths: ["C:\\path\\photo.png"], position: { x: 600, y: 400 } },
});
```
