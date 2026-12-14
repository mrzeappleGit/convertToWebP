# CipherLoom Phase 3 · Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the 32 tools through six shared features and ship six editable workflows.

**Architecture:** Keep workflow documents independent of the editors. Compile validated graphs into operations and run a single session queue across tabs, watches and manual exports. Reuse local operations from the earlier phases.

**Tech Stack:** Tauri 2, React 19, TypeScript, Rust, Vite, Vitest, Testing Library and Cargo. Use the existing local FFmpeg lookup for media.

**Spec:** [Approved toolkit and workflows design](../specs/2026-12-13-cipherloom-toolkit-and-workflows-design.md) · [Phase 1](2026-12-13-cipherloom-everyday-essentials.md) → [Phase 2](2026-12-13-cipherloom-creative-production.md) → **Phase 3**

## Global Constraints

- Read the design alongside this plan. Preserve all existing IDs, preferences, shortcuts, favorites, tabs, themes, updates and the release version. Keep the branch local.
- Support keyboard use and 800 × 500. Load costly modules only when needed. No model checks or network requests on startup. Process locally and keep drafts, pasted data and media out of history.
- No input modification or output replacement. Stage native writes in the destination directory and call `exports::publish(file: NamedTempFile, target: &Path) -> Result<String, String>`. Expose actual paths in `SendTo` for compatible files. Never run an action on handoff.
- Start from the verified phase 2 build. No background service, cloud, automatic backlog, arbitrary code, implicit downloads or in-place workflow edits. No auto-run from search. One heavy operation at a time.
- Steps and Advanced edit one versioned graph. Run snapshots and source checks protect pending outputs. Preserve successful branches on failure, retry and cancellation.

## Review Focus

1. A saved branch must survive Steps, Advanced, undo and reload without data loss.
2. A modified or missing input must prevent publication and retry against the wrong bytes.
3. A watched output redirected through a link must never reenter the watched inputs.
4. An edited preset or missing brand asset must never silently change an enabled watch.
5. A paused or partially failed batch must not stall quit or duplicate successful exports.

---

## File map and shared interfaces

Before Task 1, record the current commit, `npm.cmd run lint` findings and three cold launch timings with the prior Windows build. After each task, run `npm.cmd test -- catalog Workspace` as well as its focused tests. Require green tests and independent review before moving to the next task.

Place screens under `A/` = `src/automation/`. Add each lazy Automation page as it ships via W/tabs.ts, W/Workspace.tsx and W/Dashboard.tsx without increasing the tool count. Keep them mounted under the session provider, including dirty workflow drafts. Native file, process and watch operations live in R/. Keep large payloads off the UI thread.

Use one serializable `Options = Record<string, unknown>` validated by operation-specific schemas. Reference immutable versioned records by stable IDs. Store named presets, workflows, kits and watch definitions in separate local namespaces with atomic replacement, validating and preserving unknown versions for recovery. Jobs and their payloads stay session-only. Pass job IDs through phase 2’s C/creativeJobs.ts and R/jobs.rs.

Paths below use `C/` for `src/components/`, `W/` for `src/workspace/`, `R/` for `src-tauri/src/` and `T/` for `src/__tests__/`. Register new native commands in `R/lib.rs`. Native signatures show the success payload of `Result<_, String>`. Use `src/invoke.ts` with camelCase payloads. Include dependency manifests, lockfiles and license notices in the consuming task. All tests use temporary fixtures.

### Task 1 · Custom Presets

**Files:** A/Presets.tsx, A/options.ts, A/library.ts, R/library.rs, C/ToolPanel.tsx and configurable panels under C/. Test in `T/Presets.test.tsx` and the native module’s `library` tests.

**Interfaces:** `saveRecord(kind: string, id: string, version: number, value: Options): Promise<void>` and `presetOptions(tool: ToolId, draft: Options): Options`. Provide typed adapters per tool.

- [x] Add `Presets · Custom Presets` checks. `expect(presetOptions("crop",{aspect:"1:1",x:8,path:"a"})).toEqual({aspect:"1:1"})`. Table-test all 32 IDs for explicit support or no reusable settings, old versions, invalid values and no side effects on apply.

- [x] Run `npm.cmd test -- Presets` and `cargo test --manifest-path src-tauri/Cargo.toml library`. Confirm the missing behavior fails.

- [x] Implement atomic, validated named storage with list, load, duplicate, rename and delete. Keep incompatible versions intact. Use per-tool allowlists excluding paths, content and selections.

- [x] Attach controls to every configurable panel, including legacy tools. Persist crop ratio and rename rules without geometry or file choices. Hide controls with no settings. Apply by value through unsaved-work guards and support the same values in workflow steps.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Save named reusable tool settings locally"`.

### Task 2 · Brand Kits

**Files:** A/BrandKits.tsx, A/brand.ts, R/brand.rs, C/Watermark.tsx, C/Screenshot.tsx, C/Captions.tsx. Test in `T/BrandKits.test.tsx` and the native module’s `brand` tests.

**Interfaces:** `resolveKit(id: string): Promise<BrandSnapshot>` with logo path and fingerprint, colors and installed fonts. Use `saveRecord`.

- [x] Add `BrandKits · Brand Kits` checks. `expect(snapshot.colors[0]).toBe("#224466")` after editing the saved kit. Test replaced logos, missing fonts, renamed kits, deleted assets and canceled application.

- [x] Run `npm.cmd test -- BrandKits` and `cargo test --manifest-path src-tauri/Cargo.toml brand`. Confirm the missing behavior fails.

- [x] Create named kit editing and previews. Resolve asset references before export, pin approved values and detect changes. Offer kit choices in watermark, annotation and caption styling with an explicit missing-asset error.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Reuse verified brand assets across tools"`.

### Task 3 · Session queue and safe manual exports

**Files:** A/queue.ts, A/Queue.tsx, R/queue.rs, R/lib.rs, R/jobs.rs, W/SessionProvider.tsx, W/guards.ts and participating C/ panels. Test in `T/JobQueue.test.tsx` and the native module’s `queue` tests.

**Interfaces:** `enqueue(job: JobSpec): string`, `pauseQueue(paused: boolean): void`, `cancelRun(id: string): Promise<void>`, `retryFailed(id: string): Promise<string>`. JobSpec identifies a run, source stamp, path, operation settings, dependencies and output target.

- [x] Add `JobQueue · Session queue and safe manual exports` checks. `expect(maxActiveHeavyJobs).toBe(1)`. Assert paused folders stop between files, edits or deletion before read, publish or retry block that source, canceled jobs cannot publish, retry preserves successes, and quit and install protect pending jobs.

- [x] Run `npm.cmd test -- JobQueue` and `cargo test --manifest-path src-tauri/Cargo.toml queue`. Confirm the missing behavior fails.

- [x] Snapshot identity, size and modification time at enqueue for every source, including all parts of a join. Retain references and stamps only, with no session-long media copies. Check again natively before reading, publishing and retrying. If any input changes or disappears, discard unpublished results for that source and require a fresh run. Use private per-run staging, cancellation-aware publication and collision-safe outputs. Keep progress and errors per file and branch.

- [x] Use one scheduler and a visible 500-pending-file cap. Reject an oversized submission before enqueueing any files and explain how to split it. Test 500 accepted and 501 rejected against an empty queue. Stop new steps on pause. Resume or cancel with cleanup before quit, then run ordinary dirty guards. Handle pending model work and late child events.

- [x] Connect ImageConverter, VideoConverter, VideoCompressor, Gif, Audio, new batch and media exports, PDF Toolkit and model inference. Split folders by file. Replace direct destination writes in queued paths. Keep quick saves, live previews and in-place File Renamer outside the queue.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Queue manual exports with cancellation and file guards"`.

### Task 4 · Workflow Builder and Steps

**Files:** A/graph.ts, A/actions.ts, A/Steps.tsx, A/WorkflowBuilder.tsx, A/runner.ts, R/workflow.rs, W/Workspace.tsx, W/tabs.ts, W/Dashboard.tsx. Test in `T/WorkflowSteps.test.tsx`.

**Interfaces:** `type Graph = {version:1,id:string,nodes:NodeSpec[],edges:Edge[],positions:Record<string,[number,number]>}`. `validate(graph: Graph): Issue[]`, `previewRun(graph: Graph, paths: string[]): Promise<RunPreview>` and `runWorkflow(preview: RunPreview): string[]` call the shared queue.

- [x] Add `WorkflowSteps · Workflow Builder and Steps` checks and test rejected targets in `R/workflow.rs` using `cargo test --manifest-path src-tauri/Cargo.toml workflow` before and after implementation. `expect(validate(cycle).length).toBeGreaterThan(0)`. Reject disconnected paths, merges, incompatible ports, invalid settings, missing destinations and models. Test equal outputs from saved and reopened linear graphs, stored preset independence, a stale run preview after settings change and canceled Run.

- [x] Run `npm.cmd test -- WorkflowSteps`. Confirm the missing behavior fails.

- [x] Define stable node IDs, operation settings, typed edges and named export destinations. Validate native file targets and settings again at the execution boundary in R/workflow.rs. Require one input, valid directed paths and Export or Skip terminals. Store a single graph and undo history. Never mutate a saved or running definition through the editor.

- [x] Implement blank, save, duplicate, open, add, reorder, configure, undo and remove. List prerequisites and interactive exclusions. Accept file, selection or top-level folder. Preview destination names, prompt for missing settings and enqueue only on Run.

- [x] Register fit, resize, crop, format conversion with quality or target bytes, metadata cleanup, watermark, background removal, SVG optimization, copy naming and export. Reuse earlier operations with validated settings. Execute image workflows end to end without opening tool tabs.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Build and run linear workflows"`.

### Task 5 · Advanced editor and conditional branches

**Files:** A/Advanced.tsx, A/NodeList.tsx, A/graph.ts, A/Steps.tsx, A/runner.ts, A/actions.ts, R/workflow.rs. Test in `T/Advanced.test.tsx`.

**Interfaces:** `isLinear(graph: Graph): boolean`, `copyPath(graph: Graph, ids: string[]): Graph` and `selectEdges(node: NodeSpec, facts: FileFacts): Edge[]`. Use `validate` and `previewRun` for both editors.

- [x] Add `Advanced · Advanced editor and conditional branches` checks. `expect(afterRoundTrip).toEqual(originalGraph)` with custom positions, undo and multiple outputs. Check keyboard connections, read-only branch outline, declined path copy, both condition outcomes, explicit Skip and sibling success on one failure.

- [x] Run `npm.cmd test -- Advanced`. Confirm the missing behavior fails.

- [x] Add keyboard and pointer connections, pan, zoom, layout and an accessible list alternative. Preserve settings, positions and undo when switching. With branches or conditions show every route read-only in Steps. Confirm exclusions before creating a separate unconditional copy.

- [x] Implement fan-out and true or false routes on current type, byte size, width, height and duration. Make unavailable facts explicit. Show per-branch estimates when actual destinations depend on a condition. Share intermediates safely, release after last consumer and recompute only needed dependencies for failed outputs.

- [x] Add fixed single-clip trim, video and audio conversion, extraction of audio or frames and caption generation. Check prerequisites, orientation, time ranges, source stamps and target uniqueness before publishing independent branch results.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Edit and run branching workflows without flattening"`.

### Task 6 · Six editable templates

**Files:** A/templates.ts, A/WorkflowBuilder.tsx, A/runner.ts. Test in `T/Templates.test.tsx`.

**Interfaces:** `templates(): readonly Graph[]` and `instantiate(template: Graph): Graph` using the common graph validator and operation registry.

- [x] Add `Templates · Six editable templates` checks. `expect(templates()).toHaveLength(6)`. Assert three YouTube destinations, three social sizes, codec pairs, privacy skips, logo prerequisites and missing settings that prevent Run.

- [x] Run `npm.cmd test -- Templates`. Confirm the missing behavior fails.

- [x] Create editable copies for Website Image Optimizer (fit 1920 px, clean, slug, target 200 KB WebP), YouTube Publishing Kit (MP4, thumbnail and SRT), Social Media Export Pack (square, portrait and vertical), Podcast Audio Preparation (WAV and MP3), Client Branding Pack (logo, web and social) and Privacy and Metadata Cleanup (verify or skip).

- [x] Prompt for destination, time, kit, model and other required values before running. Keep the supplied templates immutable. Exercise each through the production runner.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Ship six editable workflow templates"`.

### Task 7 · Watch Folders

**Files:** A/WatchFolders.tsx, A/watch.ts, R/watch.rs, A/queue.ts, W/SessionProvider.tsx. Test in `T/WatchFolders.test.tsx` and the native module’s `watch` tests.

**Interfaces:** `previewWatch(draft: WatchDraft): Promise<WatchPreview>`, `enableWatch(preview: WatchPreview): Promise<string>` and `pauseWatch(id: string, paused: boolean): Promise<void>`. Use `previewRun` and `runWorkflow` with pinned graph, kit and destination values.

- [x] Add `WatchFolders · Watch Folders` checks. `expect(enqueuedNames).toEqual(["fresh.png"])` after baseline, temporary rename, duplicate events, overwrite, atomic replacement and resume. Exercise nested paths, aliases, redirected output after preview, edited kits, missing assets and a full queue.

- [x] Run `npm.cmd test -- WatchFolders` and `cargo test --manifest-path src-tauri/Cargo.toml watch`. Confirm the missing behavior fails.

- [x] Dry-run before explicit enablement. Resolve all active input and output trees, reject cross-watch overlaps and links and revalidate before writes. Show active watches, skipped files, manual retry, pause, disable and explicit reapproval of changed settings.

- [x] Only while open, baseline existing top-level names on enable, startup and resume. Observe new names, exclude links, directories and temporary files, debounce duplicates and check stable size, modification time and readability before queueing. No backlog or repeat by filename.

- [x] Keep watch settings independent of edited presets. Pause visibly if assets change, prerequisites disappear or the queue fills. Tear down subscriptions on pause, disable or shutdown.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Run explicitly enabled folder workflows safely"`.

### Task 8 · Quick Actions

**Files:** W/ToolSearch.tsx, W/SessionProvider.tsx, A/QuickActions.tsx, R/shortcut.rs, R/lib.rs. Test in `T/QuickActions.test.tsx` and the native module’s `shortcut` tests.

**Interfaces:** `searchActions(query: string): ActionResult[]` and `set_shortcut(binding: Option<String>) -> ()`. Action results identify a tool, preset or workflow by stable ID.

- [x] Add `QuickActions · Quick Actions` checks. `expect(runWorkflow).not.toHaveBeenCalled()` after opening a matched workflow. Verify keyboard navigation, conflicts, disabled or unsupported shortcuts, replacement guards, focus restoration and Ctrl+K or Cmd+K.

- [x] Run `npm.cmd test -- QuickActions` and `cargo test --manifest-path src-tauri/Cargo.toml shortcut`. Confirm the missing behavior fails.

- [x] Extend existing search with grouped preset and workflow matches. Load definitions on demand and show settings, input and destination confirmation before explicit Run.

- [x] Offer an opt-in app-running global shortcut, preserve the old binding on failure, bring the window forward on activation and unregister on disable or exit. Keep in-app shortcuts independent.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Launch tools presets and workflows from search"`.

## Phase 3 Windows milestone

- [x] Run `npm.cmd test`, `cargo test --manifest-path src-tauri/Cargo.toml` and `git diff --check`. Require zero failures. Compare `npm.cmd run lint` with the pre-phase baseline and resolve new findings.

- [x] Run `npm.cmd run tauri build -- --no-bundle`. Expect type checking, bundling and native compilation to pass. Preserve a verified copy as `src-tauri/target/release/CipherLoom-Toolkit-3.exe` alongside resources. Keep earlier builds.

- [x] Open the packaged app with a fresh profile. Check 32 tools, Home routing, search, favorites, tabs, close and update guards, light and dark themes, every theme at 800 × 500 and 1200 × 700. Compare three cold starts against the existing build on this machine. Confirm immediate themed background, no white flash, no eager tool chunks and no new startup requests.

- [x] Run all six templates with real files offline. Compare Steps and Advanced exports, inspect a failed branch and retry, replace a source, redirect an output, overflow the queue and test watch pause and restart. Verify no media history or startup model probes.

- [x] Verify native shortcuts, capture and offline inference on the test platform. Review the complete diff against `ea59a9c` and confirm the final executable and accompanying resources match the tested build.

- [x] Update `README.md` with actual controls, formats, limitations and tested platforms. Record phase results here, commit the guide and checklist by path and review the phase diff before continuing.

Windows verification on 14 December 2026 at d76b913

- All 588 frontend tests and 110 standard Rust tests passed. Four additional offline fixture tests passed with local model weights and real media. The separate network download test was excluded. TypeScript, Vite, the release build and Git whitespace checks passed.
- Repository-wide ESLint still reports generated files under src-tauri/target, the pre-existing Vite configuration issue and 28 tracked src errors. A rule, file and message comparison against the 29-error baseline found no new source errors.
- The local Windows build reached Home in 624, 873 and 746 ms on fresh profiles. Earlier measurements on this machine were 1,363, 941 and 983 ms for Phase 2 and 1,405, 735 and 848 ms for the 18-tool build. A launch probe sampled the client background 264 times over about two seconds and found no white screen. Startup loaded the shell and library without tool panels or model probes. The existing delayed release check remains.
- Checked all 32 tools, Home routing, tabs, favorites and automation pages in ten themes at 800 × 500 and 1200 × 700. Checked unsaved draft and pending-queue guards, the update guard in tests, and native Windows screen capture. One immediate automated Ctrl+K attempt timed out at first paint. Three repeats with 250 ms for initialization reached grouped results and staged a preset and workflow with explicit confirmation. Canceling a replacement kept both drafts. A real Windows registration conflict kept the previous key. A WM_HOTKEY message to the test process restored the minimized app to the foreground. Restart restored the binding, and disabling it released the key.
- The six built-in templates created twelve inspected outputs from offline fixtures. Checked WebP dimensions and size, H.264/AAC and a still frame, offline speech and SRT, three social sizes, WAV and MP3, visible branding on both copies and verified JPEG cleanup with unsupported files skipped. Reopened Steps and Advanced exports matched byte-for-byte. Checked conditional routing, partial failure and retry, replaced sources and redirected destinations. Verified offline segmentation, speech and native capture.
- Watches ignored existing and nested files, coalesced temporary renames, skipped replacements until manual approval, kept approved settings through library edits and restart, and paused on a missing logo, a redirected folder or a full queue. With 499 queued files and three arrivals, one ran automatically and the other two stayed available for manual submission. No automatic backlog after resume or restart. Session job paths were absent from saved watch definitions.
- Verified the SHA-256 of the packaged executable against the tested build and both companion binaries against their sources. Kept the two earlier milestones, the release version and the local branch. macOS and Linux desktop behavior remains unverified.

### Post-review verification

At 0e36046, manual and workflow filenames agreed across the four case options with slug formatting both on and off. The packaged app rejected unsafe names and collisions, preserved the existing target, and completed a case-only rename on Windows. A mixed workflow exported the matching JPEG while the unrelated text file stayed exclusively locked. A flaky test for missing files now waits for the session to persist the previous path before testing replacement.

The final run passed 589 frontend tests, 113 standard native tests, and four offline fixture tests. The network test stayed excluded. Lint found 28 existing source errors, one existing configuration error and generated target files. There were no new tracked source errors. The focused final review accepted all fixes.

Fresh Home timings after the fixes were 801, 787 and 1,079 ms. All 268 startup samples were dark. On the earlier shortcut timing check, the same immediate automated keypress failed to reach the DOM on both prior builds. A separate DOM event at first Home display opened search immediately. On the final package, search opened at startup, the workflow required explicit Run, and all six templates passed again.

Windows executable SHA-256 was 9CF86C2560AAAD492B7AE269D42C4603E8876F0621331C25F574011F5287F333.
