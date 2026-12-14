import { runCreative } from "../components/creativeJobs";
import { channels } from "../components/colors";
import type { SvgResponse } from "../components/svgOptimize.worker";
import { readDocument } from "../documents";
import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import { actions, checkBackgroundModel, type NodeSpec } from "./actions";
import { checkBrand, readFont, resolveKit, type BrandSnapshot } from "./brand";
import { ordered, validate, type Graph } from "./graph";
import type { Options } from "./options";
import { captureSources, enqueueBatch, pendingLimit, type JobContext, type JobSpec } from "./queue";

type Target = { target: string; root: string; number: number };
type Operation = { kind: string } & Options;
type Resources = { brands: BrandSnapshot[]; fonts: { name: string; hash: string }[] };
type Plan = Resources & { steps: Operation[]; target: Target };
type StepResult = { output?: string; retained?: string[]; removed?: string[] };
type PreviewItem = { path: string; branch: string; target: string; skipped: boolean };
export type RunPreview = { graph: Graph; items: PreviewItem[]; brands: BrandSnapshot[] };
const previews = new WeakMap<RunPreview, { current(): boolean; specs: JobSpec[] }>();

async function compile(node: NodeSpec, resources: Resources): Promise<Operation> {
  const { kind } = node;
  switch (node.kind) {
    case "background": {
      await checkBackgroundModel();
      break;
    }
    case "convert": {
      const { format, quality, targetSize, targetUnit, sizeMode } = node.settings;
      const targetBytes = sizeMode === "target" ? Math.round(+targetSize * (targetUnit === "MB" ? 1048576 : 1024)) : null;
      return { kind, format: format.toLowerCase(), quality, targetBytes };
    }
    case "watermark": {
      const { kitId, useLogo, text, font, color, marginX, marginY, anchor, scale, opacity } = node.settings;
      const kit = kitId ? await resolveKit(kitId) : undefined;
      if (kit) resources.brands.push(kit);
      if (useLogo && !kit?.logo) throw Error("Choose a brand kit with a logo.");
      const face = useLogo ? undefined : await readFont(font);
      if (face) resources.fonts.push(face);
      const mark = useLogo ? { kind: "logo", path: kit!.logo!.path, hash: kit!.logo!.hash }
        : { kind: "text", text, font, color: channels(color), hash: face?.hash };
      return { kind, options: { anchor, mark, marginX: +marginX, marginY: +marginY, scale: +scale, opacity: +opacity } };
    }
  }
  return { kind, ...node.settings };
}

async function optimize(ctx: JobContext, step: Operation, previous?: string) {
  const xml = previous ?? new TextDecoder("utf-8", { fatal: true }).decode(await readDocument(ctx.path, 1048576, ctx.job));
  ctx.signal.throwIfAborted();
  const worker = new Worker(new URL("../components/svgOptimize.worker.ts", import.meta.url), { type: "module" });
  let timer: number | undefined;
  let cancel: () => void = () => {};
  try {
    return await new Promise<string>((resolve, reject) => {
      cancel = () => reject(Error("Canceled"));
      ctx.signal.addEventListener("abort", cancel, { once: true });
      timer = window.setTimeout(() => reject(Error("SVG processing timed out.")), 15000);
      worker.onerror = worker.onmessageerror = () => reject(Error("Could not process the SVG."));
      worker.onmessage = ({ data }: MessageEvent<SvgResponse>) =>
        "error" in data ? reject(Error(data.error)) : resolve(data.svg);
      worker.postMessage({ xml, options: { precision: step.precision, removeMetadata: step.removeMetadata } });
    });
  } finally {
    window.clearTimeout(timer);
    ctx.signal.removeEventListener("abort", cancel);
    worker.terminate();
  }
}

const execute: JobSpec["execute"] = async (ctx, settings) => {
  const { steps, target, brands, fonts } = settings as Plan;
  for (const brand of brands) await checkBrand(brand);
  for (const font of fonts) await readFont(font.name, font.hash);
  let svg: string | undefined;
  let result: StepResult = {};
  for (const [index, step] of steps.entries()) {
    await ctx.checkpoint();
    if (step.kind === "svgopt") svg = await optimize(ctx, step, svg);
    const args = { step, path: ctx.path, target, svg: step.kind === "svgopt" ? svg : undefined };
    result = await runCreative<StepResult>("workflow_step", args, ctx.signal,
      value => ctx.progress((index + value) / steps.length), ctx.job);
    ctx.progress((index + 1) / steps.length);
  }
  if (!result?.output) throw Error("No workflow output was published.");
  return result.output;
};

const output = (result: unknown) => typeof result === "string" ? result : undefined;

export async function previewRun(graph: Graph, paths: string[], label = "Workflow"): Promise<RunPreview> {
  const issues = validate(graph);
  if (issues.length) throw Error(issues.map(i => i.message).join(" "));
  const snapshot = structuredClone(graph);
  const files = [...new Set(paths)];
  if (!files.length) throw Error("Choose input files or a folder.");
  if (files.length > pendingLimit) throw Error("Split the batch into selections of up to 500 files.");
  const nodes = ordered(snapshot).slice(1);
  const terminal = nodes.at(-1)!;
  const specs: JobSpec[] = [];
  const items: PreviewItem[] = [];
  const resources: Resources = { brands: [], fonts: [] };
  if (terminal.kind === "export") {
    const steps = [];
    for (const node of nodes) steps.push(await compile(node, resources));
    const dependencies = [...new Set(resources.brands.flatMap(kit => kit.logo ? [kit.logo.path] : []))];
    const unique = [...new Set([...files, ...dependencies])];
    const stamps = (await captureSources(unique)).map(result => {
      if ("Err" in result) throw Error(result.Err);
      return result.Ok;
    });
    const targets = await invoke<Target[]>("workflow_targets", { paths: files, steps });
    if (targets?.length !== files.length) throw Error("Could not verify destinations.");
    const tool: ToolId = nodes.map(n => actions[n.kind].tool).filter(Boolean).at(-1) ?? "converter";
    for (const [i, path] of files.entries()) {
      const target = targets[i];
      const sources = stamps.filter(s => s.path === path || dependencies.includes(s.path));
      const branch = terminal.settings.name;
      specs.push({ label, branch, path, dependencies, sources, target: target.target, tool,
        settings: { steps, ...resources, target }, execute, output });
      items.push({ path, target: target.target, branch, skipped: false });
    }
  } else {
    for (const path of files) items.push({ path, target: "Skip", branch: "Skip", skipped: true });
  }
  const preview = { graph: snapshot, items, brands: structuredClone(resources.brands) };
  const fingerprint = JSON.stringify([snapshot, files, items, resources.brands]);
  previews.set(preview, { specs, current: () => fingerprint === JSON.stringify([graph, [...new Set(paths)], items, resources.brands])
    && fingerprint === JSON.stringify([preview.graph, files, preview.items, preview.brands]) });
  return preview;
}

export function runWorkflow(preview: RunPreview): string[] {
  const pending = previews.get(preview);
  if (!pending?.current()) throw Error("Preview the workflow again before running.");
  const runs = pending.specs.length ? [enqueueBatch(pending.specs)] : [];
  previews.delete(preview);
  return runs;
}
