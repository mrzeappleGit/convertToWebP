import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import { SessionProvider } from "../workspace/SessionProvider";
import { useGuard, useWorkStatus } from "../workspace/session";
import { Queue } from "../automation/Queue.tsx";
import { cancelAll, cancelRun, enqueueBatch, getQueue, pauseQueue, retryFailed, type JobSpec } from "../automation/queue";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const stamps = new Map<string, string>();
const run = (path: string, execute: JobSpec["execute"], branch?: string): JobSpec => ({
  label: "Batch", path, branch, target: path + ".png", settings: { format: "png" }, execute,
});
const idle = () => waitFor(() => expect(getQueue().pending).toBe(0));
const delay = () => {
  let release!: () => void;
  const wait = new Promise<void>(ok => { release = ok; });
  return { wait, release };
};

beforeEach(() => {
  stamps.clear();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "queue_sources") return (args!.paths as string[]).map(path =>
      ({ Ok: { path, identity: stamps.get(path) ?? "original", size: "10", modified: "100" } }));
    if (command === "queue_begin") for (const source of args!.sources as { path: string; identity: string }[]) {
      if ((stamps.get(source.path) ?? "original") !== source.identity) throw Error("Source changed: " + source.path + ". Start a fresh run.");
    }
  });
});
afterEach(async () => { await cancelAll(); pauseQueue(false); });

describe("JobQueue · Session queue and safe manual exports", () => {
  it("serializes across runs and pauses between folder entries with frozen settings", async () => {
    const first = delay();
    let active = 0, maxActiveHeavyJobs = 0;
    const seen: string[] = [];
    const execute: JobSpec["execute"] = async ({ path }, settings) => {
      maxActiveHeavyJobs = Math.max(maxActiveHeavyJobs, ++active);
      seen.push(path + settings.format);
      await first.wait;
      active--;
    };
    const next = run("b", execute);
    enqueueBatch([run("a", execute), next]);
    next.settings.format = "jpeg";
    enqueueBatch([run("c", execute)]);
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));
    pauseQueue(true);
    first.release();
    await waitFor(() => expect(getQueue().pending).toBe(2));
    expect(seen).toEqual(["apng"]);
    pauseQueue(false);
    await idle();
    expect(seen).toEqual(["apng", "bpng", "cpng"]);
    expect(maxActiveHeavyJobs).toBe(1);
  });

  it("accepts 500 files, rejects 501 atomically and counts join inputs only once per run", async () => {
    pauseQueue(true);
    const batch = Array.from({ length: 501 }, (_, i) => run(String(i), async () => {}));
    expect(() => enqueueBatch(batch)).toThrow(/500.*split/i);
    expect(getQueue().pending).toBe(0);
    const id = enqueueBatch(batch.slice(0, 500));
    expect(getQueue().pending).toBe(500);
    await cancelRun(id);
    const join = { ...batch[0], dependencies: ["1", "2"] };
    enqueueBatch([join, { ...join, branch: "B" }]);
    expect(getQueue().pending).toBe(3);
  });

  it("preserves published branches, retries only failures and blocks a changed dependency", async () => {
    const seen: string[] = [];
    let fail = true;
    const id = enqueueBatch(["one", "two", "three"].map(branch => ({
      ...run("clip", async () => {
        seen.push(branch);
        if (branch !== "one" && fail) throw Error("disk full");
      }, branch), dependencies: branch === "two" ? ["end"] : [],
    })));
    await idle();
    expect(seen).toEqual(["one", "two", "three"]);
    stamps.set("end", "replaced");
    fail = false;
    await retryFailed(id);
    await idle();
    expect(seen).toEqual(["one", "two", "three", "three"]);
    await expect(retryFailed(id)).rejects.toThrow();
  });

  it("never starts a changed file from a paused batch and leaves other files runnable", async () => {
    const seen: string[] = [];
    pauseQueue(true);
    enqueueBatch(["item1", "item2"].map(path => run(path, async () => { seen.push(path); })));
    stamps.set("item1", "edited");
    pauseQueue(false);
    await idle();
    expect(seen).toEqual(["item2"]);
  });

  it("blocks retry when an input changed at retry submission and was restored before resume", async () => {
    let attempts = 0;
    const id = enqueueBatch([run("artwork", async () => {
      attempts++;
      throw Error("disk full");
    })]);
    await idle();
    pauseQueue(true);
    stamps.set("artwork", "new");
    const retry = await retryFailed(id);
    stamps.clear();
    pauseQueue(false);
    await idle();
    expect(attempts).toBe(1);
    await expect(retryFailed(retry)).rejects.toThrow();
  });

  it("invalidates other failed and pending branches even if the changed source returns", async () => {
    const seen: string[] = [];
    const id = enqueueBatch([
      run("image", async () => { throw Error("disk full"); }, "a"),
      run("image", async () => { throw Error("Source changed: image. Start a fresh run."); }, "b"),
      run("image", async () => { seen.push("c"); }, "c"),
      run("other", async () => { seen.push("d"); }, "d"),
    ]);
    await idle();
    expect(seen).toEqual(["d"]);
    await expect(retryFailed(id)).rejects.toThrow();
  });

  it("resumes a workflow only at its checkpoint and cancels a parked branch", async () => {
    const seen: string[] = [];
    const branch = run("file", async ({ checkpoint }) => {
      seen.push("first");
      pauseQueue(true);
      await checkpoint();
      seen.push("second");
    });
    enqueueBatch([branch]);
    await waitFor(() => expect(seen).toEqual(["first"]));
    pauseQueue(false);
    await idle();
    const id = enqueueBatch([branch]);
    await waitFor(() => expect(seen).toEqual(["first", "second", "first"]));
    await cancelRun(id);
    expect(seen).toEqual(["first", "second", "first"]);
  });

  it("waits for active cleanup, skips pending jobs and ignores late progress", async () => {
    const cleanup = delay();
    const seen: string[] = [];
    let late!: () => void;
    const id = enqueueBatch(["file1", "file2"].map(path => run(path, async ({ signal, progress }) => {
      seen.push(path);
      late = () => progress(0.99);
      await cleanup.wait;
      signal.throwIfAborted();
    })));
    await waitFor(() => expect(seen).toEqual(["file1"]));
    const cancel = cancelRun(id);
    expect(getQueue().pending).toBe(1);
    cleanup.release();
    await cancel;
    late();
    expect(getQueue().pending).toBe(0);
    expect(seen).toEqual(["file1"]);
    expect(getQueue().runs.find(r => r.id === id)?.jobs[0].progress).toBe(0);
  });

  it.each(["quit", "install"] as const)("protects paused work before dirty tabs on %s", async action => {
    let accepted: boolean | undefined;
    function Guard() {
      const guard = useGuard();
      useWorkStatus("Brand Kits", false, true);
      return <button onClick={() => void guard(action).then(ok => { accepted = ok; })}>Exit</button>;
    }
    pauseQueue(true);
    enqueueBatch([run("job", async () => {})]);
    render(<SessionProvider><Guard /><Queue /></SessionProvider>);
    expect(screen.getByText(/1 \/ 500 files pending/)).toBeVisible();
    fireEvent.click(screen.getByText("Exit"));
    expect(screen.getByText("Queue has pending work")).toBeVisible();
    fireEvent.click(screen.getByText("Stay here"));
    await waitFor(() => expect(accepted).toBe(false));
    expect(getQueue().pending).toBe(1);
    fireEvent.click(screen.getByText("Exit"));
    await act(async () => { fireEvent.click(screen.getByText("Cancel jobs and continue")); });
    expect(await screen.findByText("Discard unsaved changes?")).toBeVisible();
    expect(getQueue().pending).toBe(0);
    fireEvent.click(screen.getByText("Discard and " + action));
    await waitFor(() => expect(accepted).toBe(true));
  });
});
