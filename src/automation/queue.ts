import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import type { Options } from "./options";

export type SourceStamp = { path: string; identity: string; size: string; modified: string };
type StampResult = { Ok: SourceStamp } | { Err: string };
export type JobContext = {
  job: string; path: string; target: string; signal: AbortSignal;
  progress(value: number): void;
  /** Await before each additional operation in a multi-step branch. */
  checkpoint(): Promise<void>;
};
export type JobSpec = {
  label: string; path: string; dependencies?: string[]; target: string;
  branch?: string; tool?: ToolId; settings: Options;
  /** Optional pre-approved stamps, e.g. at workflow preview or editor load. */
  sources?: SourceStamp[];
  /** Pass the job ID through runCreative or document IPC. Never capture an editor in this callback. */
  execute(context: JobContext, settings: Options): Promise<unknown>;
  /** Masks and transcripts require the originating editor's replace guard. */
  editorOnly?: boolean;
  output?(value: unknown): string | undefined;
};

export type Outcome = { value?: unknown; error?: string; canceled?: boolean; skipped?: boolean };
type Observer = {
  progress?(index: number, fraction: number, job: string): void;
  settle?(index: number, outcome: Outcome): void;
};
type State = "Pending" | "Running" | "Canceling" | "Canceled" | "Failed" | "Completed";
type Entry = Pick<JobSpec, "path" | "target" | "branch" | "tool" | "editorOnly"> & {
  id: string; paths: string[]; progress: number; state: State; output?: string; error?: string;
  spec?: JobSpec; retried?: boolean;
};
type Run = { id: string; lineage: string; label: string; jobs: Entry[] };
type Work = {
  run: Run; controller: AbortController; capture: Promise<void>;
  observer: Observer; results: Outcome[]; done: Promise<Outcome[]>; resolve: (results: Outcome[]) => void;
};

export const pendingLimit = 500;
const runs: Run[] = [];
const work = new Map<string, Work>();
const listeners = new Set<() => void>();
let snapshot = { paused: false, pending: 0, runs: [] as readonly Run[] };
let draining = false, closing = false;

export const getQueue = () => snapshot;
export function subscribeQueue(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function pending(entry: Entry) {
  return entry.state === "Pending" || entry.state === "Running" || entry.state === "Canceling";
}
function changed(paused = snapshot.paused) {
  let count = 0;
  for (const { run } of work.values()) count += new Set(run.jobs.filter(pending).flatMap(j => j.paths)).size;
  snapshot = { paused, pending: count, runs: [...runs] };
  listeners.forEach(listener => listener());
}

export async function captureSources(paths: string[]) {
  const results = await invoke<StampResult[]>("queue_sources", { paths });
  if (results?.length !== paths.length) throw Error("Could not inspect queued sources. Start a fresh run.");
  return results;
}

async function capture(entries: Entry[]) {
  const paths = [...new Set(entries.flatMap(e => e.paths))];
  const results = await captureSources(paths).catch(error => paths.map(() => ({ Err: String(error) })));
  const byPath = new Map(paths.map((path, i) => [path, results[i]]));
  for (const entry of entries) {
    if (!entry.spec) continue;
    const expected = entry.spec.sources;
    const sources: SourceStamp[] = [];
    for (const path of entry.paths) {
      const result = byPath.get(path)!;
      if ("Err" in result) { entry.error = result.Err; break; }
      // A retry, editor, or watch can pin revisions earlier than this submission.
      // Check them here even when the queue is paused, and again in native queue_begin.
      if (expected) {
        const approved = expected.filter(s => s.path === path);
        if (!approved.length || approved.some(s => s.identity !== result.Ok.identity
          || s.size !== result.Ok.size || s.modified !== result.Ok.modified)) {
          entry.error = "Source changed: " + path + ". Start a fresh run.";
          break;
        }
      }
      sources.push(result.Ok);
    }
    entry.spec.sources = sources;
  }
}

/** Reserve a whole submission synchronously, even while another batch is being stamped.
 * The promise and observers belong to this attempt only. Retries never update stale tabs.
 */
export function submit(jobs: JobSpec[], observer: Observer = {}, signal?: AbortSignal, lineage?: string) {
  if (closing) throw Error("CipherLoom is closing. Try again when the dialog closes.");
  signal?.throwIfAborted();
  if (!jobs.length) throw Error("Choose at least one input.");
  const paths = jobs.map(job => [...new Set([job.path, ...job.dependencies ?? []])]);
  if (new Set(paths.flat()).size + snapshot.pending > pendingLimit) {
    throw Error("The queue holds 500 pending files. Split this batch or wait for other jobs to finish.");
  }
  const entries = jobs.map((job, i): Entry => {
    const { path, target, branch, tool, editorOnly } = job;
    return { id: "q-" + crypto.randomUUID(), path, paths: paths[i], target, branch, tool, editorOnly,
      state: "Pending", progress: 0, spec: { ...job, settings: structuredClone(job.settings),
        dependencies: paths[i].slice(1), sources: structuredClone(job.sources) } };
  });
  const id = crypto.randomUUID();
  const run = { id, lineage: lineage ?? id, label: jobs[0].label, jobs: entries };
  let resolve!: Work["resolve"];
  const done = new Promise<Outcome[]>(ok => { resolve = ok; });
  const item: Work = { run, controller: new AbortController(), observer, results: [], done, resolve, capture: capture(entries) };
  const abort = () => { void cancelRun(run.id); };
  signal?.addEventListener("abort", abort, { once: true });
  void done.then(() => signal?.removeEventListener("abort", abort));
  work.set(run.id, item);
  runs.unshift(run);
  changed();
  void drain();
  return { id: run.id, done };
}

export function enqueue(job: JobSpec): string { return enqueueBatch([job]); }
export function enqueueBatch(jobs: JobSpec[]): string { return submit(jobs).id; }

// Changing a source permanently invalidates the remaining work for that source,
// even if the old file returns while paused. Other branches retain their stamps.
function invalidate(run: Run, entry: Entry, error: string) {
  const path = entry.paths.find(path => error.endsWith(": " + path + ". Start a fresh run."));
  const invalid = path ? [path] : entry.paths;
  for (const related of runs) {
    if (related.lineage !== run.lineage) continue;
    for (const job of related.jobs) {
      if (!job.spec || !invalid.some(source => job.paths.includes(source))) continue;
      if (job.state === "Failed") job.spec = undefined;
      if (job.state === "Pending" || job.state === "Failed") job.error = error;
    }
  }
}

function finish(item: Work, entry: Entry, index: number, result: Outcome, notify = true) {
  entry.state = result.canceled ? "Canceled" : result.error ? "Failed" : "Completed";
  entry.error = result.error;
  if (entry.state === "Completed") entry.progress = 1;
  if (result.error?.endsWith("Start a fresh run.")) invalidate(item.run, entry, result.error);
  // Retain executable settings only for recoverable failures. Drop media and editor callbacks.
  if (!result.error || result.canceled || entry.editorOnly || !entry.spec?.sources?.length
    || /start a fresh run/i.test(result.error)) entry.spec = undefined;
  item.results[index] = result;
  item.observer.settle?.(index, result);
  if (!item.run.jobs.some(pending)) {
    work.delete(item.run.id);
    item.resolve(item.results);
  }
  if (notify) changed();
}

async function checkpoint(signal: AbortSignal) {
  signal.throwIfAborted();
  if (snapshot.paused) await new Promise<void>(resolve => {
    function resume() {
      if (snapshot.paused && !signal.aborted) return;
      unsubscribe();
      signal.removeEventListener("abort", resume);
      resolve();
    }
    const unsubscribe = subscribeQueue(resume);
    signal.addEventListener("abort", resume);
  });
  signal.throwIfAborted();
}

async function perform(item: Work, entry: Entry, index: number) {
  const { signal } = item.controller;
  const { spec, id: job, path, target } = entry;
  const progress = (value: number) => {
    if (entry.state !== "Running" || signal.aborted) return;
    entry.progress = Math.min(1, Math.max(0, value));
    item.observer.progress?.(index, entry.progress, job);
    changed();
  };
  entry.state = "Running";
  progress(0);
  let begun = false;
  const cancel = () => { void invoke("cancel_job", { job }).catch(console.error); };
  signal.addEventListener("abort", cancel, { once: true });
  let outcome: Outcome;
  try {
    if (entry.error) throw Error(entry.error.endsWith("Start a fresh run.") ? entry.error : entry.error + " Start a fresh run.");
    if (!spec) throw Error("Queue step expired.");
    const { sources } = spec;
    if (!sources || sources.length !== entry.paths.length || entry.paths.some(p => !sources.some(s => s.path === p))) {
      throw Error("Missing source identity. Start a fresh run.");
    }
    await invoke("queue_begin", { job, sources });
    begun = true;
    signal.throwIfAborted();
    const value = await spec.execute({ job, path, target, signal, progress, checkpoint: () => checkpoint(signal) },
      structuredClone(spec.settings));
    // A native publish that won the cancellation race remains successful.
    if (spec.editorOnly) signal.throwIfAborted();
    entry.output = spec.output?.(value);
    outcome = { value };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outcome = signal.aborted ? { canceled: true } : { error: message || "Failed" };
  } finally {
    signal.removeEventListener("abort", cancel);
    if (begun) await invoke("queue_end", { job }).catch(console.error);
  }
  finish(item, entry, index, outcome);
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (!snapshot.paused && work.size) {
      const item = work.values().next().value!;
      await item.capture;
      if (snapshot.paused || item.controller.signal.aborted) continue;
      const index = item.run.jobs.findIndex(job => job.state === "Pending");
      if (index >= 0) await perform(item, item.run.jobs[index], index);
    }
  } finally { draining = false; }
}

export function pauseQueue(paused: boolean): void {
  changed(paused);
  if (!paused) void drain();
}

export async function cancelRun(id: string): Promise<void> {
  const item = work.get(id);
  if (!item) return;
  item.controller.abort();
  item.run.jobs.forEach((job, index) => {
    if (job.state === "Running") job.state = "Canceling";
    if (job.state === "Pending") finish(item, job, index, { canceled: true, skipped: true }, false);
  });
  changed();
  await item.done;
}

export async function cancelAll() {
  await Promise.all([...work.keys()].map(cancelRun));
}

/** Hold arrivals, including watches, until the ordinary dirty/install guards have settled. */
export function holdQueue(value: boolean) { closing = value; }

export async function retryFailed(id: string, branchId?: string): Promise<string> {
  const run = runs.find(r => r.id === id);
  const failed = run?.jobs.filter(j => j.state === "Failed" && j.spec && !j.retried && (!branchId || j.id === branchId));
  if (!failed?.length) throw Error("No retryable jobs. Start a fresh run.");
  const next = submit(failed.map(j => j.spec!), {}, undefined, run!.lineage).id;
  for (const job of failed) { job.retried = true; job.spec = undefined; }
  changed();
  return next;
}
