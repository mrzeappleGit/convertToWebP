# CipherLoom Phase 2 · Creative Production Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add seven creative tools and optional, locally verified model support to the 25-tool build.

**Architecture:** Isolate models from startup. Use shareable image transforms and media operations with job-scoped progress and cancellation, keeping interactive choices in the lazy panels.

**Tech Stack:** Tauri 2, React 19, TypeScript, Rust, Vite, Vitest, Testing Library and Cargo. Use the existing local FFmpeg lookup for media.

**Spec:** [Approved toolkit and workflows design](../specs/2026-12-13-cipherloom-toolkit-and-workflows-design.md) · [Phase 1](2026-12-13-cipherloom-everyday-essentials.md) → **Phase 2** → [Phase 3](2026-12-13-cipherloom-automation.md)

## Global Constraints

- Read the design alongside this plan. Preserve all existing IDs, preferences, shortcuts, favorites, tabs, themes, updates and the release version. Keep the branch local.
- Support keyboard use and 800 × 500. Load costly modules only when needed. No model checks or network requests on startup. Process locally and keep drafts, pasted data and media out of history.
- No input modification or output replacement. Stage native writes in the destination directory and call `exports::publish(file: NamedTempFile, target: &Path) -> Result<String, String>`. Expose actual paths in `SendTo` for compatible files. Never run an action on handoff.
- Start from the verified phase 1 build. Model installation always requires an explicit action. Never upload inputs or fall back to hosted inference. Verify installed artifacts against an app-owned manifest. Preserve CPU processing and offline use.

## Review Focus

1. A truncated or mismatched model must never replace a working install.
2. Cutout edits must survive undo even on fine transparent edges.
3. Opaque redactions must remove hidden source pixels from exported and copied images.
4. Normalized joins must preserve timing when a clip is silent or rotated.
5. A canceled export must not publish partial media or affect a second job.

---

## File map and shared interfaces

Before Task 1, record the current commit, `npm.cmd run lint` findings and three cold launch timings with the prior Windows build. After each task, run `npm.cmd test -- catalog Workspace` as well as its focused tests. Require green tests and independent review before moving to the next task.

Each new catalog panel in C/ exports the named React component in its filename. Add the indicated ID, category, search terms, compatible extensions and dynamic import to W/catalog.ts, the icon to W/Dashboard.tsx and category or page changes to W/tabs.ts as needed. Extend T/catalog.test.ts and T/Workspace.test.tsx with exact routing and count assertions each time.

Use C/ToolPanel.tsx, W/inputs.ts `useInputLoader(load: Loader)`, W/session.ts `useToolStatus(busy, dirty)` and W/SendTo.tsx. Choose slots locally for additional inputs. Apply changes only after successful inspection. Cancel keeps current work, failure clears stale export actions and late responses cannot replace newer selections. Protect unsaved revisions on replace, quit and install. Include a canceled picker and failed replacement test in each file tool.

Reuse R/capture.rs, R/exports.rs, R/media.rs and C/ToolPanel.tsx from the earlier build. Shared native requests take a unique job ID and target per output. C/creativeJobs.ts wraps `runCreative<T>(operation: string, args: Record<string, unknown>, signal: AbortSignal, onProgress: (fraction:number)=>void): Promise<T>` using R/jobs.rs cancellation tokens and job-specific events. Release listeners and stage files on every exit. Operations must also run without mounted panels.

Paths below use `C/` for `src/components/`, `W/` for `src/workspace/`, `R/` for `src-tauri/src/` and `T/` for `src/__tests__/`. Register new native commands in `R/lib.rs`. Native signatures show the success payload of `Result<_, String>`. Use `src/invoke.ts` with camelCase payloads. Include dependency manifests, lockfiles and license notices in the consuming task. All tests use temporary fixtures.

### Task 1 · Optional model manager

**Files:** src/App.tsx, C/ModelManager.tsx, C/creativeJobs.ts, R/jobs.rs, R/models.rs, R/models.json. Test in `T/ModelManager.test.tsx` and the native module’s `models` tests.

**Interfaces:** `model_status(id: String) -> ModelStatus`, `install_model(id: String, local_path: Option<String>, job: String) -> ModelStatus`, `remove_model(id: String) -> ()` and `cancel_job(job: String) -> ()`.

- [x] Add `ModelManager · Optional model manager` checks. `assert_eq!(hash_after_failed_install, original_hash)`. Cover interrupted streams, oversize data, incorrect hashes, untrusted paths, offline import, retry, removal while in use and a cold launch with no checks.

- [x] Run `npm.cmd test -- ModelManager` and `cargo test --manifest-path src-tauri/Cargo.toml models`. Confirm the missing behavior fails.

- [x] Choose redistribution-compatible CPU segmentation and multilingual speech models. Record exact versions, licenses, source links, file lengths, hashes, runtime requirements and attribution. Bundle runtime dependencies for supported desktops and verify that copied Windows builds have everything needed alongside the executable. Leave model weights optional. Verify both on a Windows fixture before selecting them.

- [x] Implement explicit download and local import into private staging, validate size and digest before atomic promotion, protect in-use files and remove only owned artifacts. Scope progress and cancellation to a job ID.

- [x] Expose purpose, source, license and size, install, retry, cancel, verified import and delete through a lazy shared panel. Make the manager reachable from the application menu without adding a tool.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Manage verified optional local models"`.

### Task 2 · Background Remover

**Files:** C/Background.tsx, C/MaskEditor.tsx, R/background.rs. Test in `T/Background.test.tsx` and the native module’s `background` tests.

**Interfaces:** `background` · Images · raster files. `segment_image(path: String, job: String) -> Mask` and `export_cutout(path: String, mask: Mask, target: String, job: String) -> String`. Mask is grayscale alpha with source dimensions.

- [x] Add `Background · Background Remover` checks. `assert_eq!(cutout_alpha, 0)` for a fully transparent source pixel. Check feathered edges, undo, brush positions after zoom, missing model and real CPU inference with network disabled.

- [x] Run `npm.cmd test -- Background` and `cargo test --manifest-path src-tauri/Cargo.toml background`. Confirm the missing behavior fails.

- [x] Load the installed model only on Run. Bound decoded dimensions and memory, map the predicted matte to the source and combine with its existing alpha.

- [x] Add erase and restore strokes with bounded undo, checkerboard, light and dark previews. Publish transparent PNG or WebP from the same mask.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Remove backgrounds and refine alpha masks locally"`.

### Task 3 · Screenshot Editor

**Files:** C/Screenshot.tsx, C/annotations.ts, R/screenshot.rs. Test in `T/Screenshot.test.tsx` and the native module’s `screenshot` tests.

**Interfaces:** `screenshot` · Images · raster files. `flattenImage(source: ImageData, marks: Mark[]): ImageData` with typed arrows, rectangles, text, blur and opaque redactions. `copy_png(bytes: Vec<u8>) -> ()`.

- [x] Add `Screenshot · Screenshot Editor` checks. `expect(redactedPixel).toEqual([0,0,0,255])` in independently decoded clipboard and file output. Check zoom, undo and redo, edits above a redaction, hidden alpha and canceled capture.

- [x] Run `npm.cmd test -- Screenshot` and `cargo test --manifest-path src-tauri/Cargo.toml screenshot`. Confirm the missing behavior fails.

- [x] Support paste, file and region capture via `capture_display` and release the unused monitor data immediately after selection. Keep geometry in source coordinates. Label blur as cosmetic. Apply final opaque masks after compositing onto a fresh bitmap.

- [x] Copy or save only flattened PNG with no original metadata, layers or hidden content. Confirm undo changes clear obsolete export actions.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Annotate and permanently redact screenshots"`.

### Task 4 · Social Media Resizer

**Files:** C/SocialResize.tsx, R/variants.rs. Test in `T/SocialResize.test.tsx` and the native module’s `variants` tests.

**Interfaces:** `social` · Images · raster files. `render_variant(path: String, width: u32, height: u32, focus: [f32;2], fit: bool, padding: [u8;4], target: String, job: String) -> String`.

- [x] Add `SocialResize · Social Media Resizer` checks. `assert_eq!(portrait.dimensions(), (1080,1350))`. Check extreme focus, small and rotated sources, padding, duplicate labels, invalid custom dimensions and a failed variant alongside successful ones.

- [x] Run `npm.cmd test -- SocialResize` and `cargo test --manifest-path src-tauri/Cargo.toml variants`. Confirm the missing behavior fails.

- [x] Use shared native geometry for preview and output. Carry exact dimensions, focus and padding color in the render request. Start with 1080×1080, 1080×1350, 1080×1920, 1280×720 and 1200×630. Allow editable dimensions, crop focus per variant and fit with padding.

- [x] Preview a selected set and export labeled outputs together. Show individual errors and successful paths.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Create named image variants with per-size crops"`.

### Task 5 · Video Trimmer

**Files:** C/VideoTrimmer.tsx, R/trim.rs. Test in `T/VideoTrimmer.test.tsx` and the native module’s `trim` tests.

**Interfaces:** `trim` · Video · existing videos. `join_ranges(clips: Vec<Clip>, target: String, job: String) -> String` with source path and inclusive start, exclusive end in milliseconds.

- [x] Add `VideoTrimmer · Video Trimmer` checks. `assert!((output.duration-3.0).abs()<0.1)` for 1 s + 2 s. Verify frame selection, orientation, reordered clips, silent segments, uneven frame rates, rejected ranges and cancellation without affecting another child.

- [x] Run `npm.cmd test -- VideoTrimmer` and `cargo test --manifest-path src-tauri/Cargo.toml trim`. Confirm the missing behavior fails.

- [x] Preview locally, mark in and out, split, delete and reorder clips. Show output size and frame rate. Validate against each probed source before starting.

- [x] Use local FFmpeg to decode accurate ranges, normalize orientation, scale and pad, align timestamps, insert silence for missing audio and concatenate to H.264/AAC MP4. Track and terminate only the owning child on cancel.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Trim split and join synchronized local clips"`.

### Task 6 · Audio Converter

**Files:** C/AudioConverter.tsx, R/audio_convert.rs, W/catalog.ts, W/Dashboard.tsx. Test in `T/AudioConverter.test.tsx` and the native module’s `audio_convert` tests.

**Interfaces:** `audioconvert` · new Audio category · MP3, WAV, FLAC, AAC, M4A, Ogg. `convert_audio(path: String, settings: AudioOptions, target: String, job: String) -> String`.

- [x] Add `AudioConverter · Audio Converter` checks. `assert_eq!(actual.sample_rate, 44100)` for a mono 44.1 kHz export. Decode all five output families. Check absent encoders, invalid bitrate, cancellation, mixed batches and unchanged originals.

- [x] Run `npm.cmd test -- AudioConverter` and `cargo test --manifest-path src-tauri/Cargo.toml audio_convert`. Confirm the missing behavior fails.

- [x] Probe the local FFmpeg encoder list on first use. Validate sample rate, channels and codec-specific bitrate. Offer MP3, WAV, FLAC, AAC and Ogg Vorbis.

- [x] Queue selections locally until explicit Run. Report per-file progress and outcomes with collision-safe names. Keep the existing Audio Extractor ID intact.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Convert batches of audio files locally"`.

### Task 7 · Watermark Studio

**Files:** C/Watermark.tsx, R/watermark.rs. Test in `T/Watermark.test.tsx` and the native module’s `watermark` tests.

**Interfaces:** `watermark` · Images · raster files. `apply_watermark(path: String, settings: WatermarkOptions, target: String, job: String) -> String` for text or a local logo, anchor, margins, relative scale and opacity.

- [x] Add `Watermark · Watermark Studio` checks. `assert_eq!(bottom_right_margin, 24)` for a 24 px inset. Compare output and preview placement, alpha blending, missing fonts, small sources and canceled batches.

- [x] Run `npm.cmd test -- Watermark` and `cargo test --manifest-path src-tauri/Cargo.toml watermark`. Confirm the missing behavior fails.

- [x] Use a shared native compositor for preview and output, validate fonts and assets before starting, support individual and batch images and show per-file results. Keep brand inputs independent of UI state.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Apply repeatable text and logo watermarks"`.

### Task 8 · Automatic Captions

**Files:** C/Captions.tsx, C/cues.ts, R/captions.rs. Test in `T/Captions.test.tsx` and the native module’s `captions` tests.

**Interfaces:** `captions` · Video · audio and video. `transcribe(path: String, language: Option<String>, job: String) -> Vec<Cue>`, `write_captions(cues: Vec<Cue>, source: String, format: String, style: Option<CaptionStyle>, target: String, job: String) -> String`. Cue times are integer milliseconds.

- [x] Add `Captions · Automatic Captions` checks. `expect(srt).toContain("00:00:01,250")`. Assert VTT uses a period, UTF-8 survives, overlaps and empty cues block export, offline speech yields timed text and rendered MP4 preserves audio.

- [x] Run `npm.cmd test -- Captions` and `cargo test --manifest-path src-tauri/Cargo.toml captions`. Confirm the missing behavior fails.

- [x] Decode bounded audio segments locally, run the installed speech model on CPU with automatic or selected language and merge timestamps. Validate no-audio, canceled and partial results.

- [x] Provide synchronized playback, editable cue timing and text, SRT, VTT and a styled MP4 for video inputs. Escape subtitle markup and paths. Check local rendering support and document fallback availability.

- [x] Repeat the focused commands. Expect all relevant cases to pass.

- [x] Stage only this task’s files and commit with `git commit -m "Transcribe edit and export captions offline"`.

## Phase 2 Windows milestone

- [x] Run `npm.cmd test`, `cargo test --manifest-path src-tauri/Cargo.toml` and `git diff --check`. Require zero failures. Compare `npm.cmd run lint` with the pre-phase baseline and resolve new findings.

- [x] Run `npm.cmd run tauri build -- --no-bundle`. Expect type checking, bundling and native compilation to pass. Preserve a verified copy as `src-tauri/target/release/CipherLoom-Toolkit-2.exe` alongside resources. Keep earlier builds.

- [x] Open the packaged app with a fresh profile. Check 32 tools, Home routing, search, favorites, tabs, close and update guards, light and dark themes, every theme at 800 × 500 and 1200 × 700. Compare three cold starts against the existing build on this machine. Confirm immediate themed background, no white flash, no eager tool chunks and no new startup requests.

- [x] Use both installed models on real fixtures offline. Check removal and reinstall, canceled inference, audio duration and synchronization, screenshot redaction, variant dimensions and watermark margins. Record model provenance, CPU timing and measured resource use.

- [x] Update `README.md` with actual controls, formats, limitations and tested platforms. Record phase results here, commit the guide and checklist by path and review the phase diff before continuing.

Windows verification at e5ba549 passed 429 frontend and 86 native tests plus separately enabled fixtures. The full lint command includes generated assets and existing errors. The tracked src comparison found 29 baseline errors and no new ones. Fresh profiles reached Home in 613, 554 and 566 ms versus 703, 600 and 788 ms on the 25-tool build. Native and HTML backgrounds match. Only shell assets loaded before navigation. All 32 tools opened across ten themes at both sizes. Verified two-monitor capture, guarded edits, redaction, PNG alpha, social dimensions, watermark placement, synchronized joins, five audio codecs, offline caption playback, SRT, VTT, timed MP4 and cancellation. With isolated profiles and unavailable proxies, U²-Net Portable from rembg took 1.52 s for a 640 × 480 image with 237 MiB peak native working set. Multilingual Whisper Tiny from whisper.cpp took 5.32 s for 7.77 s of speech with 373 MiB peak. These are single-machine samples. See src-tauri/src/models.json for exact sources and checksums.

Final review build 16a8bc9 passed 435 frontend and 87 standard Rust tests, with separately checked real inference fixtures and no added source lint findings. Three fresh starts measured 641, 641 and 779 ms. Canceling a long AAC duration scan restored the unsaved caption draft in 113 ms. Saving SRT retained the unsaved video style warning until MP4 export. SHA-256 for CipherLoom-Toolkit-2.exe is 021075BD3C680FB535397099FB261DADCF323AC685C2E0802561E16430298668.
