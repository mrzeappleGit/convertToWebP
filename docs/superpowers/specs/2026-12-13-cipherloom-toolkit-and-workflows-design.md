# CipherLoom toolkit and workflows

Design for review · 13 December 2026

## Intent and choices

Give developers, designers and creators more ways to prepare assets locally, then let them repeat the work without configuring each tool again. Deliver three usable builds in order. The first two bring the catalog from 18 tools to 32. The third adds six shared features. Keep the current startup experience, existing tool IDs, settings, favorites, shortcuts, themes, tabs and manual **Send to** behavior.

### Approaches

The user chose **A, a balanced rollout**. Creative tools first (B) would delay everyday developer work. Automation first (C) would have fewer operations to connect. A larger catalog (D) would delay the integrated experience.

For workflows the user chose **C, both editors**. A step list alone (A) is approachable but cannot express several destinations clearly. A canvas alone (B) makes users learn connections for a simple conversion. Two editors cost more to test. They share one workflow definition, validator and execution engine so results stay consistent.

Those are the selected directions. The detailed behaviors, initial automation coverage and defaults below are proposals for approval.

## Shared experience

- New tools appear in Home search, All tools, categories and Favorites. Keep Ctrl+K or Cmd+K. Lazy-load editors, parsers, model runtimes and the workflow canvas. No network fetch or model check on the startup path. Preserve existing update behavior.
- Follow the workspace's input inspection, busy and unsaved-work checks. A canceled or failed replacement keeps prior work intact. For two-input and multi-file tools, opening a file starts the first slot or asks which slot to fill. Allow additional files inside the tool. Keep Home's single-item drop behavior.
- Show a preview and a clear export action. Save new files, use numbered names on collision and report actual paths. Offer compatible saved outputs through **Send to**. Sending never starts a job. Keep existing recent-file preferences and keep pasted content, media and drafts out of history.
- Make repeatable operations callable without opening a tab. Separate validated settings and processing from interactive edits. Reuse native image processing, FFmpeg lookup and the existing safe export helper where applicable. Process heavy work away from the UI. Treat code, SVGs and documents as data. Never execute embedded code or fetch external references.

## Phase 1 · Everyday essentials

| Tool | First usable version |
| --- | --- |
| Code Formatter | Paste or open HTML, CSS, JavaScript or SQL. Choose language and indentation, format or minify, compare with the original, copy or save. Identify invalid or unsupported syntax. Preserve significant whitespace, string contents and required comments. Show the supported SQL dialect before formatting. |
| Diff Checker | Paste or open two text files. Show aligned line differences with inline highlights, counts, next and previous change, swap sides, ignore whitespace and a stacked narrow layout. Keep both originals editable. |
| SVG Optimizer | Show sanitized before and after previews, sizes and savings. Default to preserving the viewBox, IDs and references. Offer precision and metadata controls. Block active or externally dependent content with a clear reason. Export SVG or copy markup. |
| Screen Color Picker | Start sampling only on request. Pick from the desktop with a magnified view, cancel with Escape, copy HEX, RGB or HSL and send a color to Contrast Checker. Explain unavailable capture or denied permission and allow sampling from an opened screenshot. |
| Metadata Inspector | Inspect image EXIF, GPS and text fields plus media container and stream information. Export cleaned JPEG, PNG and WebP copies, preserving visible orientation. Show exactly which metadata was removed or retained after reinspection. Media inspection is read-only in this phase. |
| Image Comparison | Load two images, including a saved conversion and its source. Show dimensions, byte difference, synchronized zoom, a draggable reveal and side-by-side view. Align differing sizes at their original scale or fit each separately. |
| PDF Toolkit | Add multiple PDFs, select pages, reorder, rotate, merge, split by range and compress. Preview page order and estimated quality. Preserve text and vector pages by default. Only downsample images with explicit selection. Report actual savings and warn about unsupported protected or signed documents before export. |

**Privacy exports.** For cleaned copies, remove EXIF, GPS, IPTC, XMP, comments, embedded thumbnails and other descriptive metadata. Permit only necessary format information and explicitly listed color and orientation information. Verify the finished file before publishing. If anything outside the allowlist remains or verification fails, withhold that file and explain why. Prefer lossless metadata removal. If a pixel transformation requires re-encoding, warn before a manual export and skip that file in an unattended run unless the saved settings explicitly allow it. The guarantee covers metadata only. Visible faces, addresses and other image content remain.

## Phase 2 · Creative production

| Tool | First usable version |
| --- | --- |
| Background Remover | Select a photo, run local segmentation, inspect edges on light, dark and checkerboard backgrounds, use erase and restore brushes with undo and export transparent PNG or WebP. |
| Screenshot Editor | Open or paste an image or capture a screen region. Add arrows, rectangles, labels, blur and opaque redactions. Support undo and redo. Flatten for copy or PNG export, omit the source pixels under redactions and distinguish blur from permanent redaction. |
| Social Media Resizer | Select several named presets or custom dimensions, preview each crop, adjust its focal point or fit with padding. Export labeled variants together. Include square, portrait, story, landscape thumbnail and link-card presets with editable pixel dimensions. |
| Video Trimmer | Preview and mark in and out points, split, reorder and join ranges from one or more clips. Export MP4 with synchronized audio and accurate cuts. Normalize mixed resolutions, orientation and silent segments with visible output settings. |
| Audio Converter | Convert audio between MP3, WAV, FLAC, AAC and Ogg Vorbis. Support batches, sample rate, channel and applicable bitrate choices. Validate local codec support before starting. |
| Watermark Studio | Preview a text or logo watermark, choose placement, scale, opacity and margins and apply to a batch of images. Support a reusable brand kit in phase 3. |
| Automatic Captions | Transcribe local video or audio, choose language or auto-detect, edit cue text and timing, preview synchronized captions, export SRT or VTT or render a new captioned MP4. Flag overlapping or invalid cues. |

**Optional models.** Show each model's purpose, source, license and download size before installation. Offer explicit download, cancel, retry, verified local import and removal. Verify against the app's trusted model manifest before use. Support CPU processing and progress with cancellation. After installation, inference works offline. Never upload inputs, silently install models or substitute a cloud service. A missing model blocks only operations that need it.

## Phase 3 · Automation

### 1. Workflow Builder

Start with a blank workflow or copy a template. The default **Steps** editor supports adding, configuring, reordering and removing actions, then previewing destination names and running on a file, a selection or a folder. **Advanced** shows the same steps as connected nodes with pan, zoom, keyboard controls, labeled inputs and outputs, branches and conditions. Each node also has an accessible list entry for selecting, configuring or connecting it without dragging.

    Steps     Input → Resize → Remove metadata → Export WebP

    Advanced  Input → Resize → Remove metadata ┬→ Export WebP → Website
                                              ├→ Export JPEG → Social
                                              └→ Export PNG  → Archive

Switch either way whenever there is a single unconditional path. Preserve settings, undo history and canvas positions. With branches or conditions, Steps shows a read-only outline of all paths and explains why. Offer **Copy path as new workflow** for a selected route, listing conditions and other outputs that will be excluded before creating the copy. The original stays intact. Never silently flatten a workflow.

Store a versioned local graph with stable node IDs, typed connections, operation settings, layout and named output destinations. One input per run processes each file independently. Allow fan-out and true or false branches using file type, byte size, width, height or duration where available. Test conditions on the current step's result. Allow an explicit Skip endpoint. Reject incompatible connections, cycles, missing destinations, ambiguous inputs and unsupported operations before starting. No arbitrary scripts, loops or merging independent branches in this version.

**Initial actions** include resize by dimensions, fit or crop, convert images with quality or size target, remove supported metadata, apply a watermark, remove background, optimize SVG, rename output copies, trim a single clip by fixed times, convert video or audio, extract audio or a frame, generate captions and export. Use the same defaults and limits as manual tools. Distinguish interactive-only actions such as painting masks and choosing a color from operations that can run unattended. Display availability and prerequisites in the action chooser.

Ship six editable templates. Ask for missing settings before running any of them.

| Template | Example result |
| --- | --- |
| Website Image Optimizer | Fit within 1920 px, strip supported metadata, create slugged WebP files targeting 200 KB |
| YouTube Publishing Kit | Produce an MP4, a thumbnail at a chosen time and an SRT file from the same clip |
| Social Media Export Pack | Produce square, portrait and vertical image variants |
| Podcast Audio Preparation | Convert an audio recording to a WAV master copy and an MP3 distribution copy |
| Client Branding Pack | Apply a selected kit's logo and export web and social variants |
| Privacy and Metadata Cleanup | Clean supported photos and report retained fields, skipping unsupported files explicitly |

### 2. Custom Presets

Save named settings from configurable tools and workflow steps. Apply, duplicate, edit or delete presets. Exclude input content and source or destination paths. Embed a copy of settings when applied so later edits cannot change an existing workflow. Validate migrated settings and preserve incompatible definitions for recovery.

Cover all 32 tools wherever they have reusable options, including existing conversion, formatting, naming and export controls. For example, save crop aspect ratio without coordinates, and rename rules without file selections. Do not add empty preset pickers to tools with no reusable settings. Applying a preset never executes a command.

### 3. Watch Folders

Enable each watch explicitly with a source folder, supported types, a saved workflow and separate destinations. Show a dry run first. Watch only newly arriving top-level files while CipherLoom is open. Show active watches on launch, with pause and disable controls. Never process a backlog automatically.

Wait for file size and modification time to stabilize and check readability. Coalesce duplicate events. Skip temporary files, links and folders. Reject overlapping input and output trees across watches using resolved paths, including redirected directories. Recheck before writing. Pin the approved workflow settings and destinations until the user previews and applies changes. Pause and explain missing prerequisites, changed brand assets or unavailable folders.

Default to new filenames only. Establish a baseline when enabling, resuming or reopening a watch. A temporary file renamed to a new final name counts once. Overwriting or replacing an already seen name, including by atomic rename, does not trigger another export. Show these skips with an option to run the replacement manually. Retain the baseline only for the active watch session.

### 4. Processing Queue

Show workflow runs, watched files and long-running manual exports together. List per-file and per-branch progress, destination, error and retry. Start with one heavy operation at a time. Queue pause stops new steps and lets the current step finish. Cancel stops cancellable work, discards incomplete output and leaves previously published files intact. Canceling one job must never terminate another. Retry only failed paths using unchanged inputs and settings.

Run from a snapshot, isolate intermediate files per job and publish each successful output independently. A failed branch leaves unrelated branches running and marks the run partially complete. Cap queued work and pause watches visibly if full. Protect active and pending jobs on quit and update. Let the user resume paused work or explicitly cancel before quitting. No silent restarts or persistent media history. Keep job details in memory for this session.

Snapshot settings and file identity, size and modification time when queuing. Recheck sources before reading, publishing and retrying. If a source changed or disappeared, stop its remaining work, discard unpublished results and require a fresh run for that source. Do not keep session-long copies of original media. An unchanged file may retry failed paths by recomputing intermediate steps without duplicating successful exports.

Include manual Image Converter, Video Converter, Video Compressor, Video to GIF and Audio Extractor jobs, plus new batch, PDF, model inference and media exports. Split folder conversions into individually retryable files and allow pausing between files. Keep quick single saves, interactive previews and in-place File Renamer actions in their existing tabs. The workflow rename action only names output copies. Route queued exports through temporary files and collision-safe publication even where an existing converter currently writes directly to a destination.

### 5. Quick Actions

Extend the existing command search to find tools, presets and workflows. Offer an optional user-configurable system shortcut while the app is running. Handle conflicts and unsupported platforms without disrupting Ctrl+K or Cmd+K. Opening a result stages the action. Show inputs and destinations before an explicit Run.

### 6. Brand Kits

Store named sets of local logo references, color values and installed font choices. Use them in Watermark Studio, Screenshot Editor, caption rendering and branded workflows. Show previews and identify missing assets before export. Workflow runs use a snapshot. Editing a kit cannot silently change an enabled watch.

## Boundaries and verification

Keep processing local. No accounts, hosted processing, always-on service, general-purpose timeline editor, plug-in system or release changes. Leave library choices, licensed models, internal storage layout, safe resource limits and exact controls to the builder. Document platform limitations and test native capture, global shortcuts and model performance before claiming support.

- **Phase 1** verifies 25 searchable tools, real output round trips, metadata removal and orientation, PDF text retention and ordering, keyboard navigation, canceled input replacement and unchanged originals.
- **Phase 2** verifies 32 tools, offline model use, declined or interrupted installs, opaque redactions, crop and watermark placement, playable exports, synchronized cuts and captions, and cancellation cleanup.
- **Phase 3** runs all templates against real fixtures. Verify identical results for the same linear workflow in both modes, lossless branch preservation, invalid graph rejection, watch deduplication, collision handling, partial failures, retry, pause, cancel, quit protection and missing assets.
- **Every build** gets automated frontend and Rust tests, a Windows desktop check at 800 × 500 and larger sizes, light and dark layouts across the existing themes, startup checks against the current app, regression coverage for earlier tools and an updated guide. Keep each phase usable independently.
