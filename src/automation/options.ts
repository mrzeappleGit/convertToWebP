import type { ToolId } from "../workspace/catalog";

export type Options = Record<string, unknown>;
type Schema = Record<string, (value: unknown) => unknown>;
type Parsed<S extends Schema> = { [K in keyof S]: ReturnType<S[K]> };

function invalid(): never { throw Error("Invalid setting."); }
function choice<const T extends string | number>(...values: T[]) {
  return (v: unknown) => values.find(item => item === v) ?? invalid();
}
const bool = (v: unknown) => typeof v === "boolean" ? v : invalid();
const integer = (min: number, max: number, step = 1) => (v: unknown) =>
  typeof v === "number" && v >= min && v <= max && Number.isInteger(v / step) ? v : invalid();
const decimal = (min: number, max: number, whole = false) => (v: unknown) =>
  typeof v === "string" && v.length <= 32 && /^\d+(?:\.\d+)?$/.test(v) && +v >= min && +v <= max
    && (!whole || Number.isInteger(+v)) ? v : invalid();
const color = (v: unknown) => typeof v === "string" && /^#[a-f\d]{6}$/i.test(v) ? v : invalid();
const namePart = (v: unknown) => typeof v === "string" && v.length <= 128 && !/[<>:"/\\|?*\p{Cc}]/u.test(v)
  ? v : invalid();
const percent = decimal(0, 100);
const position = choice("topLeft", "top", "topRight", "left", "center", "right", "bottomLeft", "bottom", "bottomRight");
const bitrate = choice(96, 128, 160, 192, 256, 320);
const container = choice("mp4", "webm");

function pick<S extends Schema>(schema: S, draft: unknown, complete: boolean) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) invalid();
  const result: Options = {};
  for (const [field, parse] of Object.entries(schema)) {
    if (complete || Object.hasOwn(draft, field)) {
      try { result[field] = parse((draft as Options)[field]); }
      catch { throw Error("Check the " + field + " setting."); }
    }
  }
  return result;
}

function rows<S extends Schema>(schema: S, min: number, max: number) {
  return (v: unknown): Parsed<S>[] => {
    if (!Array.isArray(v) || v.length < min || v.length > max) invalid();
    return Array.from(v, row => pick(schema, row, true) as Parsed<S>);
  };
}

const variants = rows({
  label: namePart, width: decimal(1, 8192, true), height: decimal(1, 8192, true), fit: bool, color,
}, 1, 128);
const stops = rows({
  hex: (v: unknown) => typeof v === "string" && /^#?(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(v) ? v : invalid(),
  position: percent, opacity: percent,
}, 2, 8);

// Only settings live here. File paths, pasted material, editor coordinates,
// timeline ranges and input-specific page or monitor selections stay in the tab.
const schemas = {
  converter: {
    format: choice("WebP", "PNG", "JPEG", "JPEGLI", "AVIF", "TIFF", "BMP", "GIF", "ICO"),
    convert: bool, compress: bool, rename: bool, resize: bool, quality: integer(0, 100),
    sizeMode: choice("quality", "target"), targetSize: decimal(1, 1_000_000),
    targetUnit: choice("KB", "MB"), resizePercent: integer(1, 100),
  },
  crop: {
    aspect: choice("free", "1:1", "4:3", "16:9", "3:2", "9:16"),
    format: choice("png", "webp", "jpeg"), quality: integer(1, 100),
  },
  favicon: { crop: bool, solid: bool, color },
  compare: { sideBySide: bool, fit: bool },
  background: { format: choice("png", "webp"), brushSize: integer(1, 256), backdrop: choice("checker", "light", "dark") },
  screenshot: { kind: choice("arrow", "rectangle", "text", "blur", "redact"), color, size: integer(1, 16) },
  social: { variants: (v: unknown) => {
    const sizes = variants(v);
    const unique = new Set(sizes.map(item => item.label.trim().toLowerCase()));
    if (unique.has("") || unique.size !== sizes.length ||
        sizes.some(item => item.label.length > 64 || +item.width * +item.height > 16_777_216)) invalid();
    return sizes;
  } },
  watermark: {
    anchor: position, color, font: namePart, useLogo: bool, scale: decimal(1, 100, true), opacity: decimal(1, 100, true),
    marginX: decimal(0, 8192, true), marginY: decimal(0, 8192, true),
  },
  video: {
    fmt: container, vc: choice("H.264", "H.265 (HEVC)", "VP9"), ac: choice("AAC", "Opus"),
    crf: integer(0, 51), res: choice("original", "1080", "720", "480"),
  },
  vcompress: { fmt: container, size: decimal(1, 1_000_000), unit: choice("MB", "GB") },
  thumbnail: { format: choice("png", "jpg") },
  gif: {
    width: decimal(1, 4096, true), fps: choice("5", "8", "10", "12", "15", "20", "24", "25", "30"),
    colors: choice("16", "32", "64", "128", "256"),
  },
  audio: { format: choice("mp3", "wav", "flac"), bitrate },
  trim: {}, // All cuts and timeline positions are selections.
  captions: {
    language: choice("", "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk", "zh", "ja", "ko",
      "ar", "hi", "tr", "vi", "id", "sv"),
    font: (v: unknown) => namePart(v).trim() && !String(v).includes(",") ? String(v) : invalid(),
    size: integer(12, 48), color, position: choice("top", "bottom"),
  },
  audioconvert: { format: choice("mp3", "wav", "flac", "aac", "ogg"), bitrate,
    sampleRate: choice(44100, 48000), channels: choice(1, 2) },
  svg: { mode: choice("Circle", "Polygon", "Rectangle"), radius: integer(1, 1_000_000), strokeWidth: integer(0.5, 10, 0.5), color },
  svgopt: { precision: integer(0, 8), removeMetadata: bool },
  palette: { count: integer(2, 10) },
  picker: {}, // Monitor and sampled color are inputs.
  gradient: { kind: choice("linear", "radial"), angle: decimal(0, 360), stops },
  contrast: {}, // Both colors are inputs.
  renamer: { prefix: namePart, suffix: namePart, slug: bool, caseMode: choice("original", "lowercase", "UPPERCASE", "Title Case") },
  pdf: { fmt: choice("WebP", "PNG", "JPEG"), quality: integer(0, 100), margins: bool },
  pdfkit: { reduce: bool },
  metadata: { allowReencode: bool },
  comments: {}, // The document is the only input.
  zip: {}, // The zip and its edits are inputs.
  text: { mode: choice("slug", "lowercase", "UPPERCASE", "Title Case", "camelCase", "kebab-case", "snake_case") },
  json: { indent: choice("  ", "    ", "\t", "") },
  code: { lang: choice("html", "css", "js", "sql"), indent: choice("2", "4", "tab") },
  diff: { ignoreSpace: bool },
  base64: { mode: choice("Encode", "Decode"), kind: choice("Text", "Image"), dataUrl: bool },
  qr: { foreground: color, background: color, correction: choice("L", "M", "Q", "H"),
    size: decimal(29, 2048, true), margin: decimal(4, 1013, true) },
} satisfies Record<ToolId, Schema>;

export type ToolOptions<T extends ToolId> = Parsed<typeof schemas[T]>;

export function hasPresets(tool: ToolId) {
  return Object.hasOwn(schemas, tool) && Object.keys(schemas[tool]).length > 0;
}

/** Steps can retain just the settings relevant to a particular operation. */
export function presetOptions(tool: ToolId, draft: Options): Options {
  if (!Object.hasOwn(schemas, tool)) throw Error("Unknown tool.");
  const o = pick(schemas[tool], draft, false);
  if (tool === "video" && o.fmt && o.vc && (o.fmt === "webm") !== (o.vc === "VP9")) {
    throw Error("Choose a video codec compatible with the container.");
  }
  if (tool === "video" && o.fmt === "webm" && o.ac === "AAC") {
    throw Error("Choose Opus audio for WebM.");
  }
  if (tool === "audioconvert" && typeof o.bitrate === "number" &&
      ((o.format === "ogg" && o.bitrate > 160) || (o.format === "aac" && o.bitrate > 256))) {
    throw Error("Choose a supported bitrate.");
  }
  if (tool === "qr" && ((o.margin && o.size && Number(o.size) < 21 + 2 * Number(o.margin)) ||
      (o.foreground && o.foreground === o.background))) throw Error("Check QR colors, size and margin.");
  return o;
}

/** Apply a copy to the current panel, retaining local values for omitted fields. */
export function panelOptions<T extends ToolId>(tool: T, draft: Options, saved: Options): ToolOptions<T> {
  const parsed = presetOptions(tool, { ...draft, ...saved });
  return pick(schemas[tool], parsed, true) as ToolOptions<T>;
}
