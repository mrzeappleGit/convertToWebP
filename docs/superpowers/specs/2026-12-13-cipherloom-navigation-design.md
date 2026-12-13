# CipherLoom navigation and dashboard

Design for review · December 13, 2026

## Intent

Web developers, designers and content creators should be able to find a tool by browsing, typing a task, or opening a file. They should be able to move between tasks without losing work. This release changes how people reach and connect the existing eight tools. It should accommodate at least 50 entries without giving each a permanent tab.

The user chose a foundation-first update and the Sidebar concept with the Launcher's keyboard search. The detailed behavior below is proposed for approval.

## Approaches

- **Sidebar + keyboard search (selected).** Categories stay visible for discovery. A shortcut reaches any tool from anywhere. The sidebar takes canvas space, so it collapses in narrow windows.
- **Library as the home screen.** A wide grid makes eight tools easy to compare. A growing collection requires more scanning and filtering. Keep this view under All tools.
- **Launcher as the home screen.** Keyboard users reach familiar tasks quickly. New users have fewer hints about what they can do. Use the launcher as an overlay.

## The workspace

Launch on Home. Keep the CipherLoom mark, draggable title bar, native window actions, themes, settings, update and About menus. The main surface adapts to the selected theme.

```text
CipherLoom            Find a tool   Ctrl K               Menu   – □ ×
Home     Image Crop ×    Image Converter ×
────────────────────────────────────────────────────────────────────
Home          │ Home
All tools     │ Drop a file or folder here              Browse
Favorites     │
Recent        │ Favorites                              All tools →
              │ [Image Converter] [Video Compressor] [Image Crop]
CATEGORIES    │
Images        │ Recent files                            View all →
Video         │ Alpine ridge.png      Image Converter     2 min ago
Design        │ Studio reel.mp4       Video Compressor   18 min ago
Files & PDFs  │
Text          │
```

Home shows a drop area, up to four favorites in saved order, and the three most recent inputs. Start with Image Converter, Video Compressor, Image Crop and File Renamer starred. Users can unstar all four. Show an invitation to explore All tools when empty. Show no fictional activity in the app. All tools and category views use compact cards with an icon, name, purpose and independent star button. Favorites shows every starred tool.

At 1200 × 700 show a labeled sidebar. Allow manual collapse. Below 1000 pixels use a menu button and temporary drawer so tools retain the available width at the existing 800 × 500 minimum. Let the content area scroll as needed. Respect keyboard focus, accessible names and contrast in every theme.

### Open tools

Load a tool on first use. Show only opened tools in a horizontally scrollable tab strip, alongside a Home shortcut. Keep one instance per tool until its tab closes. Opening it again focuses the existing instance. Switching to Home or another tool preserves the current input, edits, zoom, log and active job. Remeasure canvas tools on reveal. Show a busy indicator on a background job's tab.

Block closing or replacing a busy tool and offer to switch to it. Confirm before closing a tab with unsaved edits or replacing work in progress. Cancel keeps the previous state. Closing the active tool returns to the previous open tool or Home. Reopening a closed tool uses its existing saved preferences. No restoration of unsaved sessions after quitting.

### Protecting work

Use the following defaults for the first release.

- Image Crop needs a warning after the user changes the crop region until saving that crop succeeds. Panning and zooming alone do not count.
- Image Mapping needs a warning for unexported shapes or an unfinished drawing. Export marks only the completed shapes as saved. Copying an individual path leaves other work unprotected, so it does not clear the warning. Clear both draft and completed geometry after a confirmed, successful image replacement.
- Text Formatter needs a warning for nonempty text until the current result is successfully copied or the input cleared. Editing the text or changing the mode after copying reactivates the warning. Saved preferences and reproducible previews in the other tools do not require warnings.
- Opening a tool by name always focuses it. An explicit new input request, including Send to, reloads from disk even if the path is identical. Successive PDF pages can share the same output path. Apply the same busy and edit guards before reloading. Commit a replacement only after loading succeeds.
- Handle title-bar and native window close requests consistently. During a running operation keep the window open and identify the busy tools. Otherwise show one discard confirmation naming all tools with unsaved work. Default to keeping the window open. Defer update installation and restart while busy, and apply the same unsaved-work check before installation.

## Keyboard search

Ctrl+K on Windows/Linux or Cmd+K on macOS and the title bar search button open one modal over the current workspace. Focus its input. A blank query shows favorites first, then the remaining tools. Match case-insensitive words across name, category, description, actions and file formats. Require every query word to match. Rank exact names, then name prefixes, then other matches with a stable alphabetical tie-breaker. For example, “resize webp” finds Image Converter and “shrink mp4” finds Video Compressor.

Arrow keys move selection, Enter opens the highlighted tool and Escape returns focus to the invoking control. Clicking a result works too. Keep the highlighted row in view, trap focus in the modal and announce selection and empty results to assistive technology. Never start processing from a search result. Avoid intercepting normal editing shortcuts. When another modal is open, finish or dismiss it first.

## Opening and connecting files

Use a single native drop listener and a Home browse action with File and Folder choices. Show the file name and compatible tools before loading an input. Dropping onto any tool uses the same chooser. Accept a single file or directory per handoff in this release. Explain multiple selections and suggest dropping a folder for batch jobs. Never silently ignore extra files.

| Input | Choices in addition to File Renamer |
| --- | --- |
| JPG, JPEG, PNG, GIF, BMP, TIF, TIFF, WebP | Image Converter, Image Crop, Image Mapping |
| ICO, AVIF | Image Converter |
| MP4, WebM, AVI, MKV, MOV, FLV, WMV | Video Converter, Video Compressor |
| PDF | PDF to Image |
| Folder containing supported images at its top level | Image Converter |
| Other regular file or directory | None |

Check paths locally. Ignore extension case. A missing, unreadable or unsupported input produces a helpful message without clearing existing work. Allow normal decoding errors to surface. Text Formatter remains a typing and paste tool. In File Renamer, setting a single file clears the folder selection and vice versa, including stale previews.

**Send to** appears for a successful saved result and uses its actual output path. For example, crop a PNG, save it, then send the cropped PNG into Image Converter with the user's usual settings. Show only compatible destinations other than the source tool. Never start a second operation automatically. Keep the sending tab open. For multiple image outputs let the user choose a single result by name. Clear stale result actions when starting another job, changing input or failing. Expose handoffs for Image Crop, Image Converter, PDF to Image, Video Converter and Video Compressor. Leave rename operations, SVG export and clipboard output unchanged.

## Implementation constraints

- Keep the existing Tauri, React, TypeScript and Rust stack. Define a typed tool catalog with stable IDs, display metadata, category, keywords, supported inputs and on-demand component loaders. Reuse it for navigation, search and file routing. Only show populated categories. Group Image Converter and Image Crop under Images, both video tools under Video, Image Mapping under Design, File Renamer and PDF to Image under Files & PDFs, and Text Formatter under Text.
- Replace the fixed tab list and always-mounted components in `src/App.tsx` with an open-tool collection keyed by ID. A tool reports busy and edited state, receives explicit input requests once when ready, and reports successful output paths. Route native picker and shell selections through the same tool-specific loading logic. Clean up subscriptions on close. Do not duplicate or reset running jobs on navigation.
- Reuse the existing path-returning save and video commands. Extend the Rust image conversion result with the exact successfully written paths while retaining aggregate statistics. Use a lightweight native path check for file type, availability and folder eligibility. No new encoding behavior.
- Persist favorite IDs, manual sidebar preference and up to 20 distinct recent input paths with last tool and timestamp using the existing local preference pattern. Record only explicit successful selections, including tool pickers and handoffs. Reopening moves the item to the top. Provide remove, clear and disable controls. Disabling clears the recent list and stops new entries. Existing per-tool last-path settings remain independent. Store no file contents, thumbnails or pasted text in history. Ignore invalid records and unknown IDs. No network lookup.
- Preserve existing settings keys and theme behavior. Use existing visual tokens. Specific component boundaries, icons, spacing, keyboard list implementation and test fixtures are left to the builder.

## Boundaries and verification

No new utilities, workflow engine, plug-in system, accounts, codec changes, updater changes or release version bump. Preserve existing per-tool workflows.

Verify with automated coverage for catalog routing, search order and keyboard handling, empty states, preference persistence, single-instance tabs, unsaved and busy guards, and successful, canceled and failed file transfers. Include a same-path reload with changed file contents and an app-close request with edits in a hidden tab. Exercise a synthetic catalog of 50 tools. Run the existing frontend and Rust test suites and frontend build. Manually check the desktop window at both target sizes in light and dark themes, including native drops, keyboard focus, a crop-to-convert transfer, and a video job that continues while browsing Home. Confirm the dashboard loads without initializing unopened tools.
