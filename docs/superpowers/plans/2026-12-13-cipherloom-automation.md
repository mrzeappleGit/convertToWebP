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

- [ ] Add `Presets · Custom Presets` checks. `expect(presetOptions("crop",{aspect:"1:1",x:8,path:"a"})).toEqual({aspect:"1:1"})`. Table-test all 32 IDs for explicit support or no reusable settings, old versions, invalid values and no side effects on apply.

- [ ] Run `npm.cmd test -- Presets` and `cargo test --manifest-path src-tauri/Cargo.toml library`. Confirm the missing behavior fails.

- [ ] Implement atomic, validated named storage with list, load, duplicate, rename and delete. Keep incompatible versions intact. Use per-tool allowlists excluding paths, content and selections.

- [ ] Attach controls to every configurable panel, including legacy tools. Persist crop ratio and rename rules without geometry or file choices. Hide controls with no settings. Apply by value through unsaved-work guards and support the same values in workflow steps.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Save named reusable tool settings locally"`.

### Task 2 · Brand Kits

**Files:** A/BrandKits.tsx, A/brand.ts, R/brand.rs, C/Watermark.tsx, C/Screenshot.tsx, C/Captions.tsx. Test in `T/BrandKits.test.tsx` and the native module’s `brand` tests.

**Interfaces:** `resolveKit(id: string): Promise<BrandSnapshot>` with logo path and fingerprint, colors and installed fonts. Use `saveRecord`.

- [ ] Add `BrandKits · Brand Kits` checks. `expect(snapshot.colors[0]).toBe("#224466")` after editing the saved kit. Test replaced logos, missing fonts, renamed kits, deleted assets and canceled application.

- [ ] Run `npm.cmd test -- BrandKits` and `cargo test --manifest-path src-tauri/Cargo.toml brand`. Confirm the missing behavior fails.

- [ ] Create named kit editing and previews. Resolve asset references before export, pin approved values and detect changes. Offer kit choices in watermark, annotation and caption styling with an explicit missing-asset error.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Reuse verified brand assets across tools"`.

### Task 3 · Session queue and safe manual exports

**Files:** A/queue.ts, A/Queue.tsx, R/queue.rs, R/lib.rs, R/jobs.rs, W/SessionProvider.tsx, W/guards.ts and participating C/ panels. Test in `T/JobQueue.test.tsx` and the native module’s `queue` tests.

**Interfaces:** `enqueue(job: JobSpec): string`, `pauseQueue(paused: boolean): void`, `cancelRun(id: string): Promise<void>`, `retryFailed(id: string): Promise<string>`. JobSpec identifies a run, source stamp, path, operation settings, dependencies and output target.

- [ ] Add `JobQueue · Session queue and safe manual exports` checks. `expect(maxActiveHeavyJobs).toBe(1)`. Assert paused folders stop between files, edits or deletion before read, publish or retry block that source, canceled jobs cannot publish, retry preserves successes, and quit and install protect pending jobs.

- [ ] Run `npm.cmd test -- JobQueue` and `cargo test --manifest-path src-tauri/Cargo.toml queue`. Confirm the missing behavior fails.

- [ ] Snapshot identity, size and modification time at enqueue for every source, including all parts of a join. Retain references and stamps only, with no session-long media copies. Check again natively before reading, publishing and retrying. If any input changes or disappears, discard unpublished results for that source and require a fresh run. Use private per-run staging, cancellation-aware publication and collision-safe outputs. Keep progress and errors per file and branch.

- [ ] Use one scheduler and a visible 500-pending-file cap. Reject an oversized submission before enqueueing any files and explain how to split it. Test 500 accepted and 501 rejected against an empty queue. Stop new steps on pause. Resume or cancel with cleanup before quit, then run ordinary dirty guards. Handle pending model work and late child events.

- [ ] Connect ImageConverter, VideoConverter, VideoCompressor, Gif, Audio, new batch and media exports, PDF Toolkit and model inference. Split folders by file. Replace direct destination writes in queued paths. Keep quick saves, live previews and in-place File Renamer outside the queue.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Queue manual exports with cancellation and file guards"`.

### Task 4 · Workflow Builder and Steps

**Files:** A/graph.ts, A/actions.ts, A/Steps.tsx, A/WorkflowBuilder.tsx, A/runner.ts, R/workflow.rs, W/Workspace.tsx, W/tabs.ts, W/Dashboard.tsx. Test in `T/WorkflowSteps.test.tsx`.

**Interfaces:** `type Graph = {version:1,id:string,nodes:NodeSpec[],edges:Edge[],positions:Record<string,[number,number]>}`. `validate(graph: Graph): Issue[]`, `previewRun(graph: Graph, paths: string[]): Promise<RunPreview>` and `runWorkflow(preview: RunPreview): string[]` call the shared queue.

- [ ] Add `WorkflowSteps · Workflow Builder and Steps` checks and test rejected targets in `R/workflow.rs` using `cargo test --manifest-path src-tauri/Cargo.toml workflow` before and after implementation. `expect(validate(cycle).length).toBeGreaterThan(0)`. Reject disconnected paths, merges, incompatible ports, invalid settings, missing destinations and models. Test equal outputs from saved and reopened linear graphs, stored preset independence, a stale run preview after settings change and canceled Run.

- [ ] Run `npm.cmd test -- WorkflowSteps`. Confirm the missing behavior fails.

- [ ] Define stable node IDs, operation settings, typed edges and named export destinations. Validate native file targets and settings again at the execution boundary in R/workflow.rs. Require one input, valid directed paths and Export or Skip terminals. Store a single graph and undo history. Never mutate a saved or running definition through the editor.

- [ ] Implement blank, save, duplicate, open, add, reorder, configure, undo and remove. List prerequisites and interactive exclusions. Accept file, selection or top-level folder. Preview destination names, prompt for missing settings and enqueue only on Run.

- [ ] Register fit, resize, crop, format conversion with quality or target bytes, metadata cleanup, watermark, background removal, SVG optimization, copy naming and export. Reuse earlier operations with validated settings. Execute image workflows end to end without opening tool tabs.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Build and run linear workflows"`.

### Task 5 · Advanced editor and conditional branches

**Files:** A/Advanced.tsx, A/NodeList.tsx, A/graph.ts, A/Steps.tsx, A/runner.ts, A/actions.ts, R/workflow.rs. Test in `T/Advanced.test.tsx`.

**Interfaces:** `isLinear(graph: Graph): boolean`, `copyPath(graph: Graph, ids: string[]): Graph` and `selectEdges(node: NodeSpec, facts: FileFacts): Edge[]`. Use `validate` and `previewRun` for both editors.

- [ ] Add `Advanced · Advanced editor and conditional branches` checks. `expect(afterRoundTrip).toEqual(originalGraph)` with custom positions, undo and multiple outputs. Check keyboard connections, read-only branch outline, declined path copy, both condition outcomes, explicit Skip and sibling success on one failure.

- [ ] Run `npm.cmd test -- Advanced`. Confirm the missing behavior fails.

- [ ] Add keyboard and pointer connections, pan, zoom, layout and an accessible list alternative. Preserve settings, positions and undo when switching. With branches or conditions show every route read-only in Steps. Confirm exclusions before creating a separate unconditional copy.

- [ ] Implement fan-out and true or false routes on current type, byte size, width, height and duration. Make unavailable facts explicit. Show per-branch estimates when actual destinations depend on a condition. Share intermediates safely, release after last consumer and recompute only needed dependencies for failed outputs.

- [ ] Add fixed single-clip trim, video and audio conversion, extraction of audio or frames and caption generation. Check prerequisites, orientation, time ranges, source stamps and target uniqueness before publishing independent branch results.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Edit and run branching workflows without flattening"`.

### Task 6 · Six editable templates

**Files:** A/templates.ts, A/WorkflowBuilder.tsx, A/runner.ts. Test in `T/Templates.test.tsx`.

**Interfaces:** `templates(): readonly Graph[]` and `instantiate(template: Graph): Graph` using the common graph validator and operation registry.

- [ ] Add `Templates · Six editable templates` checks. `expect(templates()).toHaveLength(6)`. Assert three YouTube destinations, three social sizes, codec pairs, privacy skips, logo prerequisites and missing settings that prevent Run.

- [ ] Run `npm.cmd test -- Templates`. Confirm the missing behavior fails.

- [ ] Create editable copies for Website Image Optimizer (fit 1920 px, clean, slug, target 200 KB WebP), YouTube Publishing Kit (MP4, thumbnail and SRT), Social Media Export Pack (square, portrait and vertical), Podcast Audio Preparation (WAV and MP3), Client Branding Pack (logo, web and social) and Privacy and Metadata Cleanup (verify or skip).

- [ ] Prompt for destination, time, kit, model and other required values before running. Keep the supplied templates immutable. Exercise each through the production runner.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Ship six editable workflow templates"`.

### Task 7 · Watch Folders

**Files:** A/WatchFolders.tsx, A/watch.ts, R/watch.rs, A/queue.ts, W/SessionProvider.tsx. Test in `T/WatchFolders.test.tsx` and the native module’s `watch` tests.

**Interfaces:** `previewWatch(draft: WatchDraft): Promise<WatchPreview>`, `enableWatch(preview: WatchPreview): Promise<string>` and `pauseWatch(id: string, paused: boolean): Promise<void>`. Use `previewRun` and `runWorkflow` with pinned graph, kit and destination values.

- [ ] Add `WatchFolders · Watch Folders` checks. `expect(enqueuedNames).toEqual(["fresh.png"])` after baseline, temporary rename, duplicate events, overwrite, atomic replacement and resume. Exercise nested paths, aliases, redirected output after preview, edited kits, missing assets and a full queue.

- [ ] Run `npm.cmd test -- WatchFolders` and `cargo test --manifest-path src-tauri/Cargo.toml watch`. Confirm the missing behavior fails.

- [ ] Dry-run before explicit enablement. Resolve all active input and output trees, reject cross-watch overlaps and links and revalidate before writes. Show active watches, skipped files, manual retry, pause, disable and explicit reapproval of changed settings.

- [ ] Only while open, baseline existing top-level names on enable, startup and resume. Observe new names, exclude links, directories and temporary files, debounce duplicates and check stable size, modification time and readability before queueing. No backlog or repeat by filename.

- [ ] Keep watch settings independent of edited presets. Pause visibly if assets change, prerequisites disappear or the queue fills. Tear down subscriptions on pause, disable or shutdown.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Run explicitly enabled folder workflows safely"`.

### Task 8 · Quick Actions

**Files:** W/ToolSearch.tsx, W/SessionProvider.tsx, A/QuickActions.tsx, R/shortcut.rs, R/lib.rs. Test in `T/QuickActions.test.tsx` and the native module’s `shortcut` tests.

**Interfaces:** `searchActions(query: string): ActionResult[]` and `set_shortcut(binding: Option<String>) -> ()`. Action results identify a tool, preset or workflow by stable ID.

- [ ] Add `QuickActions · Quick Actions` checks. `expect(runWorkflow).not.toHaveBeenCalled()` after opening a matched workflow. Verify keyboard navigation, conflicts, disabled or unsupported shortcuts, replacement guards, focus restoration and Ctrl+K or Cmd+K.

- [ ] Run `npm.cmd test -- QuickActions` and `cargo test --manifest-path src-tauri/Cargo.toml shortcut`. Confirm the missing behavior fails.

- [ ] Extend existing search with grouped preset and workflow matches. Load definitions on demand and show settings, input and destination confirmation before explicit Run.

- [ ] Offer an opt-in app-running global shortcut, preserve the old binding on failure, bring the window forward on activation and unregister on disable or exit. Keep in-app shortcuts independent.

- [ ] Repeat the focused commands. Expect all relevant cases to pass.

- [ ] Stage only this task’s files and commit with `git commit -m "Launch tools presets and workflows from search"`.

## Phase 3 Windows milestone

- [ ] Run `npm.cmd test`, `cargo test --manifest-path src-tauri/Cargo.toml` and `git diff --check`. Require zero failures. Compare `npm.cmd run lint` with the pre-phase baseline and resolve new findings.

- [ ] Run `npm.cmd run tauri build -- --no-bundle`. Expect type checking, bundling and native compilation to pass. Preserve a verified copy as `src-tauri/target/release/CipherLoom-Toolkit-3.exe` alongside resources. Keep earlier builds.

- [ ] Open the packaged app with a fresh profile. Check 32 tools, Home routing, search, favorites, tabs, close and update guards, light and dark themes, every theme at 800 × 500 and 1200 × 700. Compare three cold starts against the existing build on this machine. Confirm immediate themed background, no white flash, no eager tool chunks and no new startup requests.

- [ ] Run all six templates with real files offline. Compare Steps and Advanced exports, inspect a failed branch and retry, replace a source, redirect an output, overflow the queue and test watch pause and restart. Verify no media history or startup model probes.

- [ ] Verify native shortcuts, capture and offline inference on the test platform. Review the complete diff against `ea59a9c` and confirm the final executable and accompanying resources match the tested build.

- [ ] Update `README.md` with actual controls, formats, limitations and tested platforms. Record phase results here, commit the guide and checklist by path and review the phase diff before continuing.
