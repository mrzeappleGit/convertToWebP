# CipherLoom • Ten new tools

December 13, 2026 · Design for review

## Product decision

The user chose option A, expanding from eight to eighteen tools across web development, design and content creation. Keep the tools offline, searchable with Ctrl+K or Cmd+K, theme-aware and loaded on demand. Someone preparing a website should be able to turn a logo into icons and CSS colors. Someone publishing a video should be able to produce a thumbnail, a GIF and an audio file without opening an editor.

### Approaches

- **A. Expand across all three audiences (selected).** Ten tools put the new workspace to use immediately. They span several file types, so build and verify them in three groups.
- **B. Focus on images and design.** More depth for image workflows, with developer and video tools coming later.
- **C. Improve the original eight tools first.** Better batch controls, resizing and previews would benefit existing users while leaving the gaps in the catalog.

The grouping, defaults and export choices below are proposals. Each group should leave a usable build. All three belong to this update.

## 1. Build website assets

Keep Favicon Generator under Images. Put the other three tools under Design alongside Image Mapping.

**Favicon Generator.** Open one PNG, JPEG, WebP, BMP, TIFF or GIF. For animation, use the first frame and say so. Preview the icon at actual size. Fit the whole image on a transparent square by default, with a center-crop option and optional solid background. Warn when enlarging a small source. Export into a fresh folder inside the selected destination. Include a multi-resolution favicon.ico (16, 32 and 48 px), PNGs at 16 and 32 px, a 180 px Apple touch icon, 192 and 512 px PNGs, a web manifest and a copyable HTML snippet. Use matching relative paths and explain where to put the files. Offer individual saved images through Send to.

**Color Palette Extractor.** Accept the same image types. Show a preview and five dominant colors by default, adjustable from two to ten. Sample a bounded image, weight partially transparent pixels by opacity and ignore invisible pixels. Return fewer colors for simple artwork and a clear empty state for a fully transparent image. Show labeled swatches with one-click HEX and RGB copy. Copy the whole palette as CSS custom properties or save a CSS file. Use stable ordering and variable names so a repeated export matches.

**CSS Gradient Generator.** Start with two editable stops and a live preview. Support linear gradients with an angle and centered radial gradients. Add, delete and move stops using pointer controls or labeled numeric positions. Allow two to eight stops, each with a color and opacity. Show the exact CSS background declaration and a Copy CSS action. Preserve the preview on invalid edits and explain which field needs fixing.

**Contrast Checker.** Pick or paste two opaque HEX colors, swap them and see sample text, the ratio and labeled pass/fail results for regular and large text. Compare unrounded sRGB ratios with the WCAG 2.2 thresholds. For regular and large text respectively, [AA](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) requires 4.5 and 3, and [AAA](https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html) requires 7 and 4.5. Explain large text and label this as a color-pair check. Copy the colors and results together.

Example workflow

    Drop logo.png → Color Palette Extractor → Copy HEX → Paste into Contrast Checker
    Drop logo.png again → Favicon Generator → Export icons → Copy HTML

## 2. Add a Developer category

**JSON Formatter.** Paste JSON or open a UTF-8 .json file. Validate live, identify errors by line and column, and offer two-space, four-space, tab or minified output. Preserve original key order, duplicate keys, string escapes and number precision when changing whitespace. Copy the result or save a new JSON file. Never evaluate input. Keep incomplete input editable and disable output actions until valid.

**Base64 Encoder.** Switch between encode and decode. Accept UTF-8 text, standard Base64 and supported raster image data URLs. For images, open the same formats as Favicon Generator and copy either raw Base64 or a complete data URL. Decode to text or preview and save the original image bytes after checking the actual format. Reject invalid encodings, malformed UTF-8 in text mode and mismatched image types. Never render input as HTML. Limit image input to 10 MiB and explain the limit before loading larger files.

**QR Code Generator.** Enter text or a URL and see a live, locally generated QR code. Never fetch the URL. Offer foreground and background colors, error correction, export size and a margin of at least four modules. Use square pixels and a light background by default. Warn on low contrast, explain capacity errors and disable invalid exports. Save PNG or SVG. Test that an independent decoder can read the exported default code including Unicode.

## 3. Create assets from video

Keep the existing Video category. All three tools accept the current video extensions, including MP4, WebM, AVI, MKV, MOV, FLV and WMV. Use the existing FFmpeg lookup and probe logic. Check for unavailable codecs, unreadable inputs and missing streams. Display the selected file, duration, destination and progress or busy status. Preserve orientation and aspect ratio. Keep full videos out of the webview.

**Thumbnail Generator.** Scrub a timeline or type a timestamp to preview a single frame. Ignore outdated preview responses. Save the selected frame at full resolution as PNG or JPEG. Use the same frame selection for preview and export. Allow repeated captures with distinct filenames.

**Video to GIF.** Choose start and end times, width, frame rate and palette quality. Default to the first five seconds or the whole clip if shorter, up to 480 px wide, 12 fps and 256 colors. Show derived height and duration. Validate the range and dimensions before encoding. Generate a looping, silent GIF with an optimized palette. Show the finished animation and actual file size.

**Audio Extractor.** Extract the first audio track for the full duration. Default to MP3 at 192 kbps, offer other MP3 bitrates plus WAV and FLAC, and hide bitrate for lossless formats. For a video without audio, explain why extraction is unavailable before starting a job.

## Shared behavior

- Extend the existing catalog, category icons, search keywords and on-demand imports. Preserve current favorites and tool IDs. Keep the new tools and FFmpeg idle until requested. Bundle all tool resources locally. The existing delayed update check stays unchanged and must never block Home or any tool. Reuse the current controls, themes and single-instance tabs. Support the 800 × 500 minimum with scrolling and keyboard access to every action.
- File pickers, drops, recent files and Send to use the existing input and compatibility rules. Add the new file consumers above. Leave paste-only tools out of file lists. Only record paths after a successful load. Never persist pasted content, QR payloads, decoded bytes or previews. Do not read the clipboard automatically.
- Preserve current work on failed loads or canceled dialogs. Confirm before discarding edited JSON, typed Base64 content, customized gradients or QR drafts. Clear the warning after successful copy or export of that work until edited again. Reproducible media previews and color checks need no warning. Keep jobs alive in background tabs and guard closing or replacing busy work.
- Save only on request. Use a new name on collision and show the final path. Never modify a source. Stage exports safely and remove failed partial outputs. Offer Send to for completed files using the paths actually written. Clear stale actions on changes or failure. Copying a value stays a clipboard action.
- Keep CPU-heavy work off the UI thread. Use existing Rust image support for local files, FFmpeg for video and bundled libraries where needed. Keep new dependencies scoped to relevant tools and include required licenses. Component layout, library selection, command boundaries and exact filenames are builder decisions.

## Verification and scope

Verify per group with frontend and Rust tests, a production build and real saved outputs. Check transparent and non-square icons, manifest links, palette stability, gradient syntax, contrast boundaries, invalid and high-precision JSON, Unicode and binary round trips, QR readability, silent video, portrait frames and GIF timing. Check failures, canceled saves, name collisions and background jobs. Exercise a saved thumbnail sent to Image Crop and a cropped logo sent to Favicon Generator.

Verify the packaged Windows app offline with light and dark themes, keyboard search, all 18 tools, favorites, recent files and a fresh startup. Confirm the startup fix is intact. Update the user guide. Keep the existing eight workflows, version and release process unchanged. Accounts, cloud processing, automatic pipelines, a full timeline editor and unrelated improvements to the original tools are outside this update.
