# CipherLoom

![CipherLoom](branding/CipherLoomBanner.png)

A desktop toolkit for web developers, designers and content creators. Use 34 tools locally to prepare website assets, format code, create QR codes, and turn video into GIFs, thumbnails or audio. Connect tools in [workflows](#automation), save presets and brand kits, or watch a folder for new files. Built with Tauri, React and Rust.

![License](https://img.shields.io/badge/license-MIT-blue)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

## Download

Grab the latest release from [Releases](https://github.com/mrzeappleGit/convertToWebP/releases):

| Platform | Format |
|---|---|
| **Windows** | `CipherLoom-windows.zip` (portable, includes FFmpeg) |
| **macOS** | `.dmg` |
| **Linux** | `.AppImage`, `.deb`, or `.rpm` |

On Windows, extract the entire ZIP and open `CipherLoom.exe`. Keep the `resources` folder beside it. The standalone executable and its signature are also published for the updater. CipherLoom checks for `ffmpeg.exe` beside the executable and on your `PATH` if the bundled copy is missing. macOS builds bundle FFmpeg. Linux packages declare `ffmpeg` as a system dependency.

## Getting around

CipherLoom starts on **Home** with up to four favorites and your three most recent inputs. Browse **All tools** or a category in the sidebar. In a narrow window, use **Open navigation** beside Home. Select the star on a tool to add it to **Favorites** or remove it.

Open **Find a tool** with **Ctrl+K** on Windows and Linux or **Cmd+K** on macOS. Try `resize webp`, `shrink mp4` or the name of a [saved preset or workflow](#quick-actions). Use **↑** and **↓** to highlight a result, **Enter** to open it, and **Esc** to dismiss search.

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

File Renamer changes the names of your original files. It skips unsafe names and occupied destinations and reports them as errors. To keep the originals under their existing names, use **Rename copy** in Workflow Builder with an **Export** step.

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

### Word Comment Remover

Open a `.docx` file up to 64 MiB to see how many comments it has, then choose **Save copy without comments**. The copy drops comments, replies, commenter profiles and pictures used only in comments. Tracked changes stay, with their authors' names. The original file is never changed. Password-protected and digitally signed documents and older `.doc` files are unsupported.

### Zip Editor

Open a `.zip`, click through its folders or search every folder for a name, then choose **Replace**, **Remove**, **Add files** or **Add folder**. Replacing a file keeps its name in the zip, apart from the file type. Adding a file or folder that's already there replaces the files with the same names. Every change can be undone until you save.

**Update zip** keeps the filename and moves the version from before beside it, marked "(previous)". **Save as new zip** leaves the opened zip alone. Files you don't touch are copied exactly, so photos never lose quality. Leftover system files such as `__MACOSX`, `.DS_Store` and `Thumbs.db` are left out, because they can hold a thumbnail of a photo you removed. Password-protected zips can't be edited.

### Image Comparison

Open image A and B, each up to 64 MiB. Set **Incoming files** to B to keep the source on the left when sending a new conversion. Drag the divider or focus it and use the arrow keys. Home and End reveal the extremes. Pick **Side by side** for separate views. The original scale keeps pixel dimensions, while Fit scales each image to its viewport. Zoom and pan move both views together.

### PDF Toolkit

Choose **Open PDF** to start a list, then **Add PDF** to merge another document. Select pages and move, duplicate or rotate them before export. Click a page number for a preview. Leave **Split ranges** empty to create one document. Enter `1-2, 3-4` to put the first two selected pages in one file and the next two in another.

The default export keeps text and vectors. **Downsample large RGB images** can reduce image detail. Check the quality preview before exporting. Each input and output is limited to 64 MiB, with 128 MiB total per set.

An export can contain up to 100 files and 2,000 selected page references. Password-protected PDFs, signature fields, interactive forms and optional layers are unsupported. Links to omitted pages may be removed or stop export. If selected and omitted pages share graphics, a partial export or single-page compression preview may be blocked to keep excluded content out of the result. Try exporting all pages together. Check bookmarks before distributing a copy.

### Optional models

Choose **Menu → Optional models**. Background Remover uses U²-Net Portable (4.6 MB), and Automatic Captions uses multilingual Whisper Tiny (77.7 MB). Open a model’s details to see its source, license, download size and SHA-256 checksum. Choose **Download** or **Import file**. An imported file must match the pinned version exactly. A failed installation keeps the previous verified model. You can cancel, retry or remove an installed model from this menu.

Both models run on the CPU after installation. Downloads need a network connection. Inference works offline. Model files live separately from the executable, inside the app’s settings directory under `models`.

### Background Remover

Install U²-Net Portable, then choose **Open photo** and **Run**. Check edges on a checkerboard, light or dark background. Drag with **Erase** or **Restore**, or focus the preview and use the arrow keys and Space. Shift moves ten pixels. Undo reverses a stroke. Export to PNG or WebP to retain transparency.

Images are limited to 64 MiB, 8,192 pixels per side and 16,777,216 pixels in total. The tool uses the first frame of animations. Cancel waits for an in-progress inference or encoding operation to return before discarding the unfinished result.

### Screenshot Editor

Open an image, paste one with Ctrl+V, or choose **Capture region** on Windows. Drag to draw arrows or rectangles, or enter a label and click to place it. For keyboard placement, focus the preview, move with the arrow keys and press Enter at each endpoint. Use Undo or Redo to revise the edit.

**Blur** softens an area but may leave details readable. Use **Redact** for a solid cover. **Copy PNG** and **Save PNG** flatten all marks and permanently replace the covered pixels in the copy. The original remains unchanged. Animated inputs use their first frame.

### Social Media Resizer

Open a photo and select several output sizes. Adjust the label, dimensions and horizontal and vertical focus for each crop, or select **Fit with padding** and choose the padding color. Review each frame before exporting. Each output gets its own name so you can keep earlier exports.

### Video Trimmer

Open a video, scrub to preview a frame and mark the start and end in seconds. Split a range, add more clips, or use **Move earlier** and **Move later** to change the order. Select **Export MP4** to render up to 16 ranges.

Output uses 30 fps, H.264 video and AAC audio. The first clip sets the display size, limited to 4,096 px. Other clips fit inside that frame with padding. Clips without audio contribute silence so later audio stays aligned.
A cut that contains no video frame stops the export. Widen the selected range or move it slightly to include a frame.

### Audio Converter

Use **Open audio** to start a batch, then **Add files** to include additional tracks. Review the source details and proposed filenames. Choose MP3, WAV, FLAC, AAC or Ogg Vorbis, set the sample rate and channel count, then select a destination folder. Lossy encoders also offer bitrate choices. Availability depends on the local FFmpeg build. Completed outputs remain available if you cancel a later item.

Raw AAC files can report estimated durations. For exact time comparisons, measure the decoded audio.

### Watermark Studio

Open an image and add more images for a batch. Choose text and an installed font or pick a local logo. Preview placement, width, opacity and margins, then select **Export PNGs**. Use the actual saved paths in **Send to**. Restart after installing new fonts. The text renderer supports single-line outline glyphs and kerning. Complex script shaping and color emoji are unsupported.


### Automatic Captions

Choose **Open media** and select an audio file or a video with an audio track. Choose a language or use automatic detection, then **Transcribe** with Whisper Tiny installed. Review the text, start and end times in milliseconds. Use **Preview cue** or load a 30-second preview from any point. **Add cue** also works without transcription. Empty, overlapping or out-of-range cues block export.

Save a UTF-8 SRT or VTT file, or choose a position, font, size and color to render captions into a new MP4. MP4 rendering requires video input and local FFmpeg support for the ass filter, libx264 and AAC. Media must have a measurable duration of up to 24 hours. Files with unreliable duration estimates can take longer to open. Review automatic transcripts before publishing.

The desktop checks for these tools ran on Windows. Other platforms need separate testing.

## Automation

To try a workflow, choose **Workflow Builder → Website Image Optimizer → Use template**. Choose an output folder, select a photo and choose **Preview run**. Check the filename and choose **Run**. The finished WebP appears in **Queue**.

### Custom Presets

Open a configurable tool, adjust its controls and choose **Custom Presets**. Enter a name and choose **Save new**. **Apply** copies the settings into your draft. It never starts a job. **Update** saves your current controls over the named preset. Enter a new name before choosing **Rename**, or choose **Duplicate** to start a separate copy.

When you change QR error correction with a preset, choose **Refresh preview** to regenerate the code before saving. Some tools show preset controls only after you open a file.

Presets exclude documents, source and destination paths, file selections and crop coordinates. Image Crop remembers the aspect ratio. File Renamer remembers the naming rules. Screen Color Picker, Video Trimmer and Contrast Checker have no reusable settings separate from the input or selection.

### Brand Kits

In **Automation → Brand Kits**, enter a name, add up to eight colors and four installed fonts, and choose an optional local logo. Choose **Save kit**. In Watermark Studio, Screenshot Editor or Automatic Captions, open a file, choose **Brand kit**, select the kit and choose **Apply kit**. In Screenshot Editor, this affects new annotations.

The kit stores references to your assets. Keep the original logo and fonts available. If a file changes, choose it again in the editor and save the kit. Existing runs keep their approved settings.

### Processing queue

Open **Automation → Queue** to check manual exports, workflow runs and watched files. Up to 500 files can wait at once. Split larger batches into smaller groups. **Pause queue** lets the current operation finish and holds new work. **Cancel run** discards unfinished output and keeps completed files.

**Retry failed** uses the original settings and leaves successful outputs alone. If an input changed or disappeared, start a fresh run. For background removal, saving an edited cutout or generating a transcript, use the original tool to start again. The queue is local to this session. Quitting or installing an update requires finishing or canceling pending work.

Source checks compare file identity, length and modification time. An in-place change that preserves both length and timestamp can go undetected. Some CPU operations finish their current calculation before cancellation completes.

### Workflow Builder

1. Choose **Workflow Builder → New**, enter a name, select an **Action** and choose **Add step**. Use **Move up**, **Move down**, **Remove** and **Undo** to refine the sequence. **Custom Presets** copies compatible settings into the step.
2. Choose a destination name and an existing folder for each export. **Save** stores the workflow and its destinations. **Duplicate** gives you a separate copy. The list of input files belongs to the current run.
3. Choose one or more files, or the top level of a folder. **Preview run** checks prerequisites and shows proposed filenames. Review each destination and choose **Run**. **Cancel** closes the preview without submitting the job.
4. Follow progress and open saved results in **Queue**. Existing filenames get a numeric suffix. If another program adds a file after preview, use the actual saved path shown in the queue.

**Fit within** shrinks without enlarging. **Resize** stretches to the specified dimensions. **Crop** fills the frame from the center. These operations produce PNG intermediates. Add **Convert image** last to set the final image format. **Rename copy** leaves original filenames alone. An **Export** ends a path with a file and **Skip** ends it without one.

### Advanced workflows

Choose **Advanced** to edit the same workflow on a canvas. Drag a node title to move it, or select a node and use **Shift+arrow** on the canvas. Drag the background or focus the canvas and use the arrow keys to pan. Choose an output and then an input to connect them. For keyboard editing, use **Node list → Select node**, choose an output port for conditions, then **Connect to → Connect**.

An output can feed several branches. Each file follows its own paths. **Condition** tests the current result, including changes made by earlier steps. For example, a width check after **Fit within** sees the resized width. You can also test height, file size in bytes, duration in seconds or a comma-separated list of file extensions. Connect both outcomes to an export, another action or an explicit **Skip**. A missing measurement is reported as an error.

**Steps** shows a read-only outline for workflows with branches or conditions. Choose **Copy path as new workflow** and review the excluded conditions and outputs before creating a linear copy. The original keeps all its branches.

Video actions include trimming one range in seconds, converting video, extracting a still frame or audio, and generating a subtitle file. Audio conversion also works on an extracted track. Choose a time within the current clip for a frame. Captions require the optional local speech model. Review the transcript before publishing.

A workflow with a file type condition and a **Skip** branch can select every top-level file in a mixed folder. Route unsupported extensions to **Skip** so they don’t block preview.

### Start from a template

Choose a **Workflow template** and select **Use template**. Choose a destination folder for each output. For a branched workflow, expand **Run settings** if needed and fill in the missing values. Use **Advanced** to edit individual branches. Save your copy to reuse it. You can always start again from the built-in template.

| Template | What the copy does |
| --- | --- |
| Website Image Optimizer | Fits the photo within 1920 × 1920, strips supported metadata, makes a web-friendly filename and targets a 200 KB WebP. |
| YouTube Publishing Kit | Produces an H.264/AAC MP4, a PNG thumbnail at the time you enter and an SRT subtitle file. Install the optional speech model first. |
| Social Media Export Pack | Center-crops three copies at 1080 × 1080, 1080 × 1350 and 1080 × 1920. |
| Podcast Audio Preparation | Creates a WAV master and a 128 kbps MP3. |
| Client Branding Pack | Adds your kit’s logo to separate web and social images after sizing them. It creates a WebP and a square PNG. |
| Privacy and Metadata Cleanup | Cleans JPEG, PNG and WebP photos and reports skipped files. Check retained fields in Queue. Metadata removal leaves visible image content intact. |

### Watch Folders

1. Save a workflow with a destination for each export. Keep the source and output folders separate from one another and from other watches. Choose real local folders without links or redirection.
2. Open **Watch Folders**. Choose a **Source folder** and a **Saved workflow**. Enter comma-separated **File types** such as `jpg,jpeg,png`.
3. Choose **Dry run** and check the settings and paths. Choose **Enable watch** to start watching while CipherLoom is open.

Home shows the active and paused counts. Only new filenames at the top level are eligible. CipherLoom scans about once per second and waits for two matching checks of each readable file. A file removed between scans can go unseen. A temporary file renamed to a new final name counts once. Replacing a previously seen name leaves it skipped. Choose **Run manually** to process the replacement.

When a group arrives with too little room in the queue, the watch pauses. Resume it and choose **Run manually** for any unsubmitted files listed in that session.

**Pause** stops new arrivals. **Resume** starts from the files already there. Opening the app, enabling a watch or resuming it never starts a backlog. Check **Queue** separately for previously submitted work. Use **Disable** to remove the watch.

A watch uses the workflow and brand settings you approved. Changing a preset, a workflow or a kit in the library leaves that copy alone. To update the watch, choose **Edit**, review a new **Dry run** and choose **Apply changes**. If the queue fills, a job fails, a folder becomes unavailable or a referenced asset changes, check the pause reason before resuming.

### Quick Actions

Press **Ctrl+K** on Windows or Linux, or **Cmd+K** on macOS. Type part of a name to search **Tools**, **Presets** and **Workflows** together. Use the arrow keys and **Enter** to choose a result.

- A preset opens its tool. Load any required input and choose **Apply** beside the preset name. Review the controls before exporting.
- A workflow opens in Workflow Builder. Choose inputs, check the destinations and choose **Preview run** before **Run**.

On Windows, open search and choose **Global shortcut**. Enter **Ctrl+Alt** or **Ctrl+Shift** plus a letter from A to X, such as `Ctrl+Alt+K`, and choose **Enable**. Y and Z are reserved for undo and redo. The shortcut brings CipherLoom forward and opens search while the app is running. Choose **Update** to change it or **Disable** to release it. If a new binding conflicts with another app, the current shortcut stays active. In-app search works independently.

Desktop verification for automation ran on Windows. macOS and Linux still need separate checks.

## Themes

Open **Menu → Theme** to preview 12 dark and 8 light themes. Select a palette to apply it immediately, or press Escape to keep your current theme.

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
| **Rosewood** | Pink + apricot on dark burgundy |
| **Lagoon** | Aquamarine + gold on deep ocean blue |
| **Eclipse** | White + yellow on pure black |
| **Bone** | Green + teal on warm light beige |
| **Arctic** | Blue + teal on ice blue |
| **Blossom** | Raspberry + plum on blush pink |
| **Lavender** | Amethyst + indigo on pale lilac |
| **Terracotta** | Burnt sienna + teal on peach |
| **Spearmint** | Emerald + blue on pale mint |
| **Buttercup** | Amber + olive on buttercream |
| **Porcelain** | Ink + steel blue on white |

### Create a custom theme

Choose **Menu → Theme → Create theme** to start from the active palette. Give it a unique name and use the color pickers or type hex values for the background, text, accent, secondary color and highlight. The preview updates as you work. CipherLoom derives the other surfaces automatically, checks text contrast against the background and warns about hard-to-read accents.

Choose **Save and apply** to add the palette to **My themes**. Use **Edit** to rename, recolor or delete it. Canceling leaves the original alone. Deleting the active theme switches back to Synthetic Atelier.

## Settings

On Windows, the selected theme and custom palettes are saved to `%APPDATA%/mts-studios/CipherLoom/settings.json` and cached locally for startup. Settings from Web Weaver Kit installs are migrated automatically.

Some tools also remember paths and options such as quality, codecs and renaming preferences in local storage. The new tools keep drafts and previews in memory only.

## What’s new and updates

The offline **What’s new** popup appears once per installed version in each local profile. Reopen it from the menu to browse and launch the new tools, explore themes or try Workflow Builder.

**Menu → About & updates** checks GitHub for a newer release. Startup checks are on by default. Turn off **Check for updates on startup** to check manually. A dot on the menu button indicates an available update. Open **Update Available** for the full notes, download size when available and installation options.

**Install Update** checks for pending work before downloading. You can cancel a download or retry after an error. CipherLoom verifies the download against the release’s matching `.sig` file using the built-in public key before installing. A failed verification leaves the current version untouched.

| Platform | What the update replaces |
|---|---|
| Windows | `CipherLoom.exe`. A versioned `.bak` copy of the previous one stays beside it. |
| macOS (Apple Silicon) | The whole `CipherLoom.app`. Keep it in **Applications**; an app opened from the disk image can't update itself. |
| Linux | The `.AppImage` file, which keeps its filename. |

If the new version can't be opened, CipherLoom puts the previous one back. On macOS and Linux, the previous one also stays beside it as a `.bak` copy until the new version's window has loaded. If the new version never gets that far, remove it and rename the `.bak` copy to the original name. `.deb` and `.rpm` installs need an administrator, so choose **Release page** to update those by hand, as for any release without a signed build for your platform. Versions up to 3.1.0 only update themselves on Windows: on a Mac or Linux, install the next release once by hand.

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
- [Rust](https://rustup.rs/) 1.94 or newer
- CMake, a C++ toolchain and LLVM with libclang for the native speech runtime. On Windows, use the Visual Studio C++ build tools and Windows SDK. If bindgen cannot locate LLVM, set `LIBCLANG_PATH` to the folder containing `libclang.dll` in the build shell. Run the build in a developer shell with the C++ and Windows SDK headers available.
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

Update the offline highlights and tool list in `src/workspace/WhatsNew.tsx` for the new release. The popup uses the package version to decide when to appear.

Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` and refresh both lockfiles. Add release notes in `docs/releases/v<version>.md` or let GitHub generate them. Merge to `master` after checks pass. When every build passes and no `v<version>` release exists yet, CI publishes the Windows, Linux and macOS ZIPs alongside the files the updater downloads: `CipherLoom.exe`, `CipherLoom-macos-arm64.app.tar.gz` and `CipherLoom-linux-x64.AppImage`, each with its `.sig`. It refuses to publish if the three versions disagree or a signature is missing.

## Project Structure

```
├── src/                     # React frontend
│   ├── components/          # Tool components
│   ├── workspace/           # Dashboard, catalog, search, tabs and file routing
│   ├── __tests__/           # Test files
│   ├── styles/              # CSS design system + themes
│   ├── automation/          # Presets, kits, workflows, watches, queue and quick actions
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
