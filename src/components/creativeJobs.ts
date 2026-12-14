import { checkBrand, type BrandSnapshot } from "../automation/brand";
import { submit, type JobSpec } from "../automation/queue";
import type { Options } from "../automation/options";
import { tools, type ToolId } from "../workspace/catalog";
import { invoke } from "../invoke";

/** Never settle cancellation before the native worker has released its staging files. */
export async function runCreative<T>(
  operation: string, args: Record<string, unknown>, signal: AbortSignal, onProgress: (fraction: number) => void,
  queueJob?: string,
): Promise<T> {
  signal.throwIfAborted();
  const job = queueJob ?? crypto.randomUUID();
  const { listen } = await import("@tauri-apps/api/event");
  const cancel = () => { void invoke("cancel_job", { job }).catch(console.error); };
  let active = true;
  const unlisten = await listen<number>("creative-progress-" + job, ({ payload }) => {
    if (!active) return;
    // The initial progress event acknowledges registration if cancel arrived first.
    if (signal.aborted) { if (!queueJob && payload === 0) cancel(); }
    else onProgress(payload);
  });
  try {
    signal.throwIfAborted();
    if (!queueJob) signal.addEventListener("abort", cancel, { once: true });
    return await invoke<T>(operation, { ...args, job });
  } finally {
    active = false;
    signal.removeEventListener("abort", cancel);
    unlisten();
  }
}

const operations = {
  convert_images: "converter", convert_video: "video", compress_video: "vcompress",
  export_gif: "gif", extract_audio: "audio", convert_audio: "audioconvert",
  apply_watermark: "watermark", render_variant: "social", join_ranges: "trim",
  segment_image: "background", export_cutout: "background",
  transcribe: "captions", write_captions: "captions",
} as const satisfies Record<string, ToolId>;
type Operation = keyof typeof operations;
type Details = { dependencies?: string[]; branch?: string; brand?: BrandSnapshot };
type ManualSettings = { operation: Operation; args: Options; brand?: BrandSnapshot };

const execute: JobSpec["execute"] = async (ctx, settings) => {
  const { operation, args, brand } = settings as ManualSettings;
  if (brand) await checkBrand(brand);
  return runCreative(operation, args, ctx.signal, ctx.progress, ctx.job);
};

function output(value: unknown) {
  if (typeof value === "string") return value;
  const result = value as { outputPaths?: string[]; outputPath?: string };
  return result?.outputPath ?? result?.outputPaths?.[0];
}

/** Build immutable work from IPC arguments. Batch tools submit all entries in one call. */
export function manualJob(operation: Operation, args: Options, details: Details = {}): JobSpec {
  const tool = operations[operation];
  const label = tools.find(t => t.id === tool)!.name;
  const legacy = args.args as { sourcePath: string; destPath: string } | undefined;
  const clips = args.clips as { path: string }[] | undefined;
  const path = String(legacy?.sourcePath ?? clips?.[0].path ?? args.path ?? args.source);
  const target = String(legacy ? legacy.destPath || "Source folder" : args.target ?? "");
  const dependencies = [...details.dependencies ?? [], ...clips?.map(c => c.path) ?? []];
  if (details.brand?.logo) dependencies.push(details.brand.logo.path);
  return {
    label, tool, path, dependencies, target, execute, output, branch: details.branch,
    editorOnly: operation === "segment_image" || operation === "transcribe" || operation === "export_cutout",
    settings: { operation, args, brand: details.brand },
  };
}

export async function queueManual<T>(operation: Operation, args: Options, signal?: AbortSignal,
  onProgress?: (fraction: number, id: string) => void, details?: Details): Promise<T> {
  const [result] = await submit([manualJob(operation, args, details)], {
    progress: (_, value, id) => onProgress?.(value, id),
  }, signal).done;
  if (result.canceled) throw Error("Canceled");
  if (result.error) throw Error(result.error);
  return result.value as T;
}
