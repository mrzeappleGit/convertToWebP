import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import type { Options } from "./options";

export type SourceStamp = { path: string; identity: string; size: string; modified: string };
type StampResult = { Ok: SourceStamp } | { Err: string };
type SharedStep = { remaining: number; value?: unknown; release?(): Promise<void> };
export type JobContext = {
  job: string; path: string; target: string; signal: AbortSignal;
  progress(value: number): void;
  /** Await before each additional operation in a multi-step branch. */
  checkpoint(): Promise<void>;
  shared?: Map<string, SharedStep>;
  skip?(): void;
  report?(note: string): void;
};
export type JobSpec = {
  label: string; path: string; dependencies?: string[]; target: string;
  branch?: string; tool?: ToolId; settings: Options;
  /** Stable dependency keys, counted per attempt, including failed-only retries. */
  sharedSteps?: string[];
  /** Optional pre-approved stamps, e.g. at workflow preview or editor load. */
  sources?: SourceStamp[];
  /** Pass the job ID through runCreative or document IPC. Never capture an editor in this callback. */
  execute(context: JobContext, settings: Options): Promise<unknown>;
  /** Retry through the originating editor without retaining its mask or delivering a stale result. */
  editorOnly?: boolean;
  output?(value: unknown): string | undefined;
};

export type Outcome = { value?: unknown; error?: string; canceled?: boolean; skipped?: boolean };
type Observer = {
  progress?(index: number, fraction: number, job: string): void;
  settle?(index: number, outcome: Outcome): void;
};
type State = "Pending" | "Running" | "Canceling" | "Canceled" | "Failed" | "Completed" | "Skipped";
type Entry = Pick<JobSpec, "path" | "target" | "branch" | "tool" | "editorOnly"> & {
  id: string; paths: string[]; progress: number; state: State; output?: string; error?: string;
  spec?: JobSpec; retried?: boolean; stop?: AbortController; note?: string;
};
type Lineage = { capture?: Promise<void> };
type Run = { id: string; lineage: Lineage; label: string; jobs: Entry[] };
type Work = {
  run: Run; controller: AbortController;
  shared: Map<string, SharedStep>; cleanup: Promise<void>[];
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

async function capture(run: Run) {
  const entries = run.jobs;
  // Keep just the pinned stamps across the IPC wait. Even a canceled retry may
  // discover a changed source shared with the original paused run.
  const pinned = entries.map(entry => entry.spec?.sources);
  const paths = [...new Set(entries.flatMap(e => e.paths))];
  const results = await captureSources(paths).catch(error => paths.map(() => ({ Err: String(error) })));
  const byPath = new Map(paths.map((path, i) => [path, results[i]]));
  const failures = new Map<string, string>();
  for (const [i, entry] of entries.entries()) {
    const expected = pinned[i];
    const sources: SourceStamp[] = [];
    for (const path of entry.paths) {
      const result = byPath.get(path)!;
      if ("Err" in result) {
        failures.set(path, result.Err.endsWith("Start a fresh run.") ? result.Err : result.Err + " Start a fresh run.");
        continue;
      }
      // A retry, editor, or watch can pin revisions earlier than this submission.
      // Check them here even when the queue is paused, and again in native queue_begin.
      if (expected) {
        const approved = expected.filter(s => s.path === path);
        if (!approved.length || approved.some(s => s.identity !== result.Ok.identity
          || s.size !== result.Ok.size || s.modified !== result.Ok.modified)) {
          failures.set(path, "Source changed: " + path + ". Start a fresh run.");
          continue;
        }
      }
      sources.push(result.Ok);
    }
    if (entry.spec) entry.spec.sources = sources;
  }
  for (const [path, error] of failures) invalidate(run, [path], error);
  if (failures.size) changed();
}

/** Reserve a whole submission synchronously, even while another batch is being stamped.
 * The promise and observers belong to this attempt only. Retries never update stale tabs.
 */
export function submit(jobs: JobSpec[], observer: Observer = {}, signal?: AbortSignal, lineage?: Lineage) {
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
  const run: Run = { id, lineage: lineage ?? {}, label: jobs[0].label, jobs: entries };
  // A resumed sibling must not start before a concurrent retry's stamp check completes.
  run.lineage.capture = Promise.all([run.lineage.capture, capture(run)]).then(() => {});
  let resolve!: Work["resolve"];
  const done = new Promise<Outcome[]>(ok => { resolve = ok; });
  const shared = new Map<string, SharedStep>();
  for (const job of jobs) for (const key of job.sharedSteps ?? []) {
    shared.set(key, { remaining: (shared.get(key)?.remaining ?? 0) + 1 });
  }
  const item: Work = { run, controller: new AbortController(), observer, results: [], done, resolve, shared, cleanup: [] };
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
function invalidate(run: Run, invalid: string[], error: string) {
  for (const related of runs) {
    if (related.lineage !== run.lineage) continue;
    for (const job of related.jobs) {
      if (!job.spec || !invalid.some(source => job.paths.includes(source))) continue;
      if (job.state === "Failed") job.spec = undefined;
      if (job.state === "Pending" || job.state === "Failed" || job.state === "Running") {
        job.error = error;
        job.stop?.abort();
      }
    }
  }
}

function finish(item: Work, entry: Entry, index: number, result: Outcome, notify = true) {
  entry.state = result.canceled ? "Canceled" : result.error ? "Failed" : result.skipped ? "Skipped" : "Completed";
  for (const key of entry.spec?.sharedSteps ?? []) {
    const resource = item.shared.get(key)!;
    if (--resource.remaining === 0) {
      item.shared.delete(key);
      if (resource.release) item.cleanup.push(resource.release().catch(console.error));
    }
  }
  entry.error = result.error;
  if (entry.state === "Completed") entry.progress = 1;
  // Retain executable settings only for recoverable failures. Drop media and editor callbacks.
  if (!result.error || result.canceled || entry.editorOnly || !entry.spec?.sources?.length
    || /start a fresh run/i.test(result.error)) entry.spec = undefined;
  item.results[index] = result;
  item.observer.settle?.(index, result);
  if (!item.run.jobs.some(pending)) {
    work.delete(item.run.id);
    void Promise.all(item.cleanup).then(() => item.resolve(item.results));
  }
  if (notify) changed();
}

// A metadata check may finish after cancellation. It must still invalidate
// affected siblings, but it has no worker staging for the canceled job to clean.
async function waitForCapture(signal: AbortSignal, capture?: Promise<void>) {
  if (!capture || signal.aborted) return;
  let wake!: () => void;
  const canceled = new Promise<void>(resolve => { wake = resolve; });
  signal.addEventListener("abort", wake, { once: true });
  try { await Promise.race([capture, canceled]); }
  finally { signal.removeEventListener("abort", wake); }
}

async function checkpoint(signal: AbortSignal, lineage: Lineage) {
  for (;;) {
    signal.throwIfAborted();
    if (snapshot.paused) {
      await new Promise<void>(resolve => {
        function resume() {
          if (snapshot.paused && !signal.aborted) return;
          unsubscribe();
          signal.removeEventListener("abort", resume);
          resolve();
        }
        const unsubscribe = subscribeQueue(resume);
        signal.addEventListener("abort", resume);
      });
      continue;
    }
    const current = lineage.capture;
    await waitForCapture(signal, current);
    signal.throwIfAborted();
    if (!snapshot.paused && current === lineage.capture) return;
  }
}

async function perform(item: Work, entry: Entry, index: number) {
  const stop = new AbortController();
  entry.stop = stop;
  const signal = AbortSignal.any([item.controller.signal, stop.signal]);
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
    await checkpoint(signal, item.run.lineage);
    signal.throwIfAborted();
    let skipped = false;
    const value = await spec.execute({ job, path, target, signal, progress, shared: item.shared, skip: () => { skipped = true; },
      report: note => { entry.note = note; }, checkpoint: () => checkpoint(signal, item.run.lineage) },
      structuredClone(spec.settings));
    entry.output = spec.output?.(value);
    outcome = skipped ? { skipped } : { value };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!entry.error && message.endsWith("Start a fresh run.")) {
      const path = entry.paths.find(path => message.endsWith(": " + path + ". Start a fresh run."));
      invalidate(item.run, path ? [path] : entry.paths, message);
    }
    outcome = item.controller.signal.aborted ? { canceled: true } : { error: entry.error || message || "Failed" };
  } finally {
    entry.stop = undefined;
    signal.removeEventListener("abort", cancel);
    if (begun) await invoke("queue_end", { job }).catch(console.error);
  }
  // Cleanup itself can race cancellation or another attempt's stamp check.
  // Preserve a published path, but never deliver a canceled editor result.
  if (!entry.output) {
    if (entry.error) outcome = { error: entry.error };
    if (entry.editorOnly && item.controller.signal.aborted) outcome = { canceled: true };
  }
  finish(item, entry, index, outcome);
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (!snapshot.paused && work.size) {
      const item = work.values().next().value!;
      const current = item.run.lineage.capture;
      await waitForCapture(item.controller.signal, current);
      if (current !== item.run.lineage.capture || snapshot.paused || item.controller.signal.aborted) continue;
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
  const attempt = work.get(next);
  if (attempt) await waitForCapture(attempt.controller.signal, attempt.run.lineage.capture);
  return next;
}
