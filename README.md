# CipherLoom

![CipherLoom](branding/CipherLoomBanner.png)

A desktop toolkit for web developers, designers and content creators. Use 25 tools locally to prepare website assets, format code, create QR codes, and turn video into GIFs, thumbnails or audio. Built with Tauri, React and Rust.

![License](https://img.shields.io/badge/license-MIT-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![Binary Size](https://img.shields.io/badge/binary-22MB-green)

## Download

Grab the latest release from [Releases](https://github.com/mrzeappleGit/convertToWebP/releases):

| Platform | Format |
|---|---|
| **Windows** | `.exe` (portable) |
| **macOS** | `.dmg` |
| **Linux** | `.AppImage`, `.deb`, or `.rpm` |

macOS builds bundle FFmpeg. On Windows, keep the `resources` folder beside the executable. CipherLoom also checks for `ffmpeg.exe` beside the executable and on your `PATH`. Linux packages declare `ffmpeg` as a system dependency.

## Getting around

CipherLoom starts on **Home** with up to four favorites and your three most recent inputs. Browse **All tools** or a category in the sidebar. In a narrow window, use **Open navigation** beside Home. Select the star on a tool to add it to **Favorites** or remove it.

Open **Find a tool** with **Ctrl+K** on Windows and Linux or **Cmd+K** on macOS. Try `resize webp` or `shrink mp4`. Use **↑** and **↓** to highlight a result, **Enter** to open it, and **Esc** to dismiss search.

Each tool opens in one tab. Selecting it again returns to your work. With a tab focused, **←** and **→** switch tools. You can visit Home while a video converts and return to its tab to check progress.

CipherLoom keeps busy tools open and asks before discarding unsaved crops, drawings or text. Save or copy your work before quitting. Unsaved edits disappear when you quit.

### Open a file or folder

Drop **one file or folder at a time** onto Home or an open tool, or select **Browse** on Home and choose **File** or **Folder**. Pick a compatible tool from the list. For batch jobs, open a folder in **Image Converter** or **File Renamer**. Image Converter looks for images at the top level of the folder.

### Send a saved result to another tool

1. Open a PNG in **Image Crop**, adjust the crop and select **Save Cropped**.
2. Select **Send to** and choose **Image Converter**. The saved crop loads as the source and the crop tab stays open.
3. Choose a destination folder, select **WebP**, check the quality and select **Run**. Sending a file never starts the next job automatically.

You can also send a page saved by **PDF to Image** to **Image Crop**, or a video saved by **Video Converter** to **Video Compressor**. After a batch conversion, choose one saved image by name before selecting **Send to**.

### Manage recent files

Select a recent entry to reload the file or folder from disk in the last tool you used for it. **Recent** keeps up to 20 distinct paths locally, along with the tool and time. History excludes file contents, thumbnails and pasted text.

Use the **×** beside an entry to remove it. On **Recent**, select **Clear recent files** to empty the list or uncheck **Remember recent files** to clear it and stop recording new entries. These controls leave your files and each tool's saved path settings intact.

## Tools

### Image Converter
Batch convert images between formats with compression and resizing.
- **Formats**: WebP, PNG, JPEG, JPEGLI, AVIF, TIFF, BMP, GIF, ICO
- **Quality mode**: Quality compression (0–100%)
- **Target size mode**: Set a max size per image (KB/MB) — quality and resolution are searched automatically until each image fits
- **Options**: Resize by percentage, rename to slug
- **Batch**: Select a folder and convert everything at once

### Video Compressor
Shrink a video to an exact file size with two-pass encoding.
- **Target size**: Pick MB or GB — bitrate is computed from the video's duration
- **Auto everything**: Audio bitrate, video bitrate, and resolution are chosen automatically to fit the target
- **Formats**: MP4 (H.264 + AAC) or WebM (VP9 + Opus)
- **Two-pass**: First pass analyzes, second pass hits the size accurately
- **Live log**: FFmpeg output streams to the UI in real time

### Video Converter
Transcode video files with FFmpeg (bundled).
- **Formats**: MP4 (H.264, H.265) and WebM (VP9)
- **Audio**: AAC or Opus codecs
- **Quality**: CRF slider (0–51)
- **Resolution**: Original, 1080p, 720p, 480p
- **Live log**: FFmpeg output streams to the UI in real time

### File Renamer
Batch rename files with live preview before committing.
- **Slug formatting**: Strips special characters, replaces spaces with hyphens
- **Case conversion**: lowercase, UPPERCASE, Title Case
- **Prefix/suffix**: Add text before or after each filename
- **Preview table**: See original → new names side by side before renaming

### PDF to Image
Convert PDF pages to raster images with quality control.
- **Rendering**: Uses pdf.js (Mozilla's PDF engine) for accurate rendering
- **Formats**: WebP, PNG, JPEG with quality slider
- **Preview**: Live page preview with page navigation
- **Options**: Include/exclude margins

### Text Formatter
Convert text between common programming formats with live preview.
- **Formats**: slug, lowercase, UPPERCASE, Title Case, camelCase, kebab-case, snake_case
- **Live conversion**: Output updates as you type
- **Copy**: One-click copy to clipboard

### Image Crop
Crop images with precision controls and aspect ratio enforcement.
- **Aspect ratios**: Free, 1:1, 4:3, 16:9, 3:2, 9:16
- **Drag handles**: Resize by dragging corners or edges
- **Rule of thirds**: Grid overlay for composition
- **Manual input**: Type exact X, Y, width, height values
- **Output**: PNG, WebP, or JPEG with quality control

### Image Mapping (SVG Generator)
Draw shapes on images and generate SVG path data.
- **Shapes**: Circle, polygon, rectangle
- **Properties**: Stroke width, color picker
- **Coordinates**: Original image coordinates for accurate SVG output
- **Export**: Save as `.svg` file or copy to clipboard
- **Zoom**: Zoom in/out with controls

### Image limits for website assets and Base64

Favicon Generator, Color Palette Extractor and Base64 Encoder accept PNG, JPEG, WebP, BMP, TIFF and GIF images up to 16,384 pixels per side and 32 million pixels in total. This protects open work when a highly compressed image would expand into a very large bitmap. For larger images, resize a copy in Image Converter first. Base64 also limits the image file itself to 10 MiB.

### Favicon Generator

Open a logo or send it from Image Crop. Choose **Fit whole image** to show the entire logo, or **Center crop** to fill the square. Check the small previews before choosing **Export icons**. For animated images the tool takes the first frame.

Each export creates a new folder. Put its five PNGs, `favicon.ico` and `site.webmanifest` beside your HTML page. Use **Copy HTML** to paste the links into the page's `<head>`. If you move the icons to another directory, adjust the paths in the links.

### Color Palette Extractor

Open an image under **Design**, select a maximum of 2–10 colors, then choose **Extract palette**. A simple logo may produce fewer colors. Transparent pixels are ignored. Copy a swatch as HEX or RGB, or use **Copy CSS** or **Save CSS** for the full set of custom properties.

### CSS Gradient Generator

Choose a linear or centered radial gradient. Add up to eight color stops. Drag the handles or edit each position, HEX color and opacity numerically. For linear gradients you can also set the angle. Choose **Copy CSS** to get the background declaration.

### Contrast Checker

Paste two HEX colors or use the pickers to preview sample text and compare the pair against WCAG AA and AAA for regular and large text. The app checks the full ratio before rounding it for display. Use **Copy results** to share the colors and checks.

### JSON Formatter

Open **Developer → JSON Formatter** and paste JSON or open a UTF-8 `.json` file. Choose two spaces, four spaces, tabs or **Minify**. The formatter changes whitespace and preserves the original key order, duplicate keys, number literals and string escapes. Fix the reported line and column before copying or saving invalid input.

### Base64 Encoder

Select **Encode** or **Decode**, then **Text** or **Image**. Choose **Convert** after entering your content. Text uses UTF-8. For images, copy raw Base64 or a data URL you can put in an HTML image source. Decoding an image lets you preview it and save the original bytes. Images are limited to 10 MiB. Switching modes keeps your drafts in the current tab.

### QR Code Generator

Enter text or a URL to generate a code locally. The app doesn't visit the URL. Choose colors, error correction and an export size up to 2,048 px. The preview shows the actual output size, adjusted to keep each square a whole number of pixels. Keep at least four squares of clear space around the code and test it with a scanner before printing.

Choose **Save PNG** for a raster image or **Save SVG** for scalable artwork.

### Thumbnail Generator

Open a video, drag the timeline or enter a time in seconds, then choose **Save frame**. The preview fits the workspace. PNG and JPEG exports use the original video resolution and respect rotation. Use **Send to → Image Crop** to reframe the saved image. Repeated captures get distinct file names.

### Video to GIF

Set the start and end times in seconds. Adjust width, frame rate and palette size, then select **Save GIF** to see the looping animation and its size in bytes. The default uses up to five seconds, up to 480 px wide, 12 fps and 256 colors. The output preserves the aspect ratio and has no sound. If the source audio lasts longer than the video, the GIF holds the last frame for the rest of the selected interval.

To keep previews manageable, GIFs are limited to 4,096 px per side, 6,000 frames and 64 million total pixels across all frames. For larger clips, shorten the selection or reduce the width or frame rate.

### Audio Extractor

Save the first audio track for the full duration of the video. MP3 defaults to 192 kbps. You can choose a different bitrate or export WAV or FLAC. If the video has no audio track, the tool explains why extraction is unavailable.

### Code Formatter

Open a UTF-8 file or paste up to 1 MiB of HTML, CSS, JavaScript or SQL. Choose the language, indentation and **Format** or **Minify**. Compare the result with the original before copying or saving a new file. The SQL parser supports a subset of SQLite. The formatter preserves spacing in mixed or styled HTML when changing it could affect rendering.

### Diff Checker

Paste two drafts or open a file on each side. Select **Compare**, then move between changes or swap sides. **Ignore whitespace** affects comparison only. Each side accepts up to 1 MiB and 5,000 lines. Large differences may require comparing smaller sections. Use **Save left copy** or **Save right copy** to keep an edited draft.

### SVG Optimizer

Open a static SVG up to 1 MiB, choose coordinate precision and select **Optimize**. Compare the two previews and byte counts. IDs and local paint references are preserved. Arc paths keep their original precision. Metadata removal is optional and stops if another element references the metadata. Scripts, stylesheets, embedded images and external resources are unsupported.

### Screen Color Picker

On Windows, capture a still of the displays, or open a screenshot on any platform. Click or drag to sample, use arrow keys for one pixel or Shift plus an arrow for ten. Copy HEX, RGB or HSL, or send the color to Contrast Checker. Escape clears the selection. For a large screenshot, the lens uses preview pixels around the exact source sample.

### Metadata Inspector

Open a photo up to 64 MiB or inspect an audio or video file. **Save cleaned copy** supports static JPEG, PNG and WebP. The app verifies the staged copy before publishing it. Review the removed and retained fields. By default the cleaned copy keeps visual orientation. Applying rotation directly to pixels requires re-encoding and may reduce quality. Removing embedded color profiles may change color-managed display. Inspect the photo itself before sharing, as metadata cleanup leaves visible content such as faces and street signs intact.

### Image Comparison

Open image A and B, each up to 64 MiB. Set **Incoming files** to B to keep the source on the left when sending a new conversion. Drag the divider or focus it and use the arrow keys. Home and End reveal the extremes. Pick **Side by side** for separate views. The original scale keeps pixel dimensions, while Fit scales each image to its viewport. Zoom and pan move both views together.

### PDF Toolkit

Choose **Open PDF** to start a list, then **Add PDF** to merge another document. Select pages and move, duplicate or rotate them before export. Click a page number for a preview. Leave **Split ranges** empty to create one document. Enter `1-2, 3-4` to put the first two selected pages in one file and the next two in another.

The default export keeps text and vectors. **Downsample large RGB images** can reduce image detail. Check the quality preview before exporting. Each input and output is limited to 64 MiB, with 128 MiB total per set.

An export can contain up to 100 files and 2,000 selected page references. Password-protected PDFs, signature fields, interactive forms and optional layers are unsupported. Links to omitted pages may be removed or stop export. If selected and omitted pages share graphics, a partial export or single-page compression preview may be blocked to keep excluded content out of the result. Try exporting all pages together. Check bookmarks before distributing a copy.

## Themes

10 built-in themes with live switching

| Theme | Style |
|---|---|
| **Synthetic Atelier** | Green + cyan on dark gray (default) |
| **Graphite** | Monochrome silver on charcoal |
| **Solar Flare** | Gold + orange on warm dark brown |
| **Ultraviolet** | Purple + blue on deep violet |
| **Forest Floor** | Green + gold on dark forest |
| **Cobalt** | Blue + cyan on deep navy |
| **Textbook** | Red + blue on dark navy |
| **Neon City** | Yellow + pink on deep violet (cyberpunk) |
| **Cipher** | Bright teal on near-black |
| **Bone** | Green + teal on warm light beige (light mode) |

Theme selection persists across sessions.

## Settings

The selected theme is saved to `%APPDATA%/mts-studios/CipherLoom/settings.json` (settings from Web Weaver Kit installs are migrated automatically).

Some tools also remember paths and options such as quality, codecs and renaming preferences in local storage. The new tools keep drafts and previews in memory only.

## Auto-Updater

The app checks GitHub releases on launch. When an update is available:
- A green dot appears on the menu button
- The About dialog shows the new version and release notes
- On Windows, click "Install Update" to download and install automatically — the app restarts with the new version
- On macOS/Linux, or for a release without a signature, "Release page ↗" opens the download page instead

Automatic installs are signature-checked: the downloaded exe must match `CipherLoom.exe.sig` from the same release, signed with the key whose public half is `UPDATE_PUBKEY` in `src-tauri/src/lib.rs`. A missing or mismatched signature means nothing is installed.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite 5 |
| Backend | Rust, Tauri 2.11 |
| Image processing | `image` crate (Rust) |
| PDF rendering | pdf.js (Mozilla) |
| Video and audio | FFmpeg |
| QR codes | qrcode-generator and fast-png |
| HTTP | reqwest (Rust) |
| Tests | Vitest, Testing Library |
| CI | GitHub Actions |
| Design | Claude Design system |

## Development

### Prerequisites
- [Node.js](https://nodejs.org/) 22+
- [Rust](https://rustup.rs/) 1.77+
- npm

### Setup
```bash
git clone https://github.com/mrzeappleGit/convertToWebP.git
cd convertToWebP
npm install
```

On Windows, Tauri needs `resources/ffmpeg.exe` to build. It isn't in git: download the build pinned in the "Bundle FFmpeg for Windows" step of `.github/workflows/tauri-ci.yml`, check its SHA-256, and copy `bin/ffmpeg.exe` from the zip into `resources/`.

### Dev mode
```bash
npm run tauri dev
```

### Run tests
```bash
npm test
```

### Build release
```bash
npm run tauri build
```

The executable lands in `src-tauri/target/release/`; platform installers (when bundling) in `src-tauri/target/release/bundle/`.

### Signing updates

One-time setup:
1. Generate a key pair (keep the private key out of the repo):
   ```bash
   npx tauri signer generate -w $HOME/.tauri/cipherloom.key
   ```
2. Paste the contents of `~/.tauri/cipherloom.key.pub` into `UPDATE_PUBKEY` in `src-tauri/src/lib.rs`.
3. Add GitHub repository secrets: `TAURI_SIGNING_PRIVATE_KEY` (contents of `~/.tauri/cipherloom.key`) and, if you set one, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

To sign a local build: `npx tauri signer sign -f $HOME/.tauri/cipherloom.key src-tauri/target/release/CipherLoom.exe`.

Losing the private key means installed copies can't auto-update to anything signed with a new key — users would need to download that release manually once.

### Releasing

Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then merge to `master`. When every build passes and no `v<version>` release exists yet, CI publishes `CipherLoom v<version>` with `CipherLoom.exe`, `CipherLoom.exe.sig`, `CipherLoom-linux.zip` and `CipherLoom-macos.zip`, plus auto-generated notes (edit them on GitHub afterwards). It refuses to publish if the three versions disagree or the Windows signature is missing.

## Project Structure

```
├── src/                     # React frontend
│   ├── components/          # Tool components
│   ├── workspace/           # Dashboard, catalog, search, tabs and file routing
│   ├── __tests__/           # Test files
│   ├── styles/              # CSS design system + themes
│   ├── App.tsx              # App shell, tabs, menu, dialogs
│   ├── themes.ts            # Theme definitions
│   ├── useSettings.ts       # Settings persistence hook
│   └── invoke.ts            # Type-safe Tauri command wrapper
├── src-tauri/               # Rust backend
│   ├── src/lib.rs           # Tauri setup, core commands and tool registration
│   ├── src/assets.rs        # Image inspection, icons, Base64 and palette extraction
│   ├── src/media.rs         # Thumbnail, GIF and audio exports
│   ├── src/exports.rs       # Collision-safe file exports
│   ├── tauri.conf.json      # Window, bundle, and plugin config
│   └── capabilities/        # Permission definitions
├── branding/                # CipherLoom logos, icons, banners
├── resources/               # Bundled binaries (ffmpeg, cjpegli)
├── public/                  # Static assets
├── .github/workflows/       # CI pipeline (test + build)
├── package.json             # Scripts and dependencies
└── vite.config.ts           # Vite + Vitest config
```

## License

MIT

## Credits

- **FFmpeg** — video transcoding (LGPLv2.1)
- **pdf.js** — PDF rendering (Apache 2.0)
- **image crate** — image processing (MIT/Apache 2.0)
- **qrcode-generator, fast-png, iobuffer and fflate** — local QR generation and encoding (MIT)
- **Tauri** — desktop framework (MIT/Apache 2.0)

© 2025 Matthew Thomas Stevens Studios LLC
