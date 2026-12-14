import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import { SessionProvider } from "../workspace/SessionProvider";
import { createNode, type NodeSpec } from "../automation/actions";
import { copyPath, isLinear, linear, listWorkflows, saveWorkflow, selectEdges, validate, type Graph } from "../automation/graph";
import { cancelRun, getQueue, pauseQueue, retryFailed } from "../automation/queue";
import { previewRun, runWorkflow } from "../automation/runner";
import { WorkflowBuilder } from "../automation/WorkflowBuilder";
import { queueSources } from "./queueFixture";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const folder = "C:\\Out", path = "C:\\Photo.png";
const destination = (name: string) => createNode("export", { folder, name });
function fork() {
  const [input, resize, condition, yes, no, sibling] = [createNode("input"), createNode("resize", { width: 32 }),
    createNode("condition", { fact: "width", operator: ">", value: "20" }), destination("Large"),
    createNode("skip"), destination("Proof")];
  const graph = linear([input, resize, condition]);
  graph.nodes.push(yes, no, sibling);
  graph.edges.push({ from: condition.id, to: yes.id, port: "true" }, { from: condition.id, to: no.id, port: "false" },
    { from: resize.id, to: sibling.id, port: "out" });
  graph.positions = { [resize.id]: [41, 81], [no.id]: [220, 404] };
  return graph;
}

function durationGate(...prefix: NodeSpec[]) {
  const condition = createNode("condition", { fact: "duration", operator: ">=", value: "10" });
  const skip = createNode("skip");
  const graph = linear([createNode("input"), ...prefix, condition, createNode("trim", { end: "10" }), destination("Opening")]);
  graph.nodes.push(skip);
  graph.edges.at(-2)!.port = "true";
  graph.edges.push({ from: condition.id, to: skip.id, port: "false" });
  return graph;
}

let records: Map<string, unknown>, width: number, fail: string;
beforeEach(() => {
  vi.resetAllMocks();
  records = new Map();
  width = 32;
  fail = "";
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "list_records") return args?.kind === "workflows" ? [...records.values()] : [];
    if (cmd === "save_record") records.set(String(args?.id), structuredClone(args));
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "workflow_targets") {
      const terminal = (args?.steps as {name: string}[]).at(-1)!;
      return (args?.paths as string[]).map(() => ({ target: folder + "\\" + terminal.name + ".png", root: folder, number: 1 }));
    }
    if (cmd === "workflow_step") {
      const step = args?.step as { kind: string; name: string };
      if (step.kind === "condition") return { facts: { width, type: "png" } };
      if (step.kind === "export") {
        if (step.name === fail) throw Error("Full disk");
        return { output: (args?.target as {target: string}).target };
      }
      return {};
    }
  });
});
const steps = () => calls.mock.calls.filter(([cmd]) => cmd === "workflow_step").map(([, args]) => (args?.step as {kind: string}).kind);
const jobs = (id: string) => getQueue().runs.find(run => run.id === id)!.jobs;
const settled = async (id: string) => waitFor(() => expect(jobs(id).some(j => ["Pending", "Running"].includes(j.state))).toBe(false));

describe("Advanced · Advanced editor and conditional branches", () => {
  it("checks both ports and rejects cross-branch path copies, merging and disconnected cycles", () => {
    const graph = fork();
    expect(validate(graph)).toEqual([]);
    expect(isLinear(graph)).toBe(false);
    const ids = graph.nodes.map(n => n.id);
    const copy = copyPath(graph, ids.slice(0, 4));
    expect(copy.id).not.toBe(graph.id);
    expect(isLinear(copy)).toBe(true);
    expect(copy.nodes.map(n => n.kind)).toEqual(["input", "resize", "export"]);
    expect(copy.positions).toEqual({ [ids[1]]: [41, 81] });
    expect(() => copyPath(graph, [...ids.slice(0, 3), ids[5]])).toThrow();
    const bad = (mutate: (g: Graph) => void) => {
      const invalid = structuredClone(graph);
      mutate(invalid);
      expect(validate(invalid)).not.toEqual([]);
    };
    bad(g => { g.edges[3].port = "true"; });
    bad(g => { g.edges.push({ from: ids[3], to: ids[5], port: "out" }); });
    bad(g => { g.edges[0].from = ids[1]; });
    bad(g => { Object.assign(g.nodes[2].settings, { value: "NaN" }); });
    bad(g => { Object.assign(g.nodes[1], createNode("audio"), { id: ids[1] }); });
  });

  it("selects current file facts, never silently takes false for unavailable data", () => {
    for (const fact of ["bytes", "duration", "width", "height"] as const) {
      const node = createNode("condition", { fact, operator: ">=", value: "10" });
      const edges = (["true", "false"] as const).map(port => ({ from: node.id, to: port, port }));
      const connected = { ...node, edges };
      expect(selectEdges(connected, { [fact]: 10 })).toEqual([edges[0]]);
      expect(selectEdges(connected, { [fact]: 9 })).toEqual([edges[1]]);
      expect(() => selectEdges(connected, {})).toThrow(/unavailable/i);
    }
  });

  it("restores custom layout and settings across modes, undo and reload, declines copy without mutation", async () => {
    const originalGraph = fork();
    await saveWorkflow("Original", originalGraph);
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await screen.findByRole("option", { name: "Original" });
    change("Saved workflows", originalGraph.id);
    await screen.findByText(/read-only/i);
    expect(screen.getByText(/Large/)).toBeVisible();
    expect(screen.getByText(/Proof/)).toBeVisible();
    expect(screen.getByText(/Skip/)).toBeVisible();
    expect(screen.queryByLabelText("Destination folder")).toBeNull();
    fireEvent.click(screen.getAllByText("Copy path as new workflow")[0]);
    expect(screen.getByText(/Excluded.*width.*Proof/i)).toBeVisible();
    click("Cancel");
    click("Advanced");
    await screen.findByLabelText("Select node");
    change("Select node", originalGraph.nodes[1].id);
    change("Width (px)", "42");
    click("Auto layout");
    click("Steps");
    click("Undo");
    click("Undo");
    click("Save");
    await screen.findByText("Workflow saved.");
    const [{ graph: afterRoundTrip }] = await listWorkflows();
    expect(afterRoundTrip).toEqual(originalGraph);
    fireEvent.click(screen.getAllByText("Copy path as new workflow")[0]);
    click("Create copy");
    await screen.findByLabelText("Width (px)");
    const saved = await listWorkflows();
    expect(saved).toHaveLength(2);
    expect(saved[0].graph).toEqual(originalGraph);
    expect(isLinear(saved[1].graph)).toBe(true);
  });

  it("adds and connects a second branch using the keyboard alternative", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("Advanced")).toBeEnabled());
    change("Workflow name", "Keyboard");
    change("Destination folder", folder);
    click("Advanced");
    await screen.findByLabelText("Select node");
    change("Action", "skip");
    click("Add node");
    const options = [...(screen.getByLabelText("Select node") as HTMLSelectElement).options];
    change("Select node", options[0].value);
    change("Connect to", options[2].value);
    click("Connect");
    click("Save");
    await screen.findByText("Workflow saved.");
    const [{ graph }] = await listWorkflows();
    expect(validate(graph)).toEqual([]);
    expect(graph.edges).toHaveLength(2);
    click("Steps");
    expect(screen.getByText(/read-only/i)).toBeVisible();
  });

  it("connects canvas ports, zooms and moves the selected node from the keyboard", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("Advanced")).toBeEnabled());
    change("Workflow name", "Canvas");
    change("Destination folder", folder);
    click("Advanced");
    change("Action", "skip");
    click("Add node");
    fireEvent.click(screen.getByText("out →"));
    const input = screen.getAllByText("In").find(b => !b.hasAttribute("disabled"));
    fireEvent.click(input!);
    click("Auto layout");
    click("Zoom in");
    expect(screen.getByText("125%")).toBeVisible();
    const canvas = screen.getByLabelText("Workflow canvas");
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    fireEvent.keyDown(canvas, { key: "ArrowRight", shiftKey: true });
    click("Save");
    await screen.findByText("Workflow saved.");
    const [{ graph }] = await listWorkflows();
    expect(validate(graph)).toEqual([]);
    expect(graph.positions[graph.nodes[0].id][0]).toBeGreaterThan(20);
    expect(graph.edges).toHaveLength(2);
  });

  it("keeps published files and releases shared stages when pending branches are canceled", async () => {
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => {
      const output = await mock(cmd, args);
      if (cmd === "workflow_step" && (args?.step as {kind: string}).kind === "export") pauseQueue(true);
      return output;
    });
    const [id] = runWorkflow(await previewRun(fork(), [path]));
    try {
      await waitFor(() => expect(jobs(id)[0].output).toContain("Large"));
      await cancelRun(id);
      expect(jobs(id).map(j => j.state)).toEqual(["Completed", "Canceled", "Canceled"]);
      const leases = (name: string) => calls.mock.calls.filter(([cmd]) => cmd === name).map(([,args]) => args?.job).sort();
      expect(leases("queue_end")).toEqual(leases("queue_begin"));
    } finally { pauseQueue(false); }
  });

  it.each([32, 10])("evaluates width %i after Resize once, shares the stage and releases it", async value => {
    width = value;
    const preview = await previewRun(fork(), [path]);
    expect(preview.items.filter(item => item.estimate)).toHaveLength(2);
    const [id] = runWorkflow(preview);
    await settled(id);
    expect(steps()).toEqual(value === 32 ? ["resize", "condition", "export", "export"] : ["resize", "condition", "export"]);
    expect(jobs(id).filter(j => j.output)).toHaveLength(value === 32 ? 2 : 1);
    expect(jobs(id).filter(j => j.state === "Skipped")).toHaveLength(value === 32 ? 1 : 2);
    const opened = calls.mock.calls.filter(([cmd]) => cmd === "queue_begin").map(([,args]) => args?.job);
    const ended = calls.mock.calls.filter(([cmd]) => cmd === "queue_end").map(([,args]) => args?.job);
    expect(opened.sort()).toEqual(ended.sort());
  });

  it("keeps a successful sibling and retries only the failed output and its dependencies", async () => {
    fail = "Large";
    const [id] = runWorkflow(await previewRun(fork(), [path]));
    await settled(id);
    expect(jobs(id).map(j => j.state)).toEqual(["Failed", "Skipped", "Completed"]);
    expect(jobs(id)[2].output).toContain("Proof");
    fail = "";
    const retry = await retryFailed(id);
    await settled(retry);
    expect(jobs(retry).map(j => j.branch)).toEqual(["Large"]);
    expect(jobs(retry)[0].output).toContain("Large");
    expect(steps().slice(-3)).toEqual(["resize", "condition", "export"]);
  });

  it("does not recompute the linear prefix upstream of a shared branch", async () => {
    const graph = fork();
    const fit = createNode("fit");
    graph.nodes.push(fit);
    graph.edges.unshift({ ...graph.edges[0], to: fit.id });
    graph.edges[1].from = fit.id;
    const [id] = runWorkflow(await previewRun(graph, [path]));
    await settled(id);
    expect(steps()).toEqual(["fit", "resize", "condition", "export", "export"]);
    const issued = calls.mock.calls.filter(([cmd]) => cmd === "workflow_step").map(([, args]) => args);
    expect(issued.at(-1)?.restore).toBe(issued[1]?.share);
  });

  it("routes mixed input extensions before image validation, skipping unsupported files explicitly", async () => {
    const graph = fork();
    const [input, , condition, yes, no] = graph.nodes;
    Object.assign(condition.settings, { fact: "type", operator: "=", value: "jpg, jpeg, png, webp" });
    const cleanup = createNode("metadata");
    const mixed = linear([input, condition, cleanup, yes]);
    mixed.nodes.push(no);
    mixed.edges[1].port = "true";
    mixed.edges.push({ from: condition.id, to: no.id, port: "false" });
    const preview = await previewRun(mixed, [path, "C:\\Clip.mp4"]);
    expect(preview.items.map(i => [i.path, i.skipped])).toEqual([[path, false], ["C:\\Clip.mp4", true]]);
    expect(calls).toHaveBeenCalledWith("workflow_targets", expect.objectContaining({ paths: [path] }));
  });

  it("pins only the JPEG for a nested width check when a locked file goes straight to Skip", async () => {
    const jpg = "C:\\Photo.jpg", locked = "C:\\Locked.txt";
    const type = createNode("condition", { fact: "type", operator: "=", value: "jpg" });
    const size = createNode("condition", { fact: "width", operator: ">", value: "20" });
    const graph = linear([createNode("input"), type, size, destination("Large")]);
    for (const condition of [type, size]) {
      const skip = createNode("skip");
      graph.nodes.push(skip);
      graph.edges.find(e => e.from === condition.id)!.port = "true";
      graph.edges.push({ from: condition.id, to: skip.id, port: "false" });
    }
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => {
      if (cmd === "queue_sources") return queueSources(args).map(s => s.Ok.path === locked ? { Err: "Locked" } : s);
      if (cmd === "workflow_facts") return [{ width }];
      if (cmd === "workflow_step" && (args?.step as { kind: string }).kind === "condition")
        return { facts: { type: "jpg", width } };
      return mock(cmd, args);
    });
    const preview = await previewRun(graph, [locked, jpg]);
    expect(preview.items.map(i => [i.path, i.skipped])).toEqual([[locked, true], [jpg, false]]);
    expect(calls.mock.calls.filter(([cmd]) => cmd === "queue_sources")).toEqual([["queue_sources", { paths: [jpg] }]]);
    expect(calls).toHaveBeenCalledWith("workflow_facts", { sources: [queueSources({ paths: [jpg] })[0].Ok], fact: "width" });
    const [id] = runWorkflow(preview);
    await settled(id);
    expect(jobs(id).map(j => [j.path, j.state])).toEqual([[jpg, "Completed"]]);
  });

  it("validates media connections, fixed ranges and offline prerequisites", async () => {
    const issues = (...nodes: NodeSpec[]) => validate(linear([createNode("input"), ...nodes, destination("Out")]));
    expect(issues(createNode("trim", { start: "3", end: "2" }))).not.toEqual([]);
    expect(issues(createNode("audio"), createNode("frame"))).not.toEqual([]);
    expect(issues(createNode("frame", { seconds: "1.25" }), createNode("fit"))).toEqual([]);
    expect(issues(createNode("video"), createNode("extract"), createNode("audio"))).toEqual([]);
    await expect(previewRun(linear([createNode("input"), createNode("captions"), destination("SRT")]), [path])).rejects.toThrow(/model/i);
  });

  it("routes mixed-duration clips before validating the selected trim", async () => {
    const short = "C:\\Short.mp4", long = "C:\\Long.mp4";
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => {
      const files = args?.paths as string[];
      if (cmd === "workflow_facts") return (args?.sources as {path:string}[]).map(s => ({ duration: s.path === short ? 2 : 15 }));
      if (cmd === "workflow_targets" && files.includes(short)) throw Error("Trim range exceeds the clip duration.");
      if (cmd === "workflow_step" && (args?.step as {kind: string}).kind === "condition")
        return { facts: { duration: args?.path === short ? 2 : 15 } };
      return mock(cmd, args);
    });
    const preview = await previewRun(durationGate(createNode("rename")), [short, long]);
    expect(preview.items.map(i => [i.path, i.skipped, i.estimate])).toEqual([[short, true, undefined], [long, false, undefined]]);
    const [id] = runWorkflow(preview);
    await settled(id);
    expect(jobs(id).map(j => [j.path, j.state])).toEqual([[long, "Completed"]]);
    expect(steps()).toEqual(["rename", "condition", "trim", "export"]);
    expect(calls.mock.calls.filter(([cmd]) => cmd === "workflow_facts")).toHaveLength(1);
  });

  it("estimates intermediate duration and runs no trim on the false path", async () => {
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => {
      if (cmd === "workflow_step" && (args?.step as {kind: string}).kind === "condition") return { facts: { duration: 2 } };
      return mock(cmd, args);
    });
    const preview = await previewRun(durationGate(createNode("video")), ["C:\\Short.mp4"]);
    expect(preview.items.every(i => i.estimate)).toBe(true);
    expect(calls).not.toHaveBeenCalledWith("workflow_facts", expect.anything());
    const [id] = runWorkflow(preview);
    await settled(id);
    expect(steps()).toEqual(["video", "condition"]);
    expect(jobs(id).map(j => j.state)).toEqual(["Skipped", "Skipped"]);
  });

  it("keeps pre-probe stamps and blocks a replacement before any selected step runs", async () => {
    let changed = false;
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => {
      if (cmd === "workflow_facts") {
        expect(args?.sources).toEqual([expect.objectContaining({ identity: "C:\\Long.mp4" })]);
        changed = true;
        return [{ duration: 15 }];
      }
      if (changed && cmd === "queue_sources") return queueSources(args).map(({ Ok }) => ({ Ok: { ...Ok, identity: "new" } }));
      return mock(cmd, args);
    });
    const [id] = runWorkflow(await previewRun(durationGate(), ["C:\\Long.mp4"]));
    await settled(id);
    expect(jobs(id)[0].error).toMatch(/source changed/i);
    expect(steps()).toEqual([]);
    await expect(retryFailed(id)).rejects.toThrow(/fresh run/i);
  });

  it("rejects unavailable source facts without validating or taking the false branch", async () => {
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => cmd === "workflow_facts" ? [{}] : mock(cmd, args));
    await expect(previewRun(durationGate(), [path])).rejects.toThrow(/duration is unavailable/i);
    expect(calls).not.toHaveBeenCalledWith("workflow_targets", expect.anything());
  });

  it("compiles fixed clip times, encoder settings and a resolved speech model", async () => {
    const mock = calls.getMockImplementation()!;
    calls.mockImplementation(async (cmd, args) => cmd === "model_status" ? { installed: true } : mock(cmd, args));
    const graph = linear([createNode("input"), createNode("trim", { start: "0.123", end: "2.456" }),
      createNode("video"), createNode("extract"), createNode("audio", { format: "flac" }),
      createNode("captions", { language: "en", format: "vtt" }), destination("Transcript")]);
    await previewRun(graph, ["C:\\Clip.mp4"]);
    expect(calls).toHaveBeenCalledWith("model_status", { id: "speech" });
    expect(calls).toHaveBeenCalledWith("workflow_targets", expect.objectContaining({ steps: [
      { kind: "trim", start: 123, end: 2456 },
      { kind: "video", fmt: "mp4", vc: "H.264", ac: "AAC", crf: 23, res: "original" },
      { kind: "extract", format: "mp3", bitrate: 192 },
      { kind: "audio", options: { format: "flac", sampleRate: 44100, channels: 2, bitrate: null } },
      { kind: "captions", language: "en", format: "vtt" },
      { kind: "export", name: "Transcript", folder },
    ] }));
    expect(steps()).toEqual([]);
  });
});
