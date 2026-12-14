import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../invoke";
import { SessionProvider } from "../workspace/SessionProvider";
import { WorkflowBuilder } from "../automation/WorkflowBuilder";
import { Queue } from "../automation/Queue.tsx";
import { getQueue } from "../automation/queue";
import { createNode } from "../automation/actions";
import { previewRun, runWorkflow } from "../automation/runner";
import { validate } from "../automation/graph";
import { instantiate, templates } from "../automation/templates";
import { queueSources } from "./queueFixture";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const folder = "C:\\Published", photo = "C:\\In\\My photo.PNG", video = "C:\\In\\clip.mp4";
const kit = { id: "studio", version: 1, value: { name: "Studio", colors: ["#000000"], fonts: [],
  logo: { path: "C:\\Brand\\logo.png", hash: "a".repeat(43) + "=", width: 48, height: 48 } } };
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const fill = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const change = (label: string, value: string) => fill(screen.getByLabelText(label), value);
const calls = vi.mocked(invoke);
let installed: boolean, logo: boolean;
beforeEach(() => {
  vi.resetAllMocks();
  installed = false;
  logo = true;
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "workflow_files") return [video];
    if (cmd === "model_status") return { installed, corrupt: false };
    if (cmd === "list_records") return args?.kind === "kits" ? [kit] : [];
    if (cmd === "load_record") return kit;
    if (cmd === "brand_logo" && logo) return { ...kit.value.logo, preview: null };
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "workflow_targets") {
      const name = (args?.steps as { name: string }[]).at(-1)!.name;
      return (args?.paths as string[]).map((_, i) => ({ target: folder + "\\" + name + i, root: folder, number: 1 }));
    }
    if (cmd === "workflow_step") {
      const { kind, allowReencode } = args?.step as { kind: string; allowReencode?: boolean };
      const path = String(args?.path);
      if (kind === "condition") return { facts: { type: path.split(".").at(-1)!.toLowerCase() } };
      if (kind === "metadata") {
        if (path.endsWith("incomplete.jpg")) return {};
        if (path.endsWith("rotate.jpg") && !allowReencode) return { skipped: "Requires re-encoding." };
        if (path.endsWith("animated.webp")) return { skipped: "Unsupported animated WebP." };
        return { retained: ["sRGB", "Png · 200 × 100"], removed: ["GPS", "Thumbnail"] };
      }
      if (kind === "export") return { output: (args?.target as {target: string}).target };
      return {};
    }
  });
});

function configured(id: string) {
  const graph = instantiate(templates().find(t => t.id === id)!);
  for (const node of graph.nodes) if (node.kind === "export") node.settings.folder = folder;
  return graph;
}
async function run(preview: Awaited<ReturnType<typeof previewRun>>) {
  const [id] = runWorkflow(preview);
  const jobs = getQueue().runs.find(r => r.id === id)!.jobs;
  await waitFor(() => expect(jobs.every(j => j.state === "Completed" || j.state === "Skipped")).toBe(true));
  return jobs;
}
const steps = () => calls.mock.calls.filter(([cmd]) => cmd === "workflow_step").map(([, args]) => args?.step);
async function chooseTemplate(name: string) {
  await waitFor(() => expect(screen.getByLabelText("Workflow template")).toBeEnabled());
  const option = screen.getByRole("option", { name }) as HTMLOptionElement;
  change("Workflow template", option.value);
  click("Use template");
}

describe("Templates · Six editable templates", () => {
  it("provides independent editable graphs with fresh identities and no default export folder", async () => {
    expect(templates()).toHaveLength(6);
    for (const source of templates()) {
      const copy = instantiate(source);
      expect(copy.id).not.toBe(source.id);
      expect(instantiate(source).id).not.toBe(copy.id);
      expect(Object.isFrozen(source.nodes[0].settings)).toBe(true);
      copy.edges.length = 0;
      expect(source.edges.length).toBeGreaterThan(0);
      expect(validate(source).some(i => i.message.includes("destination folder"))).toBe(true);
      await expect(previewRun(source, [photo])).rejects.toThrow(/destination folder/);
    }
  });

  it("fits, cleans and slugs into a 200 KB WebP through the runner", async () => {
    await run(await previewRun(configured("website"), [photo]));
    expect(steps()).toMatchObject([
      { kind: "fit", width: 1920, height: 1920 }, { kind: "metadata", allowReencode: false },
      { kind: "rename", slug: true }, { kind: "convert", format: "webp", targetBytes: 204800 }, { kind: "export" },
    ]);
  });

  it("requires time and the speech model before dispatching the three YouTube destinations", async () => {
    const graph = configured("youtube");
    await expect(previewRun(graph, [video])).rejects.toThrow(/seconds/);
    graph.nodes.find(n => n.kind === "frame")!.settings.seconds = "1.25";
    await expect(previewRun(graph, [video])).rejects.toThrow(/Automatic Captions/);
    installed = true;
    const jobs = await run(await previewRun(graph, [video]));
    expect(new Set(jobs.map(j => j.branch)).size).toBe(3);
    expect(steps()).toMatchObject([
      { kind: "video", fmt: "mp4", vc: "H.264", ac: "AAC" }, { kind: "export" },
      { kind: "frame", seconds: 1.25 }, { kind: "export" },
      { kind: "captions", format: "srt" }, { kind: "export" },
    ]);
  });

  it("crops square, portrait and vertical copies with distinct names even in one folder", async () => {
    await run(await previewRun(configured("social"), [photo]));
    expect(steps()).toMatchObject([1080, 1350, 1920].flatMap((height, i) => [
      { kind: "crop", width: 1080, height }, { kind: "rename", suffix: ["-square", "-portrait", "-vertical"][i] },
      { kind: "export" },
    ]));
  });

  it("sends WAV and MP3 with codec-specific bitrates to separate exports", async () => {
    await run(await previewRun(configured("podcast"), ["C:\\In\\episode.flac"]));
    expect(steps()).toMatchObject([
      { kind: "audio", options: { format: "wav", bitrate: null } }, { kind: "export" },
      { kind: "audio", options: { format: "mp3", bitrate: 128 } }, { kind: "export" },
    ]);
  });

  it("requires an available kit logo and applies it after sizing each branch to avoid cropping it out", async () => {
    const graph = configured("branding");
    await expect(previewRun(graph, [photo])).rejects.toThrow(/brand kit with a logo/);
    for (const n of graph.nodes) if (n.kind === "watermark") n.settings.kitId = kit.id;
    logo = false;
    await expect(previewRun(graph, [photo])).rejects.toThrow(/missing or changed logo/i);
    logo = true;
    const plan = await previewRun(graph, [photo]);
    expect(plan.brands).toHaveLength(1);
    const jobs = await run(plan);
    expect(jobs.map(j => j.paths)).toEqual([[photo, kit.value.logo.path], [photo, kit.value.logo.path]]);
    const mark = { kind: "watermark", options: { mark: { kind: "logo", path: kit.value.logo.path } } };
    expect(steps()).toMatchObject([{ kind: "fit" }, mark, { kind: "convert", format: "webp" },
      { kind: "export" }, { kind: "crop" }, mark, { kind: "export" }]);
  });

  it("previews explicit skips and only publishes verified photos, reporting retained fields and skip reasons", async () => {
    const graph = configured("privacy");
    const rotate = "C:\\In\\rotate.jpg";
    const inputs = [photo, video, "C:\\In\\readme", "C:\\In\\.jpg", "C:\\In\\notes.txt", rotate, "C:\\In\\animated.webp"];
    const plan = await previewRun(graph, inputs);
    expect(plan.items.filter(i => i.skipped).map(i => i.path)).toEqual(inputs.slice(1, 5));
    expect(calls).toHaveBeenCalledWith("queue_sources", { paths: [photo, rotate, inputs.at(-1)] });
    const jobs = await run(plan);
    expect(jobs.map(j => j.state)).toEqual(["Completed", "Skipped", "Skipped"]);
    expect(jobs.filter(j => j.output).map(j => j.path)).toEqual([photo]);
    const view = render(<SessionProvider><Queue /></SessionProvider>);
    expect(screen.getAllByText(/Retained.*sRGB.*200 × 100/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Removed.*GPS.*Thumbnail/).length).toBeGreaterThan(0);
    expect(screen.getByText(/requires re-encoding/i)).toBeVisible();
    expect(screen.getByText(/unsupported animated/i)).toBeVisible();
    view.unmount();
    graph.nodes.find(n => n.kind === "metadata")!.settings.allowReencode = true;
    expect((await run(await previewRun(graph, [rotate])))[0].output).toBeTruthy();
  });

  it("propagates a metadata skip across edited branches without passing the unchecked input to Export", async () => {
    const graph = configured("privacy");
    const cleanup = graph.nodes.find(n => n.kind === "metadata")!;
    for (const name of ["Second", "Third"]) {
      const extra = createNode("export", { folder, name });
      graph.nodes.push(extra);
      graph.edges.push({ from: cleanup.id, to: extra.id, port: "out" });
    }
    const jobs = await run(await previewRun(graph, ["C:\\In\\animated.webp"]));
    expect(jobs.map(j => j.state)).toEqual(["Skipped", "Skipped", "Skipped"]);
    expect(steps()).toMatchObject([{ kind: "condition" }, { kind: "metadata" }]);
    const leases = (command: string) => calls.mock.calls.filter(([c]) => c === command).map(([, args]) => args?.job).sort();
    await waitFor(() => expect(leases("queue_end")).toEqual(leases("queue_begin")));
  });

  it("withholds an export when the metadata worker returns no verification report", async () => {
    const [id] = runWorkflow(await previewRun(configured("privacy"), ["C:\\In\\incomplete.jpg"]));
    const [job] = getQueue().runs.find(r => r.id === id)!.jobs;
    await waitFor(() => expect(job.state).toBe("Failed"));
    expect(job.output).toBeUndefined();
    expect(job.error).toMatch(/metadata/i);
    expect(steps()).toMatchObject([{ kind: "condition" }, { kind: "metadata" }]);
  });

  it("explains mixed-folder routing before input selection and preview", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    expect(screen.queryByText(/all top-level files/i)).toBeNull();
    await chooseTemplate("Privacy and Metadata Cleanup");
    const warning = await screen.findByText(/all top-level files/i);
    expect(warning).toHaveTextContent(/unsupported file types to Skip.*block preview/i);
    expect(button("Choose folder").closest("section")).toContainElement(warning);
    expect(button("Preview run")).toBeDisabled();
    calls.mockResolvedValueOnce("C:\\In");
    click("Choose folder");
    await screen.findByText(video);
    expect(calls).toHaveBeenCalledWith("workflow_files", { folder: "C:\\In", includeUnsupported: true });
  });

  it("guards replacement, prompts for each branch, and invalidates preview on edits", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await waitFor(() => expect(button("Save")).toBeDisabled());
    await waitFor(() => expect(button("New")).toBeEnabled());
    expect(calls).not.toHaveBeenCalledWith("model_status", expect.anything());
    change("Workflow name", "Keep this");
    await chooseTemplate("YouTube Publishing Kit");
    click("Keep editing");
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Keep this");
    click("Use template");
    click("Discard and replace");
    await screen.findByText(/Install Automatic Captions/);
    expect(screen.getByLabelText("Workflow name")).toHaveValue("YouTube Publishing Kit");
    expect(screen.getAllByLabelText("Destination folder")).toHaveLength(3);
    click("Choose files");
    await waitFor(() => expect(button("Preview run")).toBeEnabled());
    for (const field of screen.getAllByLabelText("Destination folder")) fill(field, folder);
    click("Preview run");
    expect(await screen.findByRole("alert")).toHaveTextContent(/seconds/);
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    change("Time (seconds)", "0");
    click("Preview run");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Install Automatic Captions/);
    installed = true;
    click("Preview run");
    await screen.findByRole("button", { name: "Run" });
    expect(screen.queryByText(/Install Automatic Captions/)).toBeNull();
    change("Time (seconds)", "2");
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(calls).not.toHaveBeenCalledWith("queue_begin", expect.anything());
  });

  it("fills both logo nodes with one kit choice, and undo restores the missing prerequisite", async () => {
    render(<SessionProvider><WorkflowBuilder /></SessionProvider>);
    await chooseTemplate("Client Branding Pack");
    await screen.findByRole("option", { name: "Studio" });
    change("Brand kit", kit.id);
    click("Save");
    await screen.findByText("Workflow saved.");
    const saved = calls.mock.calls.find(([cmd]) => cmd === "save_record")![1]!.value as { graph: ReturnType<typeof instantiate> };
    expect(saved.graph.nodes.filter(n => n.kind === "watermark").map(n => n.settings.kitId)).toEqual(["studio", "studio"]);
    click("Undo");
    expect(screen.getByLabelText("Brand kit")).toHaveValue("");
  });
});
