import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import { SessionProvider } from "../workspace/SessionProvider";
import { Workspace } from "../workspace/Workspace";
import { createNode } from "../automation/actions";
import { linear, listWorkflows, saveWorkflow, validate, type Graph } from "../automation/graph";
import { previewRun, runWorkflow } from "../automation/runner";
import { getQueue } from "../automation/queue";
import { WorkflowBuilder } from "../automation/WorkflowBuilder";
import { processSvgRequest, type SvgRequest } from "../components/svgOptimize.worker";
import { queueSources } from "./queueFixture";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const path = "C:\\Photo.png", folder = "C:\\Out", target = folder + "\\Photo.webp";
const destination = () => createNode("export", { folder });
const sample = () => linear([createNode("input"), createNode("fit"), createNode("convert"), destination()]);
const preset = { id: "compact", version: 1, value: { name: "Compact", tool: "converter", options: { quality: 61 } } };
let records: Map<string, unknown>;
const logo = { path: "C:\\brand.png", hash: btoa("a".repeat(32)), width: 12, height: 12 };
let xml = "", logoHash = "";

beforeEach(() => {
  vi.resetAllMocks();
  records = new Map();
  logoHash = logo.hash;
  preset.value.options.quality = 61;
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "list_records") return args?.kind === "presets" ? [preset] : [...records.values()];
    if (cmd === "save_record") records.set(String(args?.id), structuredClone(args));
    if (cmd === "load_record") return records.get(String(args?.id));
    if (cmd === "delete_record") records.delete(String(args?.id));
    if (cmd === "brand_logo") return { ...logo, hash: logoHash };
    if (cmd === "read_document") return new TextEncoder().encode(xml).buffer;
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "workflow_files") return [path];
    if (cmd === "pick_folder") return folder;
    if (cmd === "workflow_targets") return [{ target, root: folder, number: 1 }];
    if (cmd === "workflow_step" && (args?.step as {kind: string}).kind === "export") return { output: target };
    if (cmd === "model_status") return { installed: false };
  });
});

describe("WorkflowSteps · Workflow Builder and Steps", () => {
  it("rejects cycles, merges, disconnected nodes, incompatible ports, missing destinations and bad settings", () => {
    const valid = sample();
    expect(validate(valid)).toEqual([]);
    const cycle = structuredClone(valid);
    cycle.edges.push({ from: cycle.nodes[2].id, to: cycle.nodes[1].id, port: "out" });
    expect(validate(cycle).length).toBeGreaterThan(0);
    const bad = (mutate: (g: Graph) => void) => {
      const graph = structuredClone(valid);
      mutate(graph);
      expect(validate(graph).length).toBeGreaterThan(0);
    };
    bad(g => g.edges.pop());
    bad(g => g.edges.push({ from: g.nodes[0].id, to: g.nodes[2].id, port: "out" }));
    bad(g => Object.assign(g.edges[0], { port: "else" }));
    bad(g => Object.assign(g.nodes[1].settings, { width: -1 }));
    bad(g => Object.assign(g.nodes[2].settings, { quality: 200 }));
    bad(g => Object.assign(g.nodes[3].settings, { folder: "" }));
    bad(g => Object.assign(g.nodes[2], { kind: "script" }));
    bad(g => Object.assign(g, { version: 2 }));
    expect(validate(linear([createNode("input"), createNode("svgopt"), createNode("fit"), destination()]))).not.toEqual([]);
    expect(validate(linear([createNode("input"), createNode("skip")]))).toEqual([]);
  });

  it("keeps saved graphs independent, compiles identical steps after reload and rejects stale previews", async () => {
    const graph = sample();
    const first = await previewRun(graph, [path]);
    await saveWorkflow("My copy", graph);
    Object.assign(graph.nodes[2].settings, { quality: 22 });
    expect(() => runWorkflow(first)).toThrow(/preview/i);
    const [{ graph: reopened }] = await listWorkflows();
    expect(reopened.nodes[2].settings).toMatchObject({ quality: 82 });
    const next = await previewRun(reopened, [path]);
    const plans = calls.mock.calls.filter(([cmd]) => cmd === "workflow_targets").map(([, args]) => args?.steps);
    expect(plans).toHaveLength(2);
    expect(plans[1]).toEqual(plans[0]);
    expect(next.items).toEqual(first.items);
    expect(next.items[0].target).toBe(target);
    expect(calls).not.toHaveBeenCalledWith("queue_begin", expect.anything());
    const [id] = runWorkflow(next);
    Object.assign(reopened.nodes[2].settings, { quality: 1 });
    await waitFor(() => expect(getQueue().runs.find(run => run.id === id)?.jobs[0].output).toBe(target));
    expect(calls).toHaveBeenCalledWith("workflow_step", expect.objectContaining({
      step: expect.objectContaining({ kind: "convert", quality: 82 }),
    }));
  });

  it("repairs invalid inactive image fields when changing size mode", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("New")).toBeEnabled());
    change("Action", "convert");
    click("Add step");
    change("Quality", "101");
    change("Size mode", "target");
    expect(screen.queryByText(/quality setting/)).toBeNull();
    change("Target size", "");
    change("Size mode", "quality");
    expect(screen.queryByText(/targetSize setting/)).toBeNull();
    expect(screen.getByLabelText("Quality")).toHaveValue(82);
  });

  it("blocks missing prerequisites before queue submission", async () => {
    const graph = linear([createNode("input"), createNode("background"), destination()]);
    await expect(previewRun(graph, [path])).rejects.toThrow(/model/i);
    expect(calls).not.toHaveBeenCalledWith("queue_begin", expect.anything());
  });

  it("checks the optional model only when requested in the chooser", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("New")).toBeEnabled());
    expect(calls).not.toHaveBeenCalledWith("model_status", expect.anything());
    change("Action", "background");
    await screen.findByText(/Unavailable.*Optional models/);
    expect(calls).toHaveBeenCalledWith("model_status", { id: "background" });
  });

  it("pins logo references at preview and withholds changed assets before export", async () => {
    records.set("studio", { id: "studio", version: 1, value: { name: "Studio", colors: ["#ffffff"], logo, fonts: [] } });
    const graph = linear([createNode("input"), createNode("watermark", { kitId: "studio", useLogo: true }), destination()]);
    const approved = await previewRun(graph, [path]);
    expect(approved.brands[0].logo).toEqual(logo);
    records.clear();
    const [id] = runWorkflow(approved);
    await waitFor(() => expect(getQueue().runs.find(run => run.id === id)?.jobs[0].state).toBe("Completed"));
    expect(calls).toHaveBeenCalledWith("queue_sources", { paths: [path, logo.path] });
    expect(calls).toHaveBeenCalledWith("workflow_step", expect.objectContaining({
      step: expect.objectContaining({ options: expect.objectContaining({ mark: { kind: "logo", hash: logo.hash, path: logo.path } }) }),
    }));
    records.set("studio", { id: "studio", version: 1, value: { name: "Studio", colors: ["#ffffff"], logo, fonts: [] } });
    const second = await previewRun(graph, [path]);
    logoHash = btoa("b".repeat(32));
    const [failed] = runWorkflow(second);
    await waitFor(() => expect(getQueue().runs.find(run => run.id === failed)?.jobs[0].error).toMatch(/changed logo/));
    expect(calls.mock.calls.filter(([cmd]) => cmd === "workflow_step")).toHaveLength(2);
  });

  it("runs the SVG worker only in the queue and blocks active markup", async () => {
    class Worker {
      onmessage?: (message: { data: unknown }) => void;
      terminate = vi.fn();
      async postMessage(request: SvgRequest) { this.onmessage?.({ data: await processSvgRequest(request) }); }
    }
    vi.stubGlobal("Worker", Worker);
    try {
      const graph = linear([createNode("input"), createNode("svgopt", { removeMetadata: true }), destination()]);
      const files = ["C:\\mark.svg"];
      xml = "<svg><metadata>hidden</metadata><path d=\"M0 0\"/></svg>";
      const preview = await previewRun(graph, files);
      expect(calls).not.toHaveBeenCalledWith("read_document", expect.anything());
      const [id] = runWorkflow(preview);
      await waitFor(() => expect(getQueue().runs.find(run => run.id === id)?.jobs[0].state).toBe("Completed"));
      expect(calls).toHaveBeenCalledWith("workflow_step", expect.objectContaining({ svg: expect.stringMatching(/<svg[^>]*><path/) }));
      xml = "<svg><script>alert(1)</script></svg>";
      const [failed] = runWorkflow(await previewRun(graph, files));
      await waitFor(() => expect(getQueue().runs.find(run => run.id === failed)?.jobs[0].error).toMatch(/unsupported SVG/i));
      expect(calls.mock.calls.filter(([cmd]) => cmd === "workflow_step")).toHaveLength(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("reorders, saves, duplicates and opens stable nodes without persisting selected files", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("New")).toBeEnabled());
    change("Workflow name", "Photos");
    click("Add step");
    change("Width (px)", "256");
    change("Action", "rename");
    click("Add step");
    click("Choose folder");
    await screen.findByText(path);
    change("Destination folder", folder);
    click("Save");
    await screen.findByText("Workflow saved.");
    expect(JSON.stringify([...records.values()])).not.toContain("Photo.png");
    const [original] = await listWorkflows();
    fireEvent.click(within(screen.getByRole("region", { name: "Rename copy 2" })).getByText("Move up"));
    click("Duplicate");
    await screen.findByText("Duplicate saved.");
    const [, copy] = await listWorkflows();
    expect(copy.graph.nodes[1].id).toBe(original.graph.nodes[2].id);
    expect(copy.graph.id).not.toBe(original.graph.id);
    click("Delete");
    click("Confirm delete");
    await screen.findByText("Workflow deleted.");
    change("Saved workflows", original.graph.id);
    expect(await screen.findByLabelText("Width (px)")).toHaveValue(256);
    expect(screen.queryByText(path)).toBeNull();
    expect(await listWorkflows()).toEqual([original]);
  });

  it("guards dirty steps across navigation, embeds applied presets, previews and cancels without running", async () => {
    render(<SessionProvider><Workspace onTitle={() => {}} /></SessionProvider>);
    expect(calls).not.toHaveBeenCalled();
    click("Workflow Builder");
    await screen.findByLabelText("Workflow name");
    change("Workflow name", "Desktop");
    change("Action", "convert");
    click("Add step");
    click("Custom Presets");
    await screen.findByText("Compact");
    click("Apply");
    await waitFor(() => expect(screen.getByLabelText("Quality")).toHaveValue(61));
    preset.value.options.quality = 33;
    click("Queue");
    click("Workflow Builder");
    click("New");
    await screen.findByText("Discard unsaved changes?");
    click("Keep editing");
    expect(screen.getByLabelText("Quality")).toHaveValue(61);
    click("Choose files");
    await waitFor(() => expect(button("Preview run")).toBeEnabled());
    change("Destination folder", folder);
    click("Preview run");
    await screen.findByText(target);
    click("Cancel");
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    click("Preview run");
    await screen.findByText(target);
    change("Quality", "89");
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    click("Undo");
    expect(screen.getByLabelText("Quality")).toHaveValue(61);
    expect(calls).not.toHaveBeenCalledWith("queue_begin", expect.anything());
  });
});
