import { invoke } from "../invoke";
import type { Graph } from "./graph";
import type { Options } from "./options";
import type { Resources, RunPreview } from "./runner";
import { getQueue, pendingLimit, subscribeQueue, type SourceStamp } from "./queue";

export type WatchDraft = { id?: string; workflow: string; input: string; types: string[] };
type Approval = Resources & { name: string; graph: Graph; input: string; types: string[]; trees: Options };
export type WatchPreview = Approval & { id: string; count: number; items: RunPreview["items"] };
type Arrival = { stamp: SourceStamp; replacement: boolean };
type Skip = { stamp: SourceStamp; reason: string };
type Watch = Approval & { id: string; paused: boolean; reason: string; skips: Skip[] };
type Session = {
  watch: Watch; token: string; timer?: number; lastCheck: number; unsubscribe?: () => void;
  pending: Set<SourceStamp>; submitting?: boolean; scan?: Promise<Arrival[]>;
};

const approvals = new WeakMap<WatchPreview, string>();
const sessions = new Map<string, Session>();
const pausing = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let generation = 0;
let watches: Watch[] = [];
export const getWatches = () => watches;
export function subscribeWatches(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(watch: Watch, remove = false) {
  watches = watches.filter(w => w.id !== watch.id);
  if (!remove) watches.push(watch);
  listeners.forEach(listener => listener());
}

function folders(graph: Graph) {
  return [...new Set(graph.nodes.flatMap(n => n.kind === "export" ? [n.settings.folder] : []))];
}
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const full = "Queue full. Wait for queued files to finish, then resume.";
function capacity() {
  if (getQueue().pending >= pendingLimit) throw Error(full);
}

async function assets(watch: Approval) {
  if (!watch.brands.length && !watch.fonts.length) return;
  const { checkBrand, readFont } = await import("./brand");
  for (const kit of watch.brands) await checkBrand(kit);
  for (const font of watch.fonts) await readFont(font.name, font.hash);
}

async function examples(graph: Graph, types: string[], name: string, resources?: Resources) {
  const { previewRun } = await import("./runner");
  // Synthetic paths let an empty watch show real naming and route estimates.
  const preview = await previewRun(graph, types.map(ext => "Example." + ext), name, { sample: true, resources });
  if (!preview.items.some(item => item.target !== "Skip")) throw Error("Choose types that reach an export.");
  return preview;
}

export async function previewWatch(draft: WatchDraft): Promise<WatchPreview> {
  const { listWorkflows, validate } = await import("./graph");
  const workflow = (await listWorkflows()).find(item => item.graph.id === draft.workflow);
  if (!workflow) throw Error("Choose a saved workflow.");
  const { name, graph } = workflow;
  const issues = validate(graph);
  if (issues.length) throw Error(issues.map(issue => issue.message).join(" "));
  const input = draft.input.trim();
  const id = draft.id || crypto.randomUUID();
  const types = [...new Set(draft.types.map(ext => ext.trim().toLowerCase().replace(/^\./, "")))];
  if (!input || !types.length || types.some(ext => !/^[a-z0-9]+$/.test(ext)))
    throw Error("Choose a source folder and comma-separated file types.");
  const { trees, count } = await invoke<{ trees: Options; count: number }>("watch_prepare",
    { id, input, outputs: folders(graph), types });
  const { brands, fonts, items } = await examples(graph, types, name);
  const preview = { id, name, graph, brands, fonts, input, types, trees, count, items };
  approvals.set(preview, JSON.stringify(preview));
  return preview;
}

async function persist(watch: Watch) {
  const { saveRecord } = await import("./library");
  const { id, name, graph, types, input, brands, fonts, trees, paused } = watch;
  // File events, error details and job paths are session-only.
  await saveRecord("watches", id, 1, { name, graph, types, input, brands, fonts, trees, paused });
}

function current(session: Session) {
  return sessions.get(session.watch.id) === session;
}
async function stop(session: Session) {
  const { watch: { id }, token } = session;
  if (current(session)) sessions.delete(id);
  window.clearTimeout(session.timer);
  session.unsubscribe?.();
  await invoke("watch_stop", { id, session: token });
}

async function pause(watch: Watch, reason: string) {
  const epoch = generation;
  const session = sessions.get(watch.id);
  const scan = session?.scan;
  const interrupted = (stamps: SourceStamp[]) => {
    const paths = new Set(stamps.map(s => s.path));
    return [...stamps.map(stamp => ({ stamp, reason })), ...watch.skips.filter(s => !paths.has(s.stamp.path))];
  };
  const paused = { ...watch, paused: true, reason, skips: interrupted([...session?.pending ?? []]) };
  const saving = (async () => {
    if (session) await stop(session);
    // A poll already in flight can return its consumed names after stop.
    if (scan) {
      const arrivals = await scan.catch(() => []);
      paused.skips = interrupted(arrivals.map(event => event.stamp));
      if (epoch === generation) update(paused);
    }
    await persist(paused);
  })();
  pausing.set(watch.id, saving);
  update(paused);
  try { await saving; }
  catch (error) {
    if (epoch === generation)
      update({ ...paused, reason: reason + " Could not save pause for next launch. " + message(error) });
    throw error;
  } finally { pausing.delete(watch.id); }
}

function failed(session: Session, error: unknown) {
  if (current(session)) void pause(session.watch, message(error)).catch(() => {});
}

function skip(session: Session, stamp: SourceStamp, reason: string) {
  const watch = session.watch;
  watch.skips = [{ stamp, reason }, ...watch.skips.filter(s => s.stamp.path !== stamp.path)];
  update(watch);
}

async function enqueue(session: Session, stamp: SourceStamp) {
  capacity();
  const { watch } = session;
  const { previewRun, runWorkflow } = await import("./runner");
  const preview = await previewRun(watch.graph, [stamp.path], "Watch · " + watch.name, {
    sample: false, trees: watch.trees, brands: watch.brands, fonts: watch.fonts, stamp,
  });
  if (!current(session)) return;
  // submit() notifies capacity listeners synchronously. Finish accounting
  // for this arrival before pausing on its own successful submission.
  session.submitting = true;
  let runs: string[];
  try { runs = runWorkflow(preview, error => failed(session, "Check the failed job in Queue. " + error)); }
  finally { session.submitting = false; }
  session.pending.delete(stamp);
  if (!current(session)) return;
  if (!runs.length) skip(session, stamp, "Skipped by workflow");
  else if (watch.skips.some(item => item.stamp.path === stamp.path)) {
    watch.skips = watch.skips.filter(item => item.stamp.path !== stamp.path);
    update(watch);
  }
  if (getQueue().pending >= pendingLimit) failed(session, full);
}

async function poll(session: Session) {
  const { watch, token } = session;
  try {
    capacity();
    session.scan = invoke<Arrival[]>("watch_poll", { id: watch.id, session: token });
    const arrivals = await session.scan;
    session.scan = undefined;
    if (!current(session)) return;
    // Native polling has already consumed these names. Preserve each
    // unsubmitted stamp for explicit approval if any async step is interrupted.
    for (const event of arrivals) {
      if (event.replacement) skip(session, event.stamp, "Name already seen");
      else session.pending.add(event.stamp);
    }
    if (arrivals.length || Date.now() - session.lastCheck > 15000) {
      await assets(watch);
      session.lastCheck = Date.now();
    }
    for (const { stamp, replacement } of arrivals) {
      if (!current(session)) return;
      if (!replacement) await enqueue(session, stamp);
    }
    capacity();
    if (current(session)) schedule(session);
  } catch (error) { failed(session, error); }
}
function schedule(session: Session) {
  session.timer = window.setTimeout(() => void poll(session), 1000);
}

async function activate(watch: Watch, startup = false) {
  const epoch = generation;
  await pausing.get(watch.id);
  capacity();
  await assets(watch);
  const { id, graph, input, types, trees } = watch;
  // Only a user action or a new arrival may probe the models and media tools.
  if (!startup) await examples(graph, types, watch.name, watch);
  if (epoch !== generation) return;
  const old = sessions.get(id);
  const session: Session = { watch, token: crypto.randomUUID(), lastCheck: Date.now(), pending: new Set() };
  await invoke("watch_prepare", { id, session: session.token, input, outputs: folders(graph), types, approved: trees });
  if (old) await stop(old);
  try {
    if (!startup && epoch === generation) await persist(watch);
    if (epoch !== generation) return await stop(session);
    sessions.set(id, session);
    session.unsubscribe = subscribeQueue(() => {
      if (!session.submitting && getQueue().pending >= pendingLimit) failed(session, full);
    });
    update(watch);
    schedule(session);
  } catch (error) {
    await stop(session);
    if (old && epoch === generation) update({ ...old.watch, paused: true, reason: message(error) });
    throw error;
  }
}

export async function enableWatch(preview: WatchPreview): Promise<string> {
  if (approvals.get(preview) !== JSON.stringify(preview)) throw Error("Preview the watch again.");
  approvals.delete(preview);
  const { id, name, input, types, graph, brands, fonts, trees } = structuredClone(preview);
  await activate({ id, name, input, types, graph, brands, fonts, trees, paused: false, reason: "", skips: [] });
  return id;
}

export async function pauseWatch(id: string, paused: boolean): Promise<void> {
  if (!paused) await pausing.get(id);
  const watch = watches.find(w => w.id === id);
  if (!watch) throw Error("Watch unavailable.");
  if (paused) return pause(watch, "Paused by you.");
  await activate({ ...watch, paused: false, reason: "" });
}

export async function disableWatch(id: string) {
  const watch = watches.find(w => w.id === id);
  if (!watch) return;
  if (!watch.paused) await pause(watch, "Paused by you.");
  else await pausing.get(id);
  const { deleteRecord } = await import("./library");
  await deleteRecord("watches", id);
  update(watch, true);
}

export async function runReplacement(id: string, stamp: SourceStamp) {
  const session = sessions.get(id);
  if (!session || !session.watch.skips.some(s => s.stamp === stamp)) throw Error("Resume and choose a current replacement.");
  try {
    await assets(session.watch);
    await enqueue(session, stamp);
  } catch (error) { failed(session, error); throw error; }
}

export async function startWatches() {
  const epoch = ++generation;
  const { listRecords } = await import("./library");
  const records = await listRecords("watches");
  if (!records.length || generation !== epoch) return;
  const { validate } = await import("./graph");
  for (const { id, value } of records) {
    if (epoch !== generation) return;
    const saved = value as Approval & { paused: boolean };
    if (Object.keys(saved).length !== 8 || typeof saved.paused !== "boolean" || typeof saved.input !== "string" ||
      !Array.isArray(saved.types) || !saved.types.every(t => typeof t === "string") || !saved.trees ||
      !Array.isArray(saved.brands) || !Array.isArray(saved.fonts) || validate(saved.graph).length) continue;
    const watch: Watch = { ...saved, id, reason: saved.paused ? "Paused. Resume to recheck this watch." : "", skips: [] };
    if (watch.paused) update(watch);
    else {
      try { await activate(watch, true); }
      catch (error) {
        if (epoch === generation) await pause(watch, message(error)).catch(() => {});
      }
    }
  }
}

export async function stopWatches() {
  generation++;
  watches = [];
  await Promise.all([...sessions.values()].map(stop));
}
