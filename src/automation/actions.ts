import type { ToolId } from "../workspace/catalog";
import { invoke } from "../invoke";
import { presetOptions, type Options, type ToolOptions } from "./options";

type Dimensions = { width: number; height: number };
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
  export: { name: string; folder: string };
  skip: Record<string, never>;
};
export type Kind = keyof Settings;
export type NodeSpec<K extends Kind = Kind> = {
  [T in K]: { id: string; kind: T; settings: Settings[T] }
}[K];

type Action<K extends Kind> = {
  title: string; hint: string; defaults: Settings[K]; tool?: ToolId;
  input?: "image" | "svg"; output?: "image" | "svg";
};
export const actions: { [K in Kind]: Action<K> } = {
  input: { title: "Input", hint: "Select images or SVGs for this run.", defaults: {} },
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
  export: { title: "Export", hint: "Save a new copy in an existing folder.", defaults: { name: "Output", folder: "" } },
  skip: { title: "Skip", hint: "End this path without writing a file.", defaults: {} },
};

export function createNode<K extends Kind>(kind: K, settings?: Partial<Settings[K]>): NodeSpec<K> {
  return { id: crypto.randomUUID(), kind, settings: { ...actions[kind].defaults, ...settings } } as NodeSpec<K>;
}

export async function checkBackgroundModel() {
  const model = await invoke<{ installed: boolean; corrupt: boolean }>("model_status", { id: "background" });
  if (!model?.installed || model.corrupt) throw Error("Unavailable. Install Background Remover under Optional models.");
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
