import type { ToolId } from "../workspace/catalog";
import { invoke } from "../invoke";
import { presetOptions, type Options, type ToolOptions } from "./options";

type Dimensions = { width: number; height: number };
export type Fact = "type" | "width" | "height" | "bytes" | "duration";
export type Media = "image" | "svg" | "video" | "audio" | "text";
type Settings = {
  input: Record<string, never>;
  fit: Dimensions;
  resize: Dimensions;
  crop: Dimensions;
  convert: Pick<ToolOptions<"converter">, "format" | "quality" | "sizeMode" | "targetSize" | "targetUnit">;
  metadata: ToolOptions<"metadata">;
  watermark: ToolOptions<"watermark"> & { text: string; kitId: string };
  background: Pick<ToolOptions<"background">, "format">;
  svgopt: ToolOptions<"svgopt">;
  rename: ToolOptions<"renamer">;
  condition: { fact: Fact; operator: "=" | "!=" | "<" | "<=" | ">" | ">="; value: string };
  trim: { start: string; end: string };
  video: ToolOptions<"video">;
  audio: ToolOptions<"audioconvert">;
  extract: ToolOptions<"audio">;
  frame: ToolOptions<"thumbnail"> & { seconds: string };
  captions: Pick<ToolOptions<"captions">, "language"> & { format: "srt" | "vtt" };
  export: { name: string; folder: string };
  skip: Record<string, never>;
};
export type Kind = keyof Settings;
export type NodeSpec<K extends Kind = Kind> = {
  [T in K]: { id: string; kind: T; settings: Settings[T] }
}[K];

type Action<K extends Kind> = {
  title: string; hint: string; defaults: Settings[K]; tool?: ToolId;
  input?: Media | "media"; output?: Media;
};
export const actions: { [K in Kind]: Action<K> } = {
  input: { title: "Input", hint: "Select images, SVGs, video or audio for this run.", defaults: {} },
  condition: { title: "Condition", hint: "Test the current result. Use comma-separated file extensions, bytes, pixels or seconds. Unavailable facts stop the branch.",
    defaults: { fact: "type", operator: "=", value: "jpg,jpeg,png,webp" } },
  fit: { title: "Fit within", hint: "Shrink to fit the box without stretching. Outputs PNG.", input: "image", output: "image",
    defaults: { width: 1920, height: 1920 } },
  resize: { title: "Resize", hint: "Stretch to exact dimensions. Outputs PNG.", input: "image", output: "image",
    defaults: { width: 1080, height: 1080 } },
  crop: { title: "Crop", hint: "Center and fill the frame. Outputs PNG.", input: "image", output: "image",
    defaults: { width: 1080, height: 1080 } },
  convert: { title: "Convert image", hint: "Choose a quality or size target. Size targeting can reduce dimensions.",
    tool: "converter", input: "image", output: "image",
    defaults: { format: "WebP", quality: 82, sizeMode: "quality", targetSize: "200", targetUnit: "KB" } },
  metadata: { title: "Remove metadata", hint: "Verify a cleaned JPEG, PNG or WebP copy. Visible content remains.",
    tool: "metadata", input: "image", output: "image", defaults: { allowReencode: false } },
  watermark: { title: "Watermark", hint: "Requires a local brand logo or an installed font and text. Outputs PNG.",
    tool: "watermark", input: "image", output: "image", defaults: {
      text: "© Studio", kitId: "", font: "", useLogo: false, color: "#ffffff",
      anchor: "bottomRight", scale: "20", opacity: "70", marginX: "24", marginY: "24",
    } },
  background: { title: "Remove background", hint: "Requires the installed Background Remover model. Uses the automatic mask.",
    tool: "background", input: "image", output: "image", defaults: { format: "png" } },
  svgopt: { title: "Optimize SVG", hint: "Static, self-contained SVG only, up to 1 MiB.",
    tool: "svgopt", input: "svg", output: "svg", defaults: { precision: 3, removeMetadata: false } },
  rename: { title: "Rename copy", hint: "Change the output name only.", tool: "renamer",
    defaults: { prefix: "", suffix: "", slug: false, caseMode: "original" } },
  trim: { title: "Trim clip", hint: "Local FFmpeg · One fixed range of 34 ms to 24 hours. MP4 at 30 fps with stereo audio.",
    input: "video", output: "video", defaults: { start: "0", end: "" } },
  video: { title: "Convert video", hint: "Local FFmpeg · MP4 or WebM with a supported encoder.", tool: "video",
    input: "video", output: "video", defaults: { fmt: "mp4", vc: "H.264", ac: "AAC", crf: 23, res: "original" } },
  audio: { title: "Convert audio", hint: "Local FFmpeg · An audio file and a supported encoder.", tool: "audioconvert",
    input: "audio", output: "audio", defaults: { format: "mp3", sampleRate: 44100, channels: 2, bitrate: 128 } },
  extract: { title: "Extract audio", hint: "Local FFmpeg · Video with a readable audio track.", tool: "audio",
    input: "video", output: "audio", defaults: { format: "mp3", bitrate: 192 } },
  frame: { title: "Extract frame", hint: "Local FFmpeg · Enter a time within the video.", tool: "thumbnail",
    input: "video", output: "image", defaults: { format: "png", seconds: "" } },
  captions: { title: "Generate captions", hint: "Requires local FFmpeg, a speech track up to 24 hours and the Automatic Captions model.",
    tool: "captions", input: "media", output: "text", defaults: { language: "", format: "srt" } },
  export: { title: "Export", hint: "Save a new copy in an existing folder.", defaults: { name: "Output", folder: "" } },
  skip: { title: "Skip", hint: "End this path without writing a file.", defaults: {} },
};

export function createNode<K extends Kind>(kind: K, settings?: Partial<Settings[K]>): NodeSpec<K> {
  return { id: crypto.randomUUID(), kind, settings: { ...actions[kind].defaults, ...settings } } as NodeSpec<K>;
}

export function label(node: NodeSpec) {
  if (node.kind === "condition") return [node.settings.fact, node.settings.operator, node.settings.value].join(" ");
  if (node.kind === "export") return "Export · " + node.settings.name;
  return actions[node.kind].title;
}

export async function checkModel(kind: "background" | "captions") {
  const id = kind === "background" ? "background" : "speech";
  const model = await invoke<{ installed: boolean; corrupt: boolean }>("model_status", { id });
  const name = kind === "background" ? "Background Remover" : "Automatic Captions";
  if (!model?.installed || model.corrupt) throw Error("Unavailable. Install " + name + " under Optional models.");
}

export function applyPreset(node: NodeSpec, options: Options): NodeSpec {
  const { tool, defaults } = actions[node.kind];
  if (!tool) return node;
  const fields = Object.entries(presetOptions(tool, options)).filter(([key]) => Object.hasOwn(defaults, key));
  if (!fields.length) throw Error("This preset contains no settings for this step.");
  return { ...node, settings: { ...node.settings, ...Object.fromEntries(fields) } } as NodeSpec;
}

export function checkSettings(node: NodeSpec) {
  const action = actions[node.kind];
  if (action.tool) presetOptions(action.tool, node.settings);
  switch (node.kind) {
    case "condition": {
      const { fact, operator, value } = node.settings;
      if (fact === "type") {
        if (!["=", "!="].includes(operator) || value.length > 512 || !value.split(",").every(s => /^[a-z0-9]{1,16}$/i.test(s.trim())))
          throw Error("Enter file extensions separated by commas.");
      } else if (!["width", "height", "duration", "bytes"].includes(fact) || !["=", "!=", "<", "<=", ">", ">="].includes(operator)
          || !/^\d+(\.\d+)?$/.test(value) || +value > Number.MAX_SAFE_INTEGER || (fact !== "duration" && !Number.isInteger(+value)))
        throw Error("Choose a fact, comparison and nonnegative value.");
      break;
    }
    case "trim": case "frame": {
      const times = node.kind === "trim" ? [node.settings.start, node.settings.end] : [node.settings.seconds];
      const length = Math.round(+times[1] * 1000) - Math.round(+times[0] * 1000);
      if (!times.every(t => /^\d{1,9}(\.\d{1,3})?$/.test(t)) || (node.kind === "trim" && (length < 34 || length > 86400000)))
        throw Error("Enter valid times in seconds, with up to three decimal places.");
      break;
    }
    case "captions":
      if (!["srt", "vtt"].includes(node.settings.format)) throw Error("Choose SRT or VTT.");
      break;
    case "fit": case "resize": case "crop": {
      const { width, height } = node.settings;
      if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 16_777_216)
        throw Error("Choose 1–8192 px per side and at most 16,777,216 pixels.");
      break;
    }
    case "watermark": {
      const { kitId, text, font, useLogo } = node.settings;
      if (kitId && !/^[a-z0-9_-]{1,96}$/.test(kitId)) throw Error("Choose a valid brand kit.");
      if (useLogo && !kitId) throw Error("Choose a brand kit with a logo.");
      if (!useLogo && (!font.trim() || !text.trim() || text.length > 80 || /\p{Cc}/u.test(text)))
        throw Error("Choose a font and enter a single line of up to 80 characters.");
      break;
    }
    case "export": {
      const { name, folder } = node.settings;
      if (!name.trim() || name.length > 100 || /\p{Cc}/u.test(name)) throw Error("Enter a destination name.");
      if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(folder) || /\p{Cc}/u.test(folder))
        throw Error("Choose a destination folder.");
    }
  }
}
