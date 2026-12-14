import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "../invoke";
import { createNode } from "../automation/actions";
import { linear } from "../automation/graph";
import { cancelAll, cancelRun, getQueue, pauseQueue, pendingLimit, submit } from "../automation/queue";
import { WatchFolders } from "../automation/WatchFolders";
import { enableWatch, getWatches, pauseWatch, previewWatch, runReplacement, startWatches, stopWatches } from "../automation/watch";
import { SessionProvider } from "../workspace/SessionProvider";
import { queueSources } from "./queueFixture";
import type { LibraryRecord } from "../automation/library";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const input = "C:\\In", folder = "C:\\Out";
const kit = { id: "studio", version: 1, value: { name: "Studio", colors: ["#000000"], fonts: [],
  logo: { path: "C:\\Brand\\logo.png", hash: "a".repeat(43) + "=", width: 48, height: 48 } } };
const graph = linear([createNode("input"), createNode("watermark", { useLogo: true, kitId: "studio" }),
  createNode("export", { folder })]);
const draft = { input, workflow: graph.id, types: ["png"] };
const records = new Map<string, LibraryRecord>();
const event = (name: string, replacement = false) => ({
  stamp: queueSources({ paths: [input + "\\" + name] })[0].Ok, replacement,
});
let events: ReturnType<typeof event>[], changed: boolean, missing: boolean, redirected: boolean;

beforeEach(() => {
  records.clear();
  events = [];
  changed = missing = redirected = false;
  calls.mockReset().mockImplementation(async (cmd, args) => {
    if (cmd === "list_records") return args?.kind === "watches" ? [...records.values()]
      : [{ id: graph.id, version: 1, value: { name: "Studio copy", graph: structuredClone(graph) } }];
    if (cmd === "save_record") records.set(String(args?.id), structuredClone(args) as LibraryRecord);
    if (cmd === "load_record") {
      if (args?.kind === "watches") return records.get(String(args.id));
      if (changed) throw Error("Kit was deleted");
      return structuredClone(kit);
    }
    if (cmd === "delete_record") records.delete(String(args?.id));
    if (cmd === "brand_logo" && !missing) return { ...kit.value.logo, preview: null };
    if (cmd === "watch_prepare") {
      if (redirected) throw Error("Destination changed.");
      return { trees: { input, outputs: [folder] }, count: 1 };
    }
    if (cmd === "watch_poll") return events.splice(0);
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "workflow_targets") return (args?.paths as string[]).map(() =>
      ({ target: folder + "\\example.png", root: folder, number: 1 }));
    if (cmd === "workflow_step") return { output: folder + "\\fresh.png" };
  });
});
afterEach(async () => {
  await stopWatches();
  await cancelAll();
  pauseQueue(false);
  vi.useRealTimers();
});
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const advance = () => vi.advanceTimersByTimeAsync(1100);

describe("Watch Folders", () => {
  it("requires a dry run, discards changed previews and exposes pause, resume, edit and disable", async () => {
    render(<SessionProvider><WatchFolders /></SessionProvider>);
    await screen.findByRole("option", { name: "Studio copy" });
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill("Source folder", input);
    fill("Saved workflow", graph.id);
    fill("File types", "png");
    expect(screen.queryByText("Enable watch")).toBeNull();
    click("Dry run");
    await screen.findByText("Enable watch");
    expect(records.size).toBe(0);
    expect(calls.mock.calls.some(([cmd]) => cmd === "queue_sources")).toBe(false);
    fill("File types", "jpg");
    expect(screen.queryByText("Enable watch")).toBeNull();
    click("Dry run");
    fireEvent.click(await screen.findByText("Enable watch"));
    fireEvent.click(await screen.findByText("Pause"));
    fireEvent.click(await screen.findByText("Resume"));
    await waitFor(() => expect(button("Edit")).toBeEnabled());
    click("Edit");
    click("Dry run");
    fireEvent.click(await screen.findByText("Apply changes"));
    await waitFor(() => expect(button("Disable")).toBeEnabled());
    click("Disable");
    await waitFor(() => expect(records.size).toBe(0));
  });

  it("uses approved settings after library edits, records replacement skips, and re-baselines on resume and launch", async () => {
    vi.useFakeTimers();
    const id = await enableWatch(await previewWatch(draft));
    changed = true;
    events.push(event("fresh.png"), event("old.png", true));
    await advance();
    const enqueuedNames = calls.mock.calls.filter(([cmd, args]) => cmd === "workflow_step" &&
      (args?.step as { kind: string }).kind === "export").map(([, args]) => String(args?.path).split("\\").pop());
    expect(enqueuedNames).toEqual(["fresh.png"]);
    expect(getWatches()[0].skips[0].stamp.path).toContain("old.png");
    expect(JSON.stringify(records.get(id))).not.toContain("old.png");
    await runReplacement(id, getWatches()[0].skips[0].stamp);
    await vi.advanceTimersByTimeAsync(0);
    expect(getWatches()[0].skips).toEqual([]);
    expect(getQueue().runs[0].jobs[0].path).toContain("old.png");
    expect(getQueue().runs[0].jobs[0].state).toBe("Completed");
    expect(calls.mock.calls.find(([cmd]) => cmd === "workflow_step")?.[1]?.target).toHaveProperty("watch");
    await pauseWatch(id, true);
    const polls = () => calls.mock.calls.filter(([cmd]) => cmd === "watch_poll").length;
    const previous = polls();
    await advance();
    expect(polls()).toBe(previous);
    await pauseWatch(id, false);
    await stopWatches();
    await startWatches();
    expect(calls.mock.calls.filter(([cmd, args]) => cmd === "watch_prepare" && args?.session)).toHaveLength(3);
    expect(calls.mock.calls.filter(([cmd]) => cmd === "load_record")).toHaveLength(1);
    expect(getWatches()[0].paused).toBe(false);
  });

  it("restores a pinned model watch without a startup probe and checks on explicit resume", async () => {
    vi.useFakeTimers();
    const id = await enableWatch(await previewWatch(draft));
    await stopWatches();
    const saved = records.get(id)!.value;
    saved.graph = linear([createNode("input"), createNode("background"), createNode("export", { folder })]);
    saved.brands = [];
    calls.mockClear();
    await startWatches();
    await advance();
    expect(getWatches()[0].paused).toBe(false);
    expect(calls.mock.calls.some(([cmd]) => cmd === "model_status")).toBe(false);
    await pauseWatch(id, true);
    await expect(pauseWatch(id, false)).rejects.toThrow(/Background Remover/);
    expect(getWatches()[0].paused).toBe(true);
  });

  it("releases a native baseline that finishes after session shutdown", async () => {
    vi.useFakeTimers();
    await enableWatch(await previewWatch(draft));
    await stopWatches();
    const original = calls.getMockImplementation()!;
    let unblock!: () => void;
    const starting = new Promise<void>(ready => {
      calls.mockImplementation(async (cmd, args) => {
        if (cmd === "watch_prepare") {
          ready();
          await new Promise<void>(resolve => { unblock = resolve; });
        }
        return original(cmd, args);
      });
    });
    const restoring = startWatches();
    await starting;
    await stopWatches();
    unblock();
    await restoring;
    await advance();
    expect(getWatches()).toEqual([]);
    expect(calls.mock.calls.filter(([cmd]) => cmd === "watch_stop")).toHaveLength(2);
    expect(calls.mock.calls.some(([cmd]) => cmd === "watch_poll")).toBe(false);
  });

  it("rejects a redirected destination between preview and enable, and a tampered approval", async () => {
    const preview = await previewWatch(draft);
    redirected = true;
    await expect(enableWatch(preview)).rejects.toThrow(/changed/);
    redirected = false;
    const other = await previewWatch(draft);
    other.graph.nodes.pop();
    await expect(enableWatch(other)).rejects.toThrow(/preview/i);
    expect(records.size).toBe(0);
  });

  it("pauses visibly when a logo disappears or the queue fills", async () => {
    vi.useFakeTimers();
    const id = await enableWatch(await previewWatch(draft));
    missing = true;
    events.push(event("fresh.png"), event("next.png"));
    await advance();
    expect(getWatches()[0]).toMatchObject({ paused: true, reason: expect.stringMatching(/logo/i) });
    expect(getWatches()[0].skips.map(s => s.stamp.path)).toEqual([input + "\\fresh.png", input + "\\next.png"]);
    expect(getWatches()[0].skips.every(s => /logo/i.test(s.reason))).toBe(true);
    missing = false;
    await pauseWatch(id, false);
    await advance();
    expect(getWatches()[0].skips).toHaveLength(2);
    await runReplacement(id, getWatches()[0].skips[0].stamp);
    await vi.advanceTimersByTimeAsync(0);
    expect(getWatches()[0].skips.map(s => s.stamp.path)).toEqual([input + "\\next.png"]);
    pauseQueue(true);
    submit(Array.from({ length: pendingLimit }, (_, index) => ({
      path: String(index), target: "out", tool: "converter", label: "batch", settings: {}, execute: async () => {},
    })));
    expect(getWatches()[0]).toMatchObject({ paused: true, reason: expect.stringMatching(/queue/i) });
    await advance();
  });

  it("offers only unsubmitted files when the last queue slot fills mid-poll or during a manual run", async () => {
    vi.useFakeTimers();
    const original = calls.getMockImplementation()!;
    const plain = linear([createNode("input"), createNode("export", { folder })]);
    calls.mockImplementation(async (cmd, args) => cmd === "list_records" && args?.kind === "workflows"
      ? [{ id: plain.id, version: 1, value: { name: "Copy", graph: plain } }] : original(cmd, args));
    const id = await enableWatch(await previewWatch({ ...draft, workflow: plain.id }));
    const reserve = () => submit(Array.from({ length: pendingLimit - 1 }, (_, index) => ({
      path: String(index), target: "out", tool: "converter", label: "batch", settings: {}, execute: async () => {},
    })));
    pauseQueue(true);
    const first = reserve();
    events.push(event("submitted.png"), event("second.png"), event("third.png"));
    await advance();
    expect(getQueue().pending).toBe(pendingLimit);
    expect(getWatches()[0].paused).toBe(true);
    expect(getWatches()[0].skips.map(s => s.stamp.path)).toEqual([input + "\\second.png", input + "\\third.png"]);
    expect(getWatches()[0].skips.every(s => /queue/i.test(s.reason))).toBe(true);
    expect(JSON.stringify(records.get(id))).not.toContain("second.png");
    await cancelRun(first.id);
    pauseQueue(false);
    await vi.advanceTimersByTimeAsync(0);
    await pauseWatch(id, false);
    await advance();
    expect(getQueue().pending).toBe(0);
    pauseQueue(true);
    const second = reserve();
    await runReplacement(id, getWatches()[0].skips[0].stamp);
    expect(getWatches()[0].paused).toBe(true);
    expect(getWatches()[0].skips.map(s => s.stamp.path)).toEqual([input + "\\third.png"]);
    await cancelRun(second.id);
    pauseQueue(false);
    await pauseWatch(id, false);
    await runReplacement(id, getWatches()[0].skips[0].stamp);
    await advance();
    expect(getWatches()[0].skips).toEqual([]);
    expect(calls.mock.calls.filter(([cmd]) => cmd === "workflow_step").map(([, args]) => args?.path))
      .toEqual(["submitted.png", "second.png", "third.png"].map(name => input + "\\" + name));
  });

  it("keeps a native poll result that arrives while pausing", async () => {
    vi.useFakeTimers();
    const id = await enableWatch(await previewWatch(draft));
    const original = calls.getMockImplementation()!;
    let release!: () => void;
    calls.mockImplementation(async (cmd, args) => {
      if (cmd !== "watch_poll") return original(cmd, args);
      await new Promise<void>(resolve => { release = resolve; });
      return [event("interrupted.png")];
    });
    await advance();
    const pausing = pauseWatch(id, true);
    release();
    await pausing;
    expect(getWatches()[0].skips.map(s => s.stamp.path)).toEqual([input + "\\interrupted.png"]);
    expect(calls.mock.calls.some(([cmd]) => cmd === "workflow_step")).toBe(false);
  });
});
