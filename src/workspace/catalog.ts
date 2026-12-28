import type { ComponentType } from "react";

export type ToolId = "converter" | "crop" | "favicon" | "compare" | "background" | "screenshot" | "social" | "watermark" | "video" | "vcompress" | "thumbnail" | "gif" | "audio" | "trim" | "captions" | "audioconvert" | "svg" | "svgopt" | "palette" | "picker" | "gradient" | "contrast" | "renamer" | "pdf" | "pdfkit" | "metadata" | "comments" | "zip" | "text" | "json" | "code" | "diff" | "base64" | "qr";
export type Category = "Images" | "Video" | "Audio" | "Design" | "Files & PDFs" | "Text" | "Developer";

export interface Tool {
  id: ToolId;
  name: string;
  category: Category;
  icon: string;
  purpose: string;
  keywords: string[];
  accepts: string[];
  load: () => Promise<{ default: ComponentType }>;
}

export interface Input {
  path: string;
  kind: "file" | "folder";
  hasImages: boolean;
}

export const images = ["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp"];
export const videos = ["mp4", "webm", "avi", "mkv", "mov", "flv", "wmv"];
export const audioFiles = ["mp3", "wav", "aac", "m4a", "flac", "ogg"];
export const captionFiles = [...videos, ...audioFiles, "opus", "wma"];
export const metadataExtensions = [...images, ...videos, ...audioFiles, "opus", "wma"];
export const codeExtensions = ["html", "htm", "css", "js", "mjs", "cjs", "sql"];
export const diffExtensions = ["txt", "md", "markdown", "csv", "json", ...codeExtensions, "ts", "tsx", "jsx", "py", "rs"];
const imageFolder = "image folder";

export const tools: Tool[] = [
  {
    id: "converter", name: "Image Converter", category: "Images", icon: "🖼",
    purpose: "Convert, resize and compress images in batches.",
    keywords: ["batch", "shrink", "rename", "quality", "jpegli"],
    accepts: [...images, "ico", "avif", imageFolder],
    load: () => import("../components/ImageConverter").then(m => ({ default: m.ImageConverter })),
  },
  {
    id: "crop", name: "Image Crop", category: "Images", icon: "✂",
    purpose: "Crop a photo to a custom area or aspect ratio.",
    keywords: ["trim", "cut", "frame"],
    accepts: images,
    load: () => import("../components/ImageCropper").then(m => ({ default: m.ImageCropper })),
  },
  {
    id: "favicon", name: "Favicon Generator", category: "Images", icon: "▣",
    purpose: "Create website icons and a web manifest from a logo.",
    keywords: ["ico", "apple touch", "browser", "pwa"],
    accepts: images,
    load: () => import("../components/Favicon").then(m => ({ default: m.Favicon })),
  },
  {
    id: "compare", name: "Image Comparison", category: "Images", icon: "◧",
    purpose: "Compare images side by side or drag to reveal differences.",
    keywords: ["before", "after", "original", "export", "zoom", "slider"],
    accepts: images,
    load: () => import("../components/ImageCompare").then(m => ({ default: m.ImageCompare })),
  },
  {
    id: "background", name: "Background Remover", category: "Images", icon: "◩",
    purpose: "Cut out a subject locally and refine transparent edges.",
    keywords: ["cutout", "mask", "erase", "restore", "alpha", "photo", "segmentation"],
    accepts: images,
    load: () => import("../components/Background").then(m => ({ default: m.Background })),
  },
  {
    id: "screenshot", name: "Screenshot Editor", category: "Images", icon: "▨",
    purpose: "Capture, annotate and redact screenshots.",
    keywords: ["paste", "region", "arrow", "rectangle", "label", "blur", "redaction", "privacy"],
    accepts: images,
    load: () => import("../components/Screenshot").then(m => ({ default: m.Screenshot })),
  },
  {
    id: "social", name: "Social Media Resizer", category: "Images", icon: "▥",
    purpose: "Crop or fit photos into labeled sizes for social posts.",
    keywords: ["square", "portrait", "story", "landscape", "thumbnail", "link card", "padding", "variants", "focus"],
    accepts: images,
    load: () => import("../components/SocialResize").then(m => ({ default: m.SocialResize })),
  },
  {
    id: "watermark", name: "Watermark Studio", category: "Images", icon: "©",
    purpose: "Stamp text or a local logo on a batch of photos.",
    keywords: ["brand", "copyright", "opacity", "signature", "font", "overlay", "margin"],
    accepts: images,
    load: () => import("../components/Watermark").then(m => ({ default: m.Watermark })),
  },
  {
    id: "video", name: "Video Converter", category: "Video", icon: "▶",
    purpose: "Convert videos to MP4 or WebM and choose a codec.",
    keywords: ["transcode", "encode", "resolution", "h.264", "h.265", "hevc", "vp9", "aac", "opus"],
    accepts: videos,
    load: () => import("../components/VideoConverter").then(m => ({ default: m.VideoConverter })),
  },
  {
    id: "vcompress", name: "Video Compressor", category: "Video", icon: "🗜",
    purpose: "Compress a video to reduce its file size.",
    keywords: ["shrink", "smaller", "quality"],
    accepts: videos,
    load: () => import("../components/VideoCompressor").then(m => ({ default: m.VideoCompressor })),
  },
  {
    id: "thumbnail", name: "Thumbnail Generator", category: "Video", icon: "▧",
    purpose: "Capture a video frame as a full-resolution PNG or JPEG.",
    keywords: ["snapshot", "screenshot", "still", "poster", "scrub", "jpg"],
    accepts: videos,
    load: () => import("../components/Thumbnail").then(m => ({ default: m.Thumbnail })),
  },
  {
    id: "gif", name: "Video to GIF", category: "Video", icon: "GIF",
    purpose: "Turn a video clip into a looping animation.",
    keywords: ["animated", "palette", "trim", "fps", "silent"],
    accepts: videos,
    load: () => import("../components/Gif").then(m => ({ default: m.Gif })),
  },
  {
    id: "audio", name: "Audio Extractor", category: "Video", icon: "♫",
    purpose: "Save a video's first audio track as MP3, WAV or FLAC.",
    keywords: ["sound", "music", "rip", "bitrate"],
    accepts: videos,
    load: () => import("../components/Audio").then(m => ({ default: m.Audio })),
  },
  {
    id: "trim", name: "Video Trimmer", category: "Video", icon: "✂",
    purpose: "Cut, split and join video clips into one MP4.",
    keywords: ["trim", "reorder", "merge", "splice", "timeline"],
    accepts: videos,
    load: () => import("../components/VideoTrimmer").then(m => ({ default: m.VideoTrimmer })),
  },
  {
    id: "captions", name: "Automatic Captions", category: "Video", icon: "CC",
    purpose: "Transcribe speech and edit subtitles for audio or video.",
    keywords: ["whisper", "offline", "srt", "vtt", "transcript", "language", "timing"],
    accepts: captionFiles,
    load: () => import("../components/Captions").then(m => ({ default: m.Captions })),
  },
  {
    id: "audioconvert", name: "Audio Converter", category: "Audio", icon: "♬",
    purpose: "Convert a batch of audio files and choose sample rate, channels and bitrate.",
    keywords: ["music", "vorbis", "encode", "mono", "stereo", "resample"],
    accepts: audioFiles,
    load: () => import("../components/AudioConverter").then(m => ({ default: m.AudioConverter })),
  },
  {
    id: "svg", name: "Image Mapping", category: "Design", icon: "◎",
    purpose: "Draw shapes over an image and export SVG paths.",
    keywords: ["trace", "vector", "polygon"],
    accepts: images,
    load: () => import("../components/SvgGenerator").then(m => ({ default: m.SvgGenerator })),
  },
  {
    id: "svgopt", name: "SVG Optimizer", category: "Design", icon: "◇",
    purpose: "Shrink local SVG artwork and compare previews.",
    keywords: ["vector", "compress", "minify", "precision", "metadata"],
    accepts: ["svg"],
    load: () => import("../components/SvgOptimizer").then(m => ({ default: m.SvgOptimizer })),
  },
  {
    id: "palette", name: "Color Palette Extractor", category: "Design", icon: "◉",
    purpose: "Find dominant image colors and export a CSS palette.",
    keywords: ["swatch", "hex", "rgb", "colour", "custom properties"],
    accepts: images,
    load: () => import("../components/Palette").then(m => ({ default: m.Palette })),
  },
  {
    id: "picker", name: "Screen Color Picker", category: "Design", icon: "⊹",
    purpose: "Sample a desktop or screenshot color and copy HEX, RGB or HSL.",
    keywords: ["eyedropper", "pipette", "colour", "pixel", "magnifier", "capture"],
    accepts: images,
    load: () => import("../components/ScreenPicker").then(m => ({ default: m.ScreenPicker })),
  },
  {
    id: "gradient", name: "CSS Gradient Generator", category: "Design", icon: "◒",
    purpose: "Design linear or radial backgrounds and copy the CSS.",
    keywords: ["color stops", "colour stops", "opacity", "angle", "blend"],
    accepts: [],
    load: () => import("../components/Gradient").then(m => ({ default: m.Gradient })),
  },
  {
    id: "contrast", name: "Contrast Checker", category: "Design", icon: "◐",
    purpose: "Check a text and background color pair against WCAG contrast thresholds.",
    keywords: ["accessibility", "a11y", "readability", "color ratio", "colour ratio", "hex", "AA", "AAA"],
    accepts: [],
    load: () => import("../components/Contrast").then(m => ({ default: m.Contrast })),
  },
  {
    id: "renamer", name: "File Renamer", category: "Files & PDFs", icon: "✏",
    purpose: "Preview and rename one file or a whole folder.",
    keywords: ["batch", "bulk", "slug", "case"],
    accepts: ["*"],
    load: () => import("../components/FileRenamer").then(m => ({ default: m.FileRenamer })),
  },
  {
    id: "pdf", name: "PDF to Image", category: "Files & PDFs", icon: "📄",
    purpose: "Save a PDF page as a PNG, JPEG or WebP image.",
    keywords: ["convert", "export", "document", "jpg"],
    accepts: ["pdf"],
    load: () => import("../components/PdfToImage").then(m => ({ default: m.PdfToImage })),
  },
  {
    id: "pdfkit", name: "PDF Toolkit", category: "Files & PDFs", icon: "▤",
    purpose: "Merge, split, rotate and compress PDF pages.",
    keywords: ["reorder", "documents", "extract", "combine", "shrink", "downsample"],
    accepts: ["pdf"],
    load: () => import("../components/PdfToolkit").then(m => ({ default: m.PdfToolkit })),
  },
  {
    id: "metadata", name: "Metadata Inspector", category: "Files & PDFs", icon: "ⓘ",
    purpose: "Inspect photos, audio and video or remove private tags from image copies.",
    keywords: ["EXIF", "GPS", "IPTC", "XMP", "location", "privacy", "clean", "streams"],
    accepts: metadataExtensions,
    load: () => import("../components/Metadata").then(m => ({ default: m.Metadata })),
  },
  {
    id: "comments", name: "Word Comment Remover", category: "Files & PDFs", icon: "💬",
    purpose: "Save a copy of a Word document without its comments.",
    keywords: ["delete", "strip", "clean", "review", "replies", "annotations"],
    accepts: ["docx"],
    load: () => import("../components/WordComments").then(m => ({ default: m.WordComments })),
  },
  {
    id: "zip", name: "Zip Editor", category: "Files & PDFs", icon: "🗂",
    purpose: "Replace, remove or add files inside a zip.",
    keywords: ["archive", "update", "headshots", "press", "folders", "photos"],
    accepts: ["zip"],
    load: () => import("../components/ZipEditor").then(m => ({ default: m.ZipEditor })),
  },
  {
    id: "text", name: "Text Formatter", category: "Text", icon: "Aa",
    purpose: "Change text case or create a URL slug.",
    keywords: ["lowercase", "uppercase", "title", "camelCase", "kebab-case", "snake_case"],
    accepts: [],
    load: () => import("../components/TextFormatter").then(m => ({ default: m.TextFormatter })),
  },
  {
    id: "json", name: "JSON Formatter", category: "Developer", icon: "{}",
    purpose: "Validate, format or minify JSON without changing its values.",
    keywords: ["pretty print", "beautify", "lint", "indent", "syntax", "compact"],
    accepts: ["json"],
    load: () => import("../components/Json").then(m => ({ default: m.Json })),
  },
  {
    id: "code", name: "Code Formatter", category: "Developer", icon: "</>",
    purpose: "Format or minify HTML, CSS, JavaScript and SQL.",
    keywords: ["beautify", "indent", "syntax", "compact", "SQLite"],
    accepts: codeExtensions,
    load: () => import("../components/CodeFormatter").then(m => ({ default: m.CodeFormatter })),
  },
  {
    id: "diff", name: "Diff Checker", category: "Developer", icon: "±",
    purpose: "Compare two text files or drafts line by line.",
    keywords: ["changes", "whitespace", "code", "markdown", "differences"],
    accepts: diffExtensions,
    load: () => import("../components/DiffChecker").then(m => ({ default: m.DiffChecker })),
  },
  {
    id: "base64", name: "Base64 Encoder", category: "Developer", icon: "64",
    purpose: "Encode and decode UTF-8 text and raster images.",
    keywords: ["base 64", "data URL", "binary", "decode", "base64 decoder"],
    accepts: images,
    load: () => import("../components/Base64").then(m => ({ default: m.Base64 })),
  },
  {
    id: "qr", name: "QR Code Generator", category: "Developer", icon: "QR",
    purpose: "Turn text or a URL into a scannable PNG or SVG.",
    keywords: ["barcode", "quick response", "matrix", "error correction", "scan"],
    accepts: [],
    load: () => import("../components/Qr").then(m => ({ default: m.Qr })),
  },
];

export function compatible(input: Input, exclude?: ToolId): Tool[] {
  const format = input.kind === "folder"
    ? (input.hasImages ? imageFolder : "")
    : input.path.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "";
  return tools.filter(t => t.id !== exclude && (t.accepts.includes("*") || t.accepts.includes(format)));
}

export function searchTools(query: string, favorites: ToolId[], entries = tools): Tool[] {
  const term = query.trim().toLowerCase().replace(/\s+/g, " ");
  const words = term.split(" ");

  function rank(tool: Tool) {
    if (!term) {
      const index = favorites.indexOf(tool.id);
      return index < 0 ? favorites.length : index;
    }
    const name = tool.name.toLowerCase();
    return name === term ? 0 : name.startsWith(term) ? 1 : 2;
  }

  return entries.filter(tool => {
    if (!term) return true;
    const metadata = [tool.name, tool.category, tool.purpose, ...tool.keywords, ...tool.accepts].join(" ").toLowerCase();
    return words.every(word => metadata.includes(word));
  }).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
