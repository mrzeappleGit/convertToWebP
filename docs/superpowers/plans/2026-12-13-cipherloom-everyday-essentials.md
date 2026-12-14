# CipherLoom Phase 1 · Everyday Essentials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship seven new tools alongside the existing 18 in a usable 25-tool desktop build.

**Architecture:** Reuse the workspace for routing and guards. Put parsers and document edits in lazy workers and use native code for desktop capture, large reads and verified file publication.

**Tech Stack:** Tauri 2, React 19, TypeScript, Rust, Vite, Vitest, Testing Library and Cargo. Use the existing local FFmpeg lookup for media.

**Spec:** [Approved toolkit and workflows design](../specs/2026-12-13-cipherloom-toolkit-and-workflows-design.md) · **Phase 1** → [Phase 2](2026-12-13-cipherloom-creative-production.md) → [Phase 3](2026-12-13-cipherloom-automation.md)

## Global Constraints

- Read the design alongside this plan. Preserve all existing IDs, preferences, shortcuts, favorites, tabs, themes, updates and the release version. Keep the branch local.
- Support keyboard use and 800 × 500. Load costly modules only when needed. No model checks or network requests on startup. Process locally and keep drafts, pasted data and media out of history.
- No input modification or output replacement. Stage native writes in the destination directory and call `exports::publish(file: NamedTempFile, target: &Path) -> Result<String, String>`. Expose actual paths in `SendTo` for compatible files. Never run an action on handoff.
- Start at the approved design commit `ea59a9c` or its descendant. Keep Home drops to one item. Never execute input, load external assets or render user markup in the app document.

## Review Focus

1. Formatting must preserve literal contents, significant spaces and required comments.
2. A canceled second input or stale comparison must leave the last good pair intact.
3. Hostile SVG references must be rejected before any preview or request.
4. Removed GPS fields must stay absent without changing visible orientation.
5. Repeated PDF page references need independent rotations and selectable text.

---

## File map and shared interfaces

Before Task 1, record the current commit, `npm.cmd run lint` findings and three cold launch timings with the prior Windows build. After each task, run `npm.cmd test -- catalog Workspace` as well as its focused tests. Require green tests and independent review before moving to the next task.

Each new catalog panel in C/ exports the named React component in its filename. Add the indicated ID, category, search terms, compatible extensions and dynamic import to W/catalog.ts, the icon to W/Dashboard.tsx and category or page changes to W/tabs.ts as needed. Extend T/catalog.test.ts and T/Workspace.test.tsx with exact routing and count assertions each time.

Use C/ToolPanel.tsx, W/inputs.ts `useInputLoader(load: Loader)`, W/session.ts `useToolStatus(busy, dirty)` and W/SendTo.tsx. Choose slots locally for additional inputs. Apply changes only after successful inspection. Cancel keeps current work, failure clears stale export actions and late responses cannot replace newer selections. Protect unsaved revisions on replace, quit and install. Include a canceled picker and failed replacement test in each file tool.

Use R/exports.rs for bounded UTF-8 and byte I/O. Add `read_document(path: String, limit: u64) -> Vec<u8>` with a native size ceiling and `publish_document(path: String, bytes: Vec<u8>) -> String` with collision-safe publication in Task 5. Test short reads, oversized files and simultaneous exports.

Paths below use `C/` for `src/components/`, `W/` for `src/workspace/`, `R/` for `src-tauri/src/` and `T/` for `src/__tests__/`. Register new native commands in `R/lib.rs`. Native signatures show the success payload of `Result<_, String>`. Use `src/invoke.ts` with camelCase payloads. Include dependency manifests, lockfiles and license notices in the consuming task. All tests use temporary fixtures.

### Task 1 · Code Formatter

**Files:** C/CodeFormatter.tsx, C/format.worker.ts, R/exports.rs. Test in `T/CodeFormatter.test.tsx` and the native module’s `exports` tests.

**Interfaces:** `code` · Developer · HTML, CSS, JS and SQL. `formatCode(text: string, lang: "html"|"css"|"js"|"sql", indent: "2"|"4"|"tab", minify: boolean): Promise<string>` and `read_utf8(path: String) -> String`.

- [x] Add `CodeFormatter · Code Formatter` checks and a native UTF-8 test for BOM handling, invalid bytes and oversize drafts. `expect(minified).toContain("a  b")` for a quoted SQL string and HTML preformatted text. Check JS automatic semicolon insertion, CSS calc spaces, license comments, invalid syntax and failed copy.

- [x] Run `npm.cmd test -- CodeFormatter` and `cargo test --manifest-path src-tauri/Cargo.toml exports`. Confirm the missing behavior fails.

- [x] Use bundled syntax-aware formatters and conservative minifiers in the worker. Show the SQL dialect, reject unsupported syntax and preserve literal semantics. Keep the existing JSON path unchanged.

- [x] Add paste, file open, language, indentation, format, minify, original comparison, copy and new-file save using `save_text`. Keep invalid drafts editable.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Add local code formatting and minification"`.

### Task 2 · Diff Checker

**Files:** C/DiffChecker.tsx, C/diff.worker.ts. Test in `T/DiffChecker.test.tsx`.

**Interfaces:** `diff` · Developer · text, code, JSON, Markdown and CSV. `compareText(left: string, right: string, ignoreSpace: boolean): DiffRow[]` with nullable line numbers, change kind and inline spans.

- [x] Add `DiffChecker · Diff Checker` checks. `expect(compareText("a b","a  b",true).every(r=>r.kind==="same")).toBe(true)`. Check repeated lines, blank insertions, Unicode, final newline, stale replies and canceling the second file.

- [x] Run `npm.cmd test -- DiffChecker`. Confirm the missing behavior fails.

- [x] Use a bounded line diff followed by inline comparison only for paired changes. Keep original strings intact.

- [x] Use `read_utf8` for either slot. Provide editable inputs, swap, counts, previous and next change, synchronized aligned rows and a stacked narrow layout.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Compare two local text drafts"`.

### Task 3 · SVG Optimizer

**Files:** C/SvgOptimizer.tsx, C/svgOptimize.worker.ts. Test in `T/SvgOptimizer.test.tsx`.

**Interfaces:** `svgopt` · Design · SVG. `optimizeSvg(xml: string, options: {precision:number, removeMetadata:boolean}): Promise<{svg:string, beforeBytes:number, afterBytes:number}>`.

- [x] Add `SvgOptimizer · SVG Optimizer` checks. `expect(result.svg).toContain("url(#paint)")`. Assert viewBox and referenced IDs survive and nested scripts, handlers, external CSS URLs, entities, foreign objects and unsafe links fail before any fetch.

- [x] Run `npm.cmd test -- SvgOptimizer`. Confirm the missing behavior fails.

- [x] Use a strict XML and reference allowlist before and after a browser-compatible optimizer. Reject unverified constructs. Avoid ID cleanup. Render only validated isolated image previews.

- [x] Offer precision, metadata removal, byte savings, markup copy and SVG save. Compare representative renders before and after processing.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Optimize local SVGs with isolated previews"`.

### Task 4 · Screen Color Picker

**Files:** C/ScreenPicker.tsx, C/Contrast.tsx, W/colorTransfer.ts, R/capture.rs. Test in `T/ScreenPicker.test.tsx` and the native module’s `capture` tests.

**Interfaces:** `picker` · Design · existing raster list. `capture_display() -> {monitors:[{x,y,width,height,scale,png}]}` in physical pixels. `sample_pixel(path: String, x: u32, y: u32) -> [u8;3]` reads the full-resolution pixel behind a bounded screenshot preview. `offerColor(hex: string): Promise<boolean>` stages a foreground change through workspace guards.

- [x] Add `ScreenPicker · Screen Color Picker` checks. `expect(sample(redPixel,0,0)).toBe("#FF0000")`. Check that a single colored pixel in a downscaled preview returns the full-resolution sample. Test negative monitor origins, mixed DPI, Escape restoring the window, denied capture, stale transfers and declined replacement.

- [x] Run `npm.cmd test -- ScreenPicker` and `cargo test --manifest-path src-tauri/Cargo.toml capture`. Confirm the missing behavior fails.

- [x] Capture only on explicit action, hiding CipherLoom during acquisition and restoring it on all exits. Provide a keyboard-controlled magnifier and local screenshot fallback. Discard buffers on cancel.

- [x] Copy HEX, RGB or HSL and stage the chosen foreground in Contrast Checker after confirmation of any lost edits.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Pick desktop colors and hand off to contrast"`.

### Task 5 · Metadata Inspector

**Files:** C/Metadata.tsx, R/metadata.rs, R/exports.rs. Test in `T/Metadata.test.tsx` and the native module’s `metadata` tests.

**Interfaces:** `metadata` · Files & PDFs · raster images, audio and video. `inspect_metadata(path: String) -> MetadataReport` and `clean_photo(path: String, target: String, allow_reencode: bool) -> CleanReport` including actual path and retained and removed fields.

- [x] Add `Metadata · Metadata Inspector` checks. `assert_eq!(after.orientation, before.orientation)` on an orientation-preserving JPEG. Verify nested GPS, XMP, comments, IPTC, thumbnails, PNG text and WebP EXIF removal. Fail closed on malformed or unrecognized fields and concurrent collisions.

- [x] Run `npm.cmd test -- Metadata` and `cargo test --manifest-path src-tauri/Cargo.toml metadata`. Confirm the missing behavior fails.

- [x] Inspect media read-only with local FFmpeg and inspect image containers independently. Group image fields, container and stream data. Add shared binary I/O and tests in R/exports.rs. Include `cargo test --manifest-path src-tauri/Cargo.toml exports` in the red and green runs.

- [x] Strip JPEG, PNG and WebP metadata losslessly by default. Reinspect staged bytes against the design allowlist before publication. Require consent for re-encoding, verify displayed orientation, and show retained data and visible-content limits.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Verify cleaned image copies before publication"`.

### Task 6 · Image Comparison

**Files:** C/ImageCompare.tsx, C/compareGeometry.ts. Test in `T/ImageCompare.test.tsx`.

**Interfaces:** `compare` · Images · existing raster list. `layoutPair(a: Size,b: Size,viewport: Size,fit: boolean): [Rect,Rect]` with pixel sizes and offsets.

- [x] Add `ImageCompare · Image Comparison` checks. `expect(originalScale[0].width).toBe(640)` for a 640 px source paired with a 320 px export. Check shared zoom, both slider endpoints, unequal aspect ratios, stale decode and canceled slot replacement.

- [x] Run `npm.cmd test -- ImageCompare`. Confirm the missing behavior fails.

- [x] Load two bounded images via `read_document`. Route a saved conversion to either slot and allow browsing for its source. Display byte delta and dimensions.

- [x] Implement original-scale alignment, independent fit, linked pan and zoom, keyboard reveal and side-by-side mode. Release replaced object URLs.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Compare original and exported images"`.

### Task 7 · PDF Toolkit

**Files:** C/PdfToolkit.tsx, C/pdfEdit.worker.ts. Test in `T/PdfToolkit.test.tsx`.

**Interfaces:** `pdfkit` · Files & PDFs · PDF. `writePdf(inputs: Uint8Array[], groups: {source:number,page:number,turns:number}[][], downsample: boolean): Promise<Uint8Array[]>`. Pages are zero-based internally.

- [x] Add `PdfToolkit · PDF Toolkit` checks. `expect(extractedText).toEqual(["B","A","B"])` for reordered pages. Assert distinct rotations for repeated pages, split ranges, preserved vector content, protected and signed file warnings, and canceled export.

- [x] Run `npm.cmd test -- PdfToolkit`. Confirm the missing behavior fails.

- [x] Preview with the existing PDF.js runtime. Copy page objects into new documents with a local PDF writer, preserving text and vectors. Detect protected or signed inputs before edits and block unsupported cases.

- [x] Add file and page ordering, selection, rotation, merge, split ranges and compression. Offer explicit image downsampling with quality preview. Reopen results, publish via `publish_document` and show actual savings.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Add lossless PDF page tools and optional image compression"`.

## Phase 1 Windows milestone

- [x] Run `npm.cmd test`, `cargo test --manifest-path src-tauri/Cargo.toml` and `git diff --check`. Require zero failures. Compare `npm.cmd run lint` with the pre-phase baseline and resolve new findings.

- [x] Run `npm.cmd run tauri build -- --no-bundle`. Expect type checking, bundling and native compilation to pass. Preserve a verified copy as `src-tauri/target/release/CipherLoom-Toolkit-1.exe` alongside resources. Keep earlier builds.

- [x] Open the packaged app with a fresh profile. Check 25 tools, Home routing, search, favorites, tabs, close and update guards, light and dark themes, every theme at 800 × 500 and 1200 × 700. Compare three cold starts against the existing build on this machine. Confirm immediate themed background, no white flash, no eager tool chunks and no new startup requests.

- [x] Check real multi-monitor sampling or document the available display setup. Open exported PDFs in an independent reader and inspect cleaned photo metadata with a second decoder. Verify no request is emitted by SVG fixtures.

- [x] Update `README.md` with actual controls, formats, limitations and tested platforms. Record phase results here, commit the guide and checklist by path and review the phase diff before continuing.

Windows check at 4ace1b8 passed 369 frontend tests and 58 Rust tests. All 25 tools opened in ten themes at both sizes. Desktop checks covered both 4K displays, metadata and PDF exports with independent decoding, keyboard controls, and guarded replacement. Three paired starts reached Home in 601–635 ms. Existing TypeScript lint errors remained at 29.

After the integration review, 80eaa34 passed 385 frontend and 58 Rust tests. The rebuilt Windows executable passed the PDF round trip, all-tool layout and cold starts at 703, 600 and 788 ms.
