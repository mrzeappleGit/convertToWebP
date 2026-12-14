# CipherLoom Ten Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Deliver ten local utilities in three usable Windows builds, expanding the catalog from eight to eighteen.

**Architecture:** Give each utility a lazy React component and reuse the workspace for routing and work protection. Isolate heavy image, file and video processing in Rust modules, with named Tauri commands and typed frontend callers. Share export handling and lightweight UI between tools.

**Tech Stack:** React 19, TypeScript, Tauri 2, Rust image, FFmpeg, Vitest, Testing Library, Cargo.

**Spec:** [Approved design](../specs/2026-12-13-cipherloom-ten-tools-design.md)

## Global Constraints

- Keep all existing IDs, favorites, preferences, update behavior and release version. No remote resources, payload history, eager tool imports, startup probes or automatic processing on handoff.
- Preserve 800 × 500 usability, keyboard access, themes, Ctrl+K and Cmd+K. Keep work alive across tabs.
- Route explicit files via `useInputLoader(load: Loader)` including local pickers. Commit only successful loads. Report `useToolStatus(busy, dirty)`, protect edits through close and replacement, and clear dirty state only for the current successfully copied or saved revision.
- Never overwrite files. Return actual saved paths to `SendTo`, clear stale results on changes or failure, leave work intact on cancel. Keep new inputs in memory only.
- Register each new component in `src/workspace/catalog.ts` using its task ID, category, synonyms, extensions and dynamic import. Add its icon in `src/workspace/Dashboard.tsx`. Update exact routing and search expectations in `src/__tests__/catalog.test.ts`, and catalog count in `src/__tests__/Workspace.test.tsx`. Keep folder routing unchanged.
- Component paths below are relative to `src/components/`, tests to `src/__tests__/`, Rust modules to `src-tauri/src/`. Register commands in `lib.rs`. Each task includes catalog integration, tests and a scoped local commit. No push or merge.

## Review Focus

1. Concurrent saves to one path must preserve existing bytes and produce unique names.
2. Transparent pixels, duplicate colors and blank logos must give meaningful results.
3. Invalid CSS drafts and unrounded near-threshold ratios must never yield misleading results.
4. JSON precision, escaped strings and Base64 byte fidelity must survive round trips.
5. Rapid scrubbing and overlapping jobs in hidden tabs must never expose another frame or output.

---

## Phase 1 • Website assets

### Task 1: Favicon Generator and shared export behavior

- [x] Add tests in `assets.rs`, `exports.rs` and `Favicon.test.tsx`. Check `assert_eq!(ico_sizes, [16,32,48])`, five PNG dimensions, valid relative references, non-square fit/crop, first GIF frame, solid background, failed-load preservation and two simultaneous writes beside an existing file.
- [x] Run `cargo test --manifest-path src-tauri/Cargo.toml assets` and `npm.cmd test -- Favicon`. Confirm the new interfaces are absent.
- [x] Add `tempfile` as a direct dependency in `src-tauri/Cargo.toml`. In `exports.rs` implement `publish(file: NamedTempFile, target: &Path) -> Result<String, String>` via same-directory persist_noclobber with numbered retries. Expose `save_text(path, content) -> String` for UTF-8 exports. Reserve a new folder per icon set and clean up only files this job created on error.
- [x] In `assets.rs` implement `inspect_art(path) -> {width,height,preview,animated}` with a bounded PNG preview and `export_icons(path, folder, crop, background) -> {paths,html}` off the UI thread. Use image's IcoEncoder and PNGs at 16/32/180/192/512, plus site.webmanifest and HTML. Test the five standalone PNGs and the ICO's embedded frames.
- [x] Build `ToolPanel.tsx` and `src/styles/tools.css` for scrollable, themed panes, named pickers, busy/error feedback and copy/save controls. Expose `copyText(text: string): Promise<void>` and `savePath(name: string, extension: string): Promise<string | null>`. Build `Favicon.tsx` (`favicon`, Images, existing raster list) with actual-size previews, enlargement and first-frame notes, fit/crop and background controls, export, HTML copy and image handoffs.
- [x] Rerun both suites including `cargo test --manifest-path src-tauri/Cargo.toml exports`. Expect green. Commit the generator and shared helpers.

### Task 2: Color Palette Extractor

- [x] In `assets.rs` and `Palette.test.tsx` check `assert!(transparent.is_empty())`, a single-color result, opacity-weighted dominance, repeated stable order and CSS copy/save. Run `npm.cmd test -- Palette` and verify failure.
- [x] Implement `extract_palette(path, count) -> Vec<String>` with deterministic clustering on a bounded RGBA sample, alpha weights and deduplication. In `Palette.tsx` (`palette`, Design, same raster list), show the image, 2–10 colors defaulting to 5, HEX/RGB copy buttons and numbered CSS variables. Ignore stale responses.
- [x] Run `npm.cmd test -- Palette` and Rust assets tests. Expect green. Commit palette extraction.

### Task 3: CSS Gradient Generator and Contrast Checker

- [x] In `Colors.test.tsx` assert `expect(ratio("#000000","#ffffff")).toBe(21)`, AA fails for 4.4999, invalid fields retain the previous preview, opacity and angle appear in copied CSS, duplicate stop positions keep stable order, and a failed copy leaves edits protected. Run `npm.cmd test -- Colors` and confirm failure.
- [x] Implement `ratio(a: string,b: string): number` and HEX parsing in `colors.ts`. Build `Contrast.tsx` (`contrast`, Design) with swap, samples, regular/large AA 4.5/3 and AAA 7/4.5, labeled checks, copy and large-text guidance.
- [x] Build `Gradient.tsx` (`gradient`, Design) with 2–8 pointer and keyboard stops, opacity, position, linear angle or centered radial layout, validated live CSS and copy. Use no file routes for either tool.
- [x] Rerun Colors tests and phase checks below. Commit both editors and phase documentation.

## Phase 2 • Developer

### Task 4: JSON Formatter

- [x] Add `Json.test.tsx` with `expect(formatJson('{"n":9007199254740993, "n":1e2}', '')).toBe('{"n":9007199254740993,"n":1e2}')`, escaped quotes, tabs, malformed multiline input, unsaved replacement and canceled save. Run `npm.cmd test -- Json` and confirm failure.
- [x] Add Developer category and icon. Implement `read_json(path) -> String` for UTF-8 files in `exports.rs`. Build `Json.tsx` (`json`, Developer, .json) and `formatJson(input: string, indent: string): string` in `jsonFormat.ts` using validation plus whitespace-only token rewriting. Provide live error line/column, two or four spaces, tabs or minify, copy and save. Use worker processing for large drafts.
- [x] Rerun Json tests and check native reads. Commit JSON support.

### Task 5: Base64 Encoder

- [x] Test `expect(decodeText(encodeText("🎨"))).toBe("🎨")` in `Base64.test.tsx`, invalid UTF-8, mismatched MIME, exact saved bytes and 10 MiB plus one rejection before reading in `assets.rs`. Run `npm.cmd test -- Base64` and confirm failure.
- [x] Implement `encodeText(text: string): string` and `decodeText(data: string): string` in `base64Text.ts`. Add Rust `encode_raster(path)`, `decode_raster(data)` returning MIME, encoded original and bounded preview, and `save_raster(data,path) -> String`. Validate type, size and decodability. Build `Base64.tsx` (`base64`, Developer, same raster list) with raw/data URL, text and image modes, copy and exact image export. Protect edits across mode changes.
- [x] Rerun Base64 and Rust assets tests. Commit Base64 support.

### Task 6: QR Code Generator

- [x] Test Unicode through an independent QR decoder, four-module minimum, integer scaling, low contrast, blank and excessive input and SVG geometry in `Qr.test.tsx`. Run `npm.cmd test -- Qr` and confirm failure.
- [x] Use a bundled QR matrix library, e.g. qrcode-generator, with explicit UTF-8 encoding and a test-only independent decoder such as jsQR. Record dependencies in `package.json`, lockfile and applicable notices in `src/App.tsx`. Build `Qr.tsx` (`qr`, Developer, no files) with text or URL, colors, correction, pixel size, margin, SVG and PNG exports from the same matrix using the shared writers.
- [x] Rerun Qr tests, independently decode an exported PNG and run phase checks. Commit QR support and phase documentation.

## Phase 3 • Video

### Task 7: Thumbnail Generator and video plumbing

- [x] Test out-of-order frame completion in `Media.test.tsx` with `expect(preview.src).toContain(latestFrame)`, timestamp bounds, missing tools and portrait JPEG/PNG dimensions in `media.rs`. Run `npm.cmd test -- Media` and confirm failure.
- [x] Use existing FFmpeg lookup, probe and hidden-window handling in `media.rs`. Expose `media_info(path) -> {duration,width,height,hasAudio}`, `preview_frame(path,seconds) -> String` and `save_frame(path,seconds,format,target) -> String`. Keep preview bounded, share timestamp selection and publish full-resolution output atomically.
- [x] Add `MediaSource.tsx` with `useMediaSource()` returning selected path, info and picker. Build `Thumbnail.tsx` (`thumbnail`, Video, existing video list) with numeric time, scrubber, stale request protection and repeated saves.
- [x] Rerun Media and Rust media tests. Commit frame capture.

### Task 8: Video to GIF and Audio Extractor

- [x] Extend Media and Rust tests for `assert!(validate_range(3.0, 2.0, 5.0).is_err())` with `validate_range(start: f64, end: f64, duration: f64) -> Result<(), String>`, silent input, short clips, palette options, full audio duration, canceled destination and independent concurrent saves. Verify failure against missing commands.
- [x] Add `export_gif(path,start,end,width,fps,colors,target) -> String` and `extract_audio(path,format,bitrate,target) -> String` in `media.rs`. Spawn FFmpeg away from the UI using validated arguments, isolated temporary files, checked status and shared publication. Use palettegen/paletteuse and infinite GIF loop, or the first audio stream only.
- [x] Build `Gif.tsx` (`gif`) and `Audio.tsx` (`audio`), both Video with existing video list. Implement the approved five-second, 480 px maximum default width, 12 fps, 256 colors and MP3 192 kbps defaults, derived size, finished animation and byte count, MP3 bitrate options, WAV/FLAC and no-audio feedback.
- [x] Verify with real FFmpeg fixtures and both test suites. Use a 2-second portrait source with a tone and a silent copy. Check 24 frames at 12 fps, repeat playback, matching portrait aspect, missing audio feedback, and decoded MP3/WAV/FLAC durations within 0.1 seconds of the input. Commit media exports and final documentation.

## Phase checks • Repeat after tasks 3, 6 and 8

- [x] Update `README.md` for shipped tools. Run `npm.cmd test`, `cargo test --manifest-path src-tauri/Cargo.toml` and `npm.cmd run tauri build -- --no-bundle`. Require successful exits.
- [x] Copy the release executable alongside its resources as a phase-specific Windows build. Verify 12, 15 and 18 entries respectively. Check keyboard search, stars, recents, light/dark layouts, minimum window, cancel/error, file collisions and lazy startup in isolated profiles.
- [x] Verify actual exports at each phase. Exercise crop → icons and thumbnail → crop, including closing a busy or edited hidden tool. Check startup without network access. Keep the final named CipherLoom executable current without terminating a user session.
