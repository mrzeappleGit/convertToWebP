# CipherLoom Navigation and Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people browse, search, open files and pass saved results between the eight existing tools without losing work.

**Architecture:** One catalog supplies the dashboard, search and file chooser. A React workspace keeps opened tools mounted by ID and coordinates loading, edits, jobs and close requests. Rust checks local paths and returns real image output paths.

**Tech Stack:** React 19, TypeScript, Vite, Tauri 2, Rust, Vitest, Testing Library and Cargo tests.

**Spec:** [Approved navigation design](../specs/2026-12-13-cipherloom-navigation-design.md)

## Global Constraints

- Keep all eight workflows, preference keys, themes, branding, desktop controls and menus. Launch on Home. No version bump, new utilities, accounts, codec or updater changes.
- Support at least 50 catalog entries, a labeled sidebar at 1200 × 700 and a temporary drawer below 1000 pixels, down to 800 × 500.
- Load each tool on first use. Preserve edits, view state and active jobs while hidden. No unsaved-session restoration after quitting.
- Handle one file or directory per request. Keep routing and history local. No content, thumbnails or pasted text in history. Never process a file automatically.
- Use existing dependencies. Test native operations with fixtures or mocks, never install an update as part of verification.

## Review Focus

1. Repeated PDF exports can reuse a path. Reload changed bytes even when the path matches, retaining prior work on failure (6).
2. A hidden busy or edited tool can be missed by a native close or restart request. Check every open tool once (5).
3. A late async subscription can outlive a closed tab. Reopening must not double progress or file events (5, 7).
4. Damaged preference records or an intentionally empty favorites list must not revive defaults or crash Home (2).
5. Rust emits camelCase conversion statistics. Incorrect field names must not turn savings into NaN or lose actual outputs (4, 8).

---

## File map and conventions

All frontend paths below are relative to `src/`. Create `workspace/` for the catalog, preferences, tab state, tool integration and shell views. Keep tool-specific logic under `components/`. Keep `App.tsx` responsible for window controls, menus, updates and composing the shell. Add scoped layout rules to `styles/workspace.css` using tokens from `styles/theme.css`. Rust stays in `src-tauri/src/lib.rs`.

Run from the repo root in PowerShell. Each test block names the cases and key assertions to add, with setup in that test file. For each commit, stage only that task's listed paths, including its tests, with `git add -- <paths>` and use `git commit -m "<message>" -- <paths>`. Leave unrelated work untouched.

### Task 1 — Catalog, matching and input compatibility

**Files** Create `workspace/catalog.ts` and `__tests__/catalog.test.ts`.

**Interfaces** Consume existing named component exports via dynamic imports. Export `ToolId` from the existing eight tab IDs, `Category = "Images" | "Video" | "Design" | "Files & PDFs" | "Text"`, `Tool = { id: ToolId, name: string, category: Category, icon: string, purpose: string, keywords: string[], accepts: string[], load: () => Promise<{default: ComponentType}> }`, `Input = {path: string, kind: "file" | "folder", hasImages: boolean}`, `tools: Tool[]`, `compatible(input: Input, exclude?: ToolId): Tool[]` and `searchTools(query: string, favorites: ToolId[], entries?: Tool[]): Tool[]`.

- [ ] Add failing cases with these expectations.

```ts
it("requires every word", () => expect(searchTools("RESIZE webp", []).map(t => t.id)).toEqual(["converter"]))
it("matches task synonyms", () => expect(searchTools("shrink mp4", [])[0].id).toBe("vcompress"))
it("excludes the sender", () => expect(compatible({path:"A.PNG",kind:"file",hasImages:false},"crop").map(t=>t.id).sort()).toEqual(["converter","renamer","svg"]))
```

- [ ] Run `npm.cmd test -- catalog.test`. Expect the missing catalog to fail.
- [ ] Move the IDs into the catalog. Use Image Converter for `converter`. Match the design's category and input tables exactly, including wildcard File Renamer and top-level image folders. Use stable literal imports with named-to-default adapters.
- [ ] Implement case-insensitive whitespace token matching over the specified metadata. Rank exact names, prefixes, then other results alphabetically. Empty search preserves favorite order then returns remaining tools alphabetically.
- [ ] Add table cases for each input row, empty query and ranking. For a 50-entry synthetic catalog assert `expect(searchTools("", [], entries)).toHaveLength(50)` and find the last by name without calling loaders.
- [ ] Rerun `npm.cmd test -- catalog.test`. Expect all cases green.
- [ ] Commit `Define searchable tool catalog and input compatibility`.

### Task 2 — Local workspace preferences

**Files** Create `workspace/preferences.ts` and `__tests__/preferences.test.ts`.

**Interfaces** Consume `ToolId`, `tools` and `usePersistentState` from `useSettings.ts`. Export `Recent = {path: string, tool: ToolId, at: number}`, `Prefs = {favorites: ToolId[], collapsed: boolean, history: boolean, recent: Recent[]}`, `readPrefs(raw: unknown): Prefs`, `remember(p: Prefs, item: Recent): Prefs` and `useWorkspacePrefs(): [Prefs, Dispatch<SetStateAction<Prefs>>]`.

- [ ] Test malformed records, explicit empty favorites, deduplication and the cap using 21 distinct fixtures.

```ts
it("respects unstar all", () => expect(readPrefs({favorites:[]}).favorites).toEqual([]))
it("ignores unknown IDs", () => expect(readPrefs({favorites:["gone","pdf","pdf"]}).favorites).toEqual(["pdf"]))
it("bounds history", () => expect(items.reduce(remember,readPrefs(null)).recent).toEqual(items.slice(1).reverse()))
it("does not log when disabled", () => expect(remember(readPrefs({history:false,recent:items}),items[0]).recent).toEqual([]))
```

- [ ] Run `npm.cmd test -- preferences.test` and expect missing exports.
- [ ] Store validated preferences at `cipherloom.workspace.v1`. Default to `converter, vcompress, crop, renamer` in order, expanded and history enabled. Reject malformed paths, timestamps and IDs. Prepend by distinct path with the newest tool and timestamp. Disabling clears history.
- [ ] Rerun `npm.cmd test -- preferences.test usePersistentState`. Expect pass.
- [ ] Commit `Persist favorites, sidebar preference and bounded recent inputs`.

### Task 3 — Home, navigation and open tabs

**Files** Create `workspace/Workspace.tsx`, `workspace/tabs.ts`, `workspace/Dashboard.tsx`, `styles/workspace.css` and `__tests__/Workspace.test.tsx`. Modify `App.tsx` and `__tests__/App.test.tsx`.

**Interfaces** Consume Tasks 1–2. Export `Page = "Home" | "All tools" | "Favorites" | "Recent" | Tool["category"]`, `Tabs = {opened: ToolId[], mru: ToolId[], active: ToolId | null, page: Page}` and `changeTab(state: Tabs, action: {open: ToolId} | {close: ToolId} | {page: Page}): Tabs`. Export `Workspace({onTitle}: {onTitle(label: string): void}): JSX.Element` and `Dashboard({page,prefs,setPrefs,visit,open})` with the preference pair from Task 2, `visit(page: Page): void` and `open(id: ToolId): void`. Use React's JSX namespace. Represent Home as a button outside the tab list.

- [ ] Replace fixed-tab and default Converter assertions. Retain title bar, About and license tests. Add a theme-switch check. Exercise Home, category filtering, unstar-all, collapse, recent removal, clear and disable, then reopen a tool with text in progress.

```ts
it("starts cold", () => { render(<App/>); expect(screen.getByRole("heading",{name:"Home"})).toBeVisible(); expect(screen.queryAllByRole("tab")).toHaveLength(0) })
// After opening Text Formatter twice with Home in between
expect(screen.getAllByRole("tab",{name:"Text Formatter"})).toHaveLength(1)
expect(screen.getByPlaceholderText("Type or paste text here…")).toHaveValue("keep me")
```

- [ ] Run `npm.cmd test -- App.test Workspace.test`. Expect fixed-tab behavior to fail the new tests.
- [ ] Implement `changeTab` with stable tab order and separate activation history. Closing a background tab keeps focus. Closing the active one selects the previous open tool or Home.
- [ ] Replace static imports and eight permanent mounts with module-stable lazy components inside keyed panes, one Suspense boundary per pane. Use `hidden` with explicit CSS and keep inactive panes mounted. Provide named tabs, separate close buttons, Home shortcut and horizontal overflow. Keep title bar status in sync.
- [ ] Render the sidebar, card grid, four favorite slots and three recent rows from real preferences. Show only populated categories, independent star buttons, all favorites, empty guidance and history controls. Wire actual file opening in Task 7.
- [ ] Implement theme-aware layout, manual collapse and a narrow drawer with keyboard dismissal and focus return. Test `expect(drawerButton).toBeVisible()` at 999 pixels and labeled navigation at 1000. Keep each tool's canvas and controls usable at minimum size.
- [ ] Run `npm.cmd test -- App.test Workspace.test` and `npm.cmd run build`. Expect green tests and separate lazy tool chunks.
- [ ] Commit `Launch on Home and retain only opened tool panes`.

### Task 4 — Native input facts and conversion results

**Files** Modify `src-tauri/src/lib.rs` and `components/ImageConverter.tsx`. Test in the Rust tests module and `__tests__/ImageConverter.test.tsx`.

**Interfaces** Return Task 1's `Input` shape from `inspect_input(path: String) -> Result<InputInfo, String>`. Extend `ConvertResult` with `output_paths: Vec<String>`. Consume `{filesProcessed: number, totalFiles: number, inputSizeBytes: number, outputSizeBytes: number, outputPaths: string[]}` in React.

- [ ] Add Rust tests with temporary files for a nested-only folder, top-level uppercase image, missing input and actual conversion output. Mock a conversion in React.

```rust
// inspect_input_reports_top_level_images
assert!(!inspect_input(folder.clone()).unwrap().has_images);
// After adding a top-level A.PNG
assert!(inspect_input(folder).unwrap().has_images);
// conversion_returns_written_files
assert_eq!(json["filesProcessed"], 1);
assert_eq!(json["outputPaths"][0], expected_path);
assert!(std::path::Path::new(&expected_path).is_file());
```

- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml` and `npm.cmd test -- ImageConverter.test`. Expect missing native facts and failed `expect(screen.getByText(/saved 75%/)).toBeVisible()` for 4096 input and 1024 output bytes.
- [ ] Register the command, check readability and file type, and share the converter's extension predicate. Stop scanning at the first eligible direct child. Return actionable errors for unavailable or special paths.
- [ ] Extract `convert_batch(args: ConvertImageArgs, progress: impl Fn(usize, usize, &str)) -> Result<ConvertResult, String>` to test without a window. Keep event names and one-based progress. Collect paths only after successful writes in processing order. Preserve existing failure and encoding behavior.
- [ ] Read the existing camelCase totals correctly in React.
- [ ] Rerun both commands and expect pass.
- [ ] Commit `Inspect local inputs and report actual image outputs`.

### Task 5 — Tool status and close protection

**Files** Create `workspace/session.tsx`, `workspace/guards.ts`, `workspace/desktop.ts` and `__tests__/guards.test.tsx`. Modify `App.tsx`, `workspace/Workspace.tsx`, `components/{ImageConverter,ImageCropper,SvgGenerator,PdfToImage,FileRenamer,VideoConverter,VideoCompressor,TextFormatter}.tsx`, and `src-tauri/capabilities/default.json`.

**Interfaces** Consume `Tabs` and `changeTab`. Provide `SessionProvider({children}: PropsWithChildren)` above the shell, `ToolProvider({id, active, children}: PropsWithChildren<{id: ToolId, active: boolean}>)` per pane and `useToolStatus(busy: boolean, dirty: boolean): void`. Export `useGuard(): (action: "close" | "replace" | "quit" | "install", id?: ToolId) => Promise<boolean>`. In `desktop.ts` export `subscribeClose(allow: () => Promise<boolean>): Promise<() => void>`.

- [ ] Test multiple open tools, hidden edits, close cancellation, successful copy followed by editing and a delayed listener resolving after unmount. Use mocked desktop functions and a deferred confirmation.

```ts
// "busy hidden tab blocks quit and install"
expect(await guard("quit")).toBe(false)
expect(await guard("install")).toBe(false)
expect(install).not.toHaveBeenCalled()
// "cancel keeps both edited tools"
expect(confirmDiscard).toHaveBeenCalledOnce()
expect(remaining).toEqual(["svg","text"])
// "late listener cleans up once"
expect(unlisten).toHaveBeenCalledTimes(1)
```

- [ ] Run `npm.cmd test -- guards.test` and expect missing session exports.
- [ ] Move the existing tab state and workspace preference pair into SessionProvider so shell actions and input requests share one owner. Expose `useWorkspace(): {tabs: Tabs, dispatch: Dispatch<Parameters<typeof changeTab>[1]>, prefs: Prefs, setPrefs: Dispatch<SetStateAction<Prefs>>}`. Track current flags keyed by ID. Clear on unmount. Record running jobs, saves, exports, previews and transfers, and show busy tab indicators. Use safe standalone defaults for existing isolated component tests. Dispose late subscriptions including both Video Converter event handlers under StrictMode.
- [ ] Mark crop edits by changed region until successful save. Mark unexported mapping geometry and unfinished drafts separately. Export clears only completed changes. Mark nonempty formatter input until a successful copy of its current input and mode or clear. Test clipboard rejection and an export with unfinished geometry. Keep pan, zoom and preferences clean.
- [ ] Implement the guard for one target or all open tools. Busy wins and offers navigation. Otherwise show one named discard dialog with Keep editing focused. Coalesce repeated close attempts. Only dispatch a close after approval.
- [ ] Have the title-bar button call the native close request. Register one `onCloseRequested` listener, preventing denied attempts. The installed Tauri handler calls `destroy()` when allowed, so scope `core:window:allow-destroy` to the existing main window capability. Gate the existing install invocation separately before it can trigger app exit. Prevent new jobs during installation. Keep updater internals unchanged.
- [ ] Run `npm.cmd test` and `cargo check --manifest-path src-tauri/Cargo.toml`. Expect pass.
- [ ] Commit `Protect active jobs and unsaved edits across close and update requests`.

### Task 6 — Transactional input loading

**Files** Create `workspace/inputs.tsx` and `__tests__/inputs.test.tsx`. Modify `App.tsx`, `workspace/session.tsx`, `workspace/Workspace.tsx` and `components/{ImageConverter,ImageCropper,SvgGenerator,PdfToImage,FileRenamer,VideoConverter,VideoCompressor}.tsx`.

**Interfaces** Consume Tasks 1–5. Export `useOpenInput(): (id: ToolId, input: Input) => Promise<boolean>` from `InputProvider({children}: PropsWithChildren)` under SessionProvider, and `useInputLoader(load: (input: Input) => Promise<void>): (path: string) => Promise<boolean>` for registration and local picker use. A loader resolves after committing a validated input and rejects without replacing prior work.

- [ ] Test first mount, same-path reload, failure after confirmation, busy target, conflicting renamer sources and StrictMode. Use two different payloads for the same PDF-derived image.

```ts
// "each explicit request reloads even at identical paths"
expect(readFile).toHaveBeenCalledTimes(2)
expect(currentPreview).toBe(secondPreview)
// "failed decode preserves crop and history"
expect(await openInput("crop",badImage)).toBe(false)
expect(currentCrop).toEqual(previousCrop)
expect(recent).toEqual(previousHistory)
```

- [ ] Run `npm.cmd test -- inputs.test` and expect missing input registration.
- [ ] Check compatibility, guard replacement and focus or mount the destination. Deliver each request once by request ID when its loader registers. Lock competing requests through completion. Release locks on cancellation, mount failure or decode error. Record one recent item only after success. Exclude startup restoration and destination paths.
- [ ] Stage image decoding, queue enumeration and PDF first-page rendering before replacing old state. Ensure a late restored queue or page render cannot overwrite a newer selection. Destroy obsolete PDF resources. Clear both mapping collections on successful replacement. Remeasure both canvas tools on reveal without resetting pan or zoom.
- [ ] Route tool pickers and committed typed paths through the same loaders and native inspection. Keep typed drafts separate from loaded paths until Enter, blur or Run commits them once. Disable conflicting actions during load. Video selects an inspected path. Renamer clears the opposite path and stale preview. Keep Text Formatter available for typing and paste.
- [ ] Run `npm.cmd test -- inputs.test ImageCropper SvgGenerator FileRenamer Video ImageConverter`. Expect pass.
- [ ] Commit `Load explicit inputs once and preserve the prior work on failure`.

### Task 7 — Keyboard search and desktop entry points

**Files** Create `workspace/ToolSearch.tsx`, `workspace/InputChooser.tsx` and `__tests__/entry.test.tsx`. Modify `App.tsx`, `workspace/{Workspace,Dashboard,session}.tsx`, `workspace/desktop.ts` and `styles/workspace.css`.

**Interfaces** Consume `searchTools`, `compatible`, `useOpenInput`, `inspect_input` and existing `pick_file` and `pick_folder`. Export `ToolSearch({open,onClose}: {open(id: ToolId): void, onClose(): void})` and `useChooseInput(): (paths: string[], exclude?: ToolId) => Promise<void>` from a shared `InputChooserProvider({children}: PropsWithChildren)` inside InputProvider. Keep `App` as the provider root with a child shell that can access the shared context. Add `subscribeDrop(receive: (paths: string[]) => void): Promise<() => void>` to the desktop adapter.

- [ ] Test Windows/Linux and macOS shortcuts, title-bar launch, typing, navigation, clicks, empty results, focus return, another dialog, late registration and drops over hidden and visible tools.

```ts
// "Escape restores the editor"
expect(editor).toHaveFocus()
// "Enter opens the selected tool without starting it"
expect(screen.getByRole("tab",{name:"Image Converter"})).toBeVisible()
expect(runConversion).not.toHaveBeenCalled()
// "two files are never truncated"
expect(screen.getByText(/drop a folder/i)).toBeVisible()
expect(openInput).not.toHaveBeenCalled()
```

- [ ] Run `npm.cmd test -- entry.test`. Expect missing chooser and search.
- [ ] Use the shared tab dispatch to open a result, and mount a single keyboard-accessible modal for Ctrl+K or Cmd+K and the search button. Trap focus, highlight and scroll the active option, announce selection and empty state, support arrows, Enter, click and Escape. Respect existing modals and editing shortcuts.
- [ ] Register one `onDragDropEvent` listener for drop payloads only, with late cleanup. Route Home File and Folder picks and any drop through inspection and the named compatible-tool chooser. Explain multiple or inaccessible inputs. For Recent, recheck the path and reopen directly in its saved tool. Offer removal if missing.
- [ ] Run `npm.cmd test -- entry.test App.test Workspace.test`. Expect pass with a single callback after remount.
- [ ] Commit `Add keyboard search, native drops and recent file reopening`.

### Task 8 — Send saved outputs to another tool

**Files** Create `workspace/SendTo.tsx` and `__tests__/SendTo.test.tsx`. Modify `components/{ImageConverter,ImageCropper,PdfToImage,VideoConverter,VideoCompressor}.tsx`.

**Interfaces** Consume `useChooseInput` and Task 4's conversion result. Export `SendTo({source,paths}: {source: ToolId, paths: string[]})`. Pass one selected output as `[path]` and exclude `source`.

- [ ] Test every producer with the real response shape, cancellation, failure and a batch containing two names.

```ts
// "passes the selected returned path and excludes its producer"
expect(choose).toHaveBeenCalledWith(["C:/out/new-name-2.webp"],"converter")
// "new input or failed retry removes the previous action"
expect(screen.queryByRole("button",{name:"Send to"})).toBeNull()
```

- [ ] Run `npm.cmd test -- SendTo.test`. Expect missing action.
- [ ] Expose successful crop, PDF and video conversion return strings, compressor `outputPath` and image `outputPaths`. Keep errors separate. Invalidate on input, page or crop changes, new run and failure. Offer a filename picker for multiple outputs. Leave the source open and preserve destination options.
- [ ] Run `npm.cmd test -- SendTo.test inputs.test`. Expect pass.
- [ ] Commit `Hand off successful saved files to compatible tools`.

### Task 9 — End-to-end regression checks and guide

**Files** Create `__tests__/workspaceFlow.test.tsx`. Update `README.md`.

**Interfaces** Exercise the real `App`, mocking only native and browser boundaries via `invoke.ts`, `workspace/desktop.ts` and canvas fixtures.

- [ ] Add a regression through the public UI with a saved crop fixture and no prior tabs.

```ts
// "crop, save, send, return Home and reopen the converter"
expect(screen.getByDisplayValue("C:/out/cover-cropped.png")).toBeVisible()
expect(screen.getAllByRole("tab")).toHaveLength(2)
expect(convertImages).not.toHaveBeenCalled()
```

- [ ] Run `npm.cmd test -- workspaceFlow.test`. If red, fix the owning integration and repeat until green.
- [ ] Run `npm.cmd test`, `npm.cmd run build` and `cargo test --manifest-path src-tauri/Cargo.toml`. Require zero failures and successful builds. Check the emitted chunks and confirm unopened tools do not initialize on Home.
- [ ] Run `npm.cmd run tauri dev` with disposable local fixtures. At 1200 × 700 and 800 × 500 in dark and light themes verify keyboard focus, drawer, native file and folder drops, recent controls and actual crop-to-converter output. Return to a running video from Home, try closing during work, then cancel quit with a hidden edited tab. Verify a clean close after saving. Record observed outcomes and any untested platforms.
- [ ] Update navigation, shortcuts, local history controls, single-input limit and Send to examples in the guide. Run `git diff --check` and expect no whitespace errors.
- [ ] Commit `Verify the connected workspace and document navigation`.
