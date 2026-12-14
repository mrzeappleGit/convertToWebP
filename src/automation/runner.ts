import { runCreative } from "../components/creativeJobs";
import { channels } from "../components/colors";
import type { SvgResponse } from "../components/svgOptimize.worker";
import { readDocument } from "../documents";
import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import { actions, checkModel, type NodeSpec } from "./actions";
import { checkBrand, readFont, resolveKit, type BrandSnapshot } from "./brand";
import { routes, selectEdges, validate, type FileFacts, type Graph, type Route } from "./graph";
import type { Options } from "./options";
import { captureSources, submit, pendingLimit, type JobContext, type JobSpec, type SourceStamp } from "./queue";

type Target = { target: string; root: string; number: number; watch?: Options };
type Operation = { kind: string } & Options;
export type Resources = { brands: BrandSnapshot[]; fonts: { name: string; hash: string }[] };
type WatchRun = { sample: true; resources?: Resources } | (Resources & { sample: false; trees: Options; stamp: SourceStamp });
type Compiled = { operation: Operation; resources: Resources };
type Plan = Resources & { steps: Operation[]; route: Route; target?: Target; sources: SourceStamp[] };
type Cached = { job: string; facts?: FileFacts; svg?: string; note?: string } | { skipped: string };
type StepResult = { facts?: FileFacts; output?: string; retained?: string[]; removed?: string[]; skipped?: string };
type PreviewItem = { path: string; branch: string; target: string; skipped: boolean; estimate?: string };
export type RunPreview = Resources & { graph: Graph; items: PreviewItem[] };
const previews = new WeakMap<RunPreview, { current(): boolean; specs: JobSpec[] }>();

async function compile(node: NodeSpec, resources: Resources, kits: Map<string, BrandSnapshot>, approved?: Resources): Promise<Operation> {
  const { kind } = node;
  switch (node.kind) {
    case "condition": return { kind, fact: node.settings.fact };
    case "trim": return { kind, start: Math.round(+node.settings.start * 1000), end: Math.round(+node.settings.end * 1000) };
    case "frame": return { kind, format: node.settings.format, seconds: +node.settings.seconds };
    case "audio": {
      const { format, sampleRate, channels, bitrate } = node.settings;
      return { kind, options: { format, sampleRate, channels, bitrate: ["wav", "flac"].includes(format) ? null : bitrate } };
    }
    case "captions": case "background": {
      await checkModel(node.kind);
      break;
    }
    case "convert": {
      const { format, quality, targetSize, targetUnit, sizeMode } = node.settings;
      const targetBytes = sizeMode === "target" ? Math.round(+targetSize * (targetUnit === "MB" ? 1048576 : 1024)) : null;
      return { kind, format: format.toLowerCase(), quality, targetBytes };
    }
    case "watermark": {
      const { kitId, useLogo, text, font, color, marginX, marginY, anchor, scale, opacity } = node.settings;
      if (kitId && !kits.has(kitId)) {
        if (approved) throw Error("Missing approved kit. Preview this watch again.");
        kits.set(kitId, await resolveKit(kitId));
      }
      const kit = kits.get(kitId);
      if (kit) resources.brands.push(kit);
      if (useLogo && !kit?.logo) throw Error("Choose a brand kit with a logo.");
      const pinned = approved?.fonts.find(f => f.name === font);
      if (approved && !useLogo && !pinned?.hash) throw Error("Missing approved font. Preview this watch again.");
      const face = useLogo ? undefined : await readFont(font, pinned?.hash);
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

const key = (path: string, node: NodeSpec) => node.id + ":" + path;

const execute: JobSpec["execute"] = async (ctx, settings) => {
  const { steps, route, target, brands, fonts, sources } = settings as Plan;
  let restore: string | undefined, svg: string | undefined;
  let note: string | undefined;
  let checked = false;
  // A cached fork was reached via its unique upstream route. Resume there
  // (including testing its port), without re-running any earlier operations.
  const fork = route.nodes.findLastIndex(node => ctx.shared?.get(key(ctx.path, node))?.value);
  for (let index = Math.max(0, fork - 1); index < steps.length; index++) {
    const step = steps[index];
    await ctx.checkpoint();
    const node = route.nodes[index + 1];
    const shared = ctx.shared?.get(key(ctx.path, node));
    const cached = shared?.value as Cached | undefined;
    if (cached && "skipped" in cached) {
      ctx.report?.(cached.skipped);
      ctx.skip?.();
      return;
    }
    let facts = cached?.facts;
    if (cached) {
      restore = cached.job;
      svg = cached.svg;
      note = cached.note;
    } else {
      if (step.kind === "skip") { ctx.skip?.(); return; }
      if (!checked) {
        for (const brand of brands) await checkBrand(brand);
        for (const font of fonts) await readFont(font.name, font.hash);
        checked = true;
      }
      if (step.kind === "svgopt") svg = await optimize(ctx, step, svg);
      // A separate lease holds a read-only snapshot at a fork. Only the
      // current attempt can refer to it. Pending cancellations also release it.
      let share: string | undefined;
      if (shared && shared.remaining > 1) {
        share = "q-" + crypto.randomUUID();
        await invoke("queue_begin", { job: share, sources });
        shared.release = () => invoke("queue_end", { job: share });
      }
      const args = { step, path: ctx.path, target, restore, share, svg: step.kind === "svgopt" ? svg : undefined };
      try {
        const result = await runCreative<StepResult>("workflow_step", args, ctx.signal,
          value => ctx.progress((index + value) / steps.length), ctx.job);
        if (step.kind === "metadata") {
          if (result?.skipped) {
            if (shared) shared.value = { skipped: result.skipped } satisfies Cached;
            ctx.report?.(result.skipped);
            ctx.skip?.();
            return;
          }
          if (!Array.isArray(result?.retained) || !result.retained.length || !Array.isArray(result.removed))
            throw Error("Missing metadata verification report. No copy was saved.");
          note = "Metadata step · Retained " + result.retained.join(", ") +
            " · Removed " + (result.removed.join(", ") || "none");
        }
        if (step.kind === "export") {
          if (!result?.output) throw Error("No workflow output was published.");
          if (note) ctx.report?.(note);
          return result.output;
        }
        restore = undefined;
        facts = result?.facts;
        if (shared && share) shared.value = { job: share, facts, svg, note } satisfies Cached;
      } catch (error) {
        if (share && shared?.release) {
          await shared.release();
          shared.release = undefined;
        }
        throw error;
      }
    }
    if (node.kind === "condition" && !selectEdges({ ...node, edges: route.edges }, facts ?? {}).length) {
      ctx.skip?.();
      return;
    }
    ctx.progress((index + 1) / steps.length);
  }
  throw Error("Missing workflow endpoint.");
};

const output = (result: unknown) => typeof result === "string" ? result : undefined;

// Extensions are predictable even after a transformation.
function possible(route: Route, path: string) {
  const name = path.split(/[\\/]/).at(-1)!;
  const dot = name.lastIndexOf(".");
  // A dotfile without another dot has no extension, just like Path::extension.
  let type = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ".";
  for (const node of route.nodes) {
    switch (node.kind) {
      case "condition":
        if (node.settings.fact === "type" && !selectEdges({ ...node, edges: route.edges }, { type }).length) return false;
        break;
      case "convert": type = ["JPEG", "JPEGLI"].includes(node.settings.format) ? "jpg"
        : node.settings.format === "TIFF" ? "tif" : node.settings.format.toLowerCase(); break;
      case "fit": case "resize": case "crop": case "watermark": type = "png"; break;
      case "background": case "audio": case "extract": case "captions": case "frame": type = node.settings.format; break;
      case "video": type = node.settings.fmt; break;
      case "trim": type = "mp4"; break;
    }
  }
  return true;
}

async function approve(paths: string[]) {
  if (!paths.length) return [];
  return (await captureSources(paths)).map(result => {
    if ("Err" in result) throw Error(result.Err);
    return result.Ok;
  });
}

export async function previewRun(graph: Graph, paths: string[], label = "Workflow", watch?: WatchRun): Promise<RunPreview> {
  const issues = validate(graph);
  if (issues.length) throw Error(issues.map(i => i.message).join(" "));
  const snapshot = structuredClone(graph);
  const files = [...new Set(paths)];
  if (!files.length) throw Error("Choose input files or a folder.");
  if (files.length > pendingLimit) throw Error("Split the batch into selections of up to 500 files.");
  const compiled = new Map<string, Compiled>();
  const approved = watch?.sample === false ? watch : undefined;
  const resources = watch?.sample ? watch.resources : approved;
  const kits = new Map(resources?.brands.map(kit => [kit.id, kit]));
  if (approved && (files.length !== 1 || files[0] !== approved.stamp.path)) throw Error("Watch input changed.");
  const facts = new Map<string, FileFacts>();
  let pinned: SourceStamp[] | undefined;
  const branches = [];
  for (const route of routes(snapshot)) {
    let inputs = files.filter(path => possible(route, path));
    const estimates: string[] = [];
    let transformed = false;
    for (const [i, node] of route.nodes.entries()) {
      if (!inputs.length) break;
      if (node.kind !== "condition") {
        if (node.kind !== "input" && node.kind !== "rename") transformed = true;
        continue;
      }
      const { fact, operator, value } = node.settings;
      if (fact === "type") continue;
      if (transformed || watch?.sample) {
        estimates.push(fact + " " + operator + " " + value + " → " + route.edges[i].port);
        continue;
      }
      // Pin before inspecting any bytes. The same stamps accompany the
      // resulting jobs, even when later branches add logo dependencies.
      if (!pinned) {
        pinned = approved ? [approved.stamp] : await approve(files);
        for (const stamp of pinned) facts.set(stamp.path, { bytes: Number(stamp.size) });
      }
      const needed = new Set(inputs.filter(path => facts.get(path)?.[fact] == null));
      if (needed.size) {
        const sources = pinned.filter(s => needed.has(s.path));
        const measured = await invoke<FileFacts[]>("workflow_facts", { sources, fact });
        if (measured?.length !== sources.length) throw Error("The input's " + fact + " is unavailable.");
        sources.forEach((s, index) => facts.set(s.path, measured[index]));
      }
      inputs = inputs.filter(path => selectEdges({ ...node, edges: route.edges }, facts.get(path) ?? {}).length);
    }
    if (!inputs.length) continue;
    const steps: Operation[] = [];
    const branchResources: Resources = { brands: [], fonts: [] };
    for (const node of route.nodes.slice(1)) {
      let entry = compiled.get(node.id);
      if (!entry) {
        const assets: Resources = { brands: [], fonts: [] };
        entry = { operation: await compile(node, assets, kits, resources), resources: assets };
        compiled.set(node.id, entry);
      }
      steps.push(entry.operation);
      branchResources.brands.push(...entry.resources.brands);
      branchResources.fonts.push(...entry.resources.fonts);
    }
    branches.push({ route, inputs, steps, resources: branchResources, estimate: estimates.join(", ") });
  }
  const brands = [...kits.values()];
  const fonts = [...compiled.values()].flatMap(c => c.resources.fonts.map(({ name, hash }) => ({ name, hash })));
  // A type-only Skip needs no access to the file, even for a locked or
  // unsupported item in a mixed folder. Pin every potential worker input.
  const active = new Set(branches.flatMap(({ route, inputs, estimate }) =>
    route.nodes.at(-1)!.kind === "skip" && !estimate ? [] : inputs));
  const sources = pinned ? files : files.filter(path => active.has(path));
  const unique = [...new Set([...sources, ...brands.flatMap(kit => kit.logo ? [kit.logo.path] : [])])];
  if (approved) pinned = [approved.stamp];
  const stamps = watch?.sample ? [] : pinned ? [...pinned, ...await approve(unique.slice(files.length))] : await approve(unique);
  const specs: JobSpec[] = [];
  const items: PreviewItem[] = [];
  const reserved: Target[] = [];
  for (const { route, inputs, steps, resources, estimate } of branches) {
    const { nodes } = route;
    const terminal = nodes.at(-1)!;
    const branch = terminal.kind === "export" ? terminal.settings.name : "Skip";
    const dependencies = [...new Set(resources.brands.flatMap(kit => kit.logo ? [kit.logo.path] : []))];
    const targets = terminal.kind === "export"
      ? await invoke<Target[]>("workflow_targets", { paths: inputs, steps, reserved: [...reserved], sample: watch?.sample }) : [];
    if (terminal.kind === "export" && targets?.length !== inputs.length) throw Error("Could not verify destinations.");
    reserved.push(...targets);
    const tool: ToolId = nodes.map(n => actions[n.kind].tool).filter(Boolean).at(-1) ?? "converter";
    const forks = nodes.filter(n => n.kind !== "input" && snapshot.edges.filter(e => e.from === n.id).length > 1);
    for (const [i, path] of inputs.entries()) {
      const target = targets[i];
      if (target && approved) target.watch = approved.trees;
      const skipped = terminal.kind === "skip" && !estimate;
      items.push({ path, target: target?.target ?? "Skip", branch, skipped, estimate: estimate || undefined });
      if (skipped || watch?.sample) continue;
      const sources = stamps.filter(s => s.path === path || dependencies.includes(s.path));
      const sharedSteps = forks.map(n => key(path, n));
      specs.push({ label, branch, path, dependencies, sources, target: target?.target ?? "Skip", tool, sharedSteps,
        settings: { steps, route, ...resources, target, sources } satisfies Plan, execute, output });
    }
  }
  const order = (a: {path: string}, b: {path: string}) => files.indexOf(a.path) - files.indexOf(b.path);
  specs.sort(order);
  items.sort(order);
  const preview = { graph: snapshot, items, brands: structuredClone(brands), fonts };
  // Example filenames never represent an executable approval.
  if (watch?.sample) return preview;
  const fingerprint = JSON.stringify([snapshot, files, items, brands]);
  previews.set(preview, { specs, current: () => fingerprint === JSON.stringify([graph, [...new Set(paths)], items, brands])
    && fingerprint === JSON.stringify([preview.graph, files, preview.items, preview.brands]) });
  return preview;
}

export function runWorkflow(preview: RunPreview, onFailure?: (message: string) => void): string[] {
  const pending = previews.get(preview);
  if (!pending?.current()) throw Error("Preview the workflow again before running.");
  const runs = pending.specs.length ? [submit(pending.specs, {
    settle: (_, outcome) => { if (outcome.error) onFailure?.(outcome.error); },
  }).id] : [];
  previews.delete(preview);
  return runs;
}
