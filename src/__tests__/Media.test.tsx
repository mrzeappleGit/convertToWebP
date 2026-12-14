import { queueSources } from "./queueFixture";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Thumbnail } from "../components/Thumbnail";
import { Gif } from "../components/Gif";
import { Audio } from "../components/Audio";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";
import { ToolContext } from "../workspace/session";
import { invoke } from "../invoke";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const button = (name: string) => screen.getByRole("button", { name });
const latestFrame = "data:image/png;base64,AQID";
const path = "portrait.mp4";

async function openExport(id: "gif" | "audio", hasAudio = true, duration = 2, width = 270) {
  const targets = ["out." + (id === "gif" ? "gif" : "mp3"), null, "next.wav"];
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "queue_begin" || cmd === "queue_end") return;
    if (cmd === "pick_file") return path;
    if (cmd === "inspect_input") return { path, kind: "file", hasImages: false };
    if (cmd === "media_info") return { width, height: 480, duration, hasAudio };
    if (cmd === "preview_frame") return latestFrame;
    if (cmd === "save_file_dialog") return targets.shift();
    if (cmd === "export_gif") return "out (2).gif";
    if (cmd === "gif_preview") return new ArrayBuffer(123);
    if (cmd === "extract_audio") return "out (2).mp3";
    throw Error(cmd);
  });
  render(<SessionProvider><InputProvider><ToolContext.Provider value={{ id, active: true }}>
    {id === "gif" ? <Gif /> : <Audio />}
  </ToolContext.Provider></InputProvider></SessionProvider>);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(button("Open video"));
  await screen.findByTitle(path);
}

it("defaults to the whole short clip and previews only the actual GIF, preserving it on cancel", async () => {
  vi.stubGlobal("URL", { createObjectURL: () => "blob:test", revokeObjectURL: vi.fn() });
  try {
    await openExport("gif", false);
    expect(invoke).toHaveBeenCalledWith("preview_frame", { path, seconds: 0 });
    expect(screen.getByText(/270 × 480 px · 2.00 s/, { selector: "p" })).toBeVisible();
    fireEvent.click(button("Save GIF"));
    expect(await screen.findByRole("img")).toHaveAttribute("src", "blob:test");
    expect(invoke).toHaveBeenCalledWith("export_gif", {job: expect.stringMatching(/^q-/), path, start: 0, end: 2, width: 270, fps: 12, colors: 256, target: "out.gif"});
    expect(invoke).toHaveBeenCalledWith("gif_preview", {path:"out (2).gif"});
    expect(screen.getByText("Saved: out (2).gif")).toBeVisible();
    expect(screen.getByText(/123 bytes/)).toBeVisible();
    await act(async () => { fireEvent.click(button("Save GIF")); });
    expect(button("Send to")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Colors"), {target:{value:"64"}});
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Send to")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
  } finally { vi.unstubAllGlobals(); }
});

it("limits long video defaults and validates the GIF before asking for a destination", async () => {
  await openExport("gif", true, 100, 960);
  expect(screen.getByText(/480 × 240 px · 5.00 s/)).toBeVisible();
  for (const [field,value,reset] of [["Start (s)","5","0"],["End (s)","101","5"],["Width (px)","1.5","480"],["Width (px)","4097","480"]]) {
    fireEvent.change(screen.getByLabelText(field), {target:{value}});
    expect(button("Save GIF")).toBeDisabled();
    fireEvent.change(screen.getByLabelText(field), {target:{value:reset}});
    expect(button("Save GIF")).toBeEnabled();
  }
  expect(invoke).not.toHaveBeenCalledWith("save_file_dialog",expect.anything());
});

it("explains silent videos without submitting an audio job", async () => {
  await openExport("audio", false);
  expect(screen.getByText(/no audio/i)).toBeVisible();
  expect(button("Extract audio")).toBeDisabled();
});

it("extracts MP3 at 192 kbps and hides bitrate for lossless formats", async () => {
  await openExport("audio");
  fireEvent.click(button("Extract audio"));
  await screen.findByText("Saved: out (2).mp3");
  expect(invoke).toHaveBeenCalledWith("extract_audio", {job:expect.stringMatching(/^q-/),path,format:"mp3",bitrate:192,target:"out.mp3"});
  fireEvent.change(screen.getByLabelText("Bitrate"), {target:{value:"320"}});
  expect(screen.queryByText("Send to")).toBeNull();
  for (const value of ["wav","flac"]) {
    fireEvent.change(screen.getByLabelText("Format"), {target:{value}});
    expect(screen.queryByLabelText("Bitrate")).toBeNull();
  }
});

function openThumbnail(preview: (seconds: number, source: string) => Promise<string>, replacement = "bad.mp4") {
  const sources = [path, replacement];
  const targets = ["out.jpg", null, "out.jpg"];
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "pick_file") return sources.shift();
    if (cmd === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (cmd === "media_info") {
      if (args?.path === "bad.mp4") throw Error("No video stream");
      return { width: 270, height: 480, duration: 2, hasAudio: true };
    }
    if (cmd === "preview_frame") return preview(Number(args?.seconds), String(args?.path));
    if (cmd === "save_file_dialog") return targets.shift();
    if (cmd === "save_frame") return "out (2).jpg";
    throw Error(cmd);
  });
  render(<SessionProvider><InputProvider><ToolContext.Provider value={{ id: "thumbnail", active: true }}>
    <Thumbnail />
  </ToolContext.Provider></InputProvider></SessionProvider>);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(button("Open video"));
}

it("decodes the first frame once before replacing the source or recording a recent file", async () => {
  const preview = vi.fn(async (_seconds: number, source: string) => {
    if (source === "broken.mp4") throw Error("Decoder missing");
    return latestFrame;
  });
  openThumbnail(preview, "broken.mp4");
  await screen.findByRole("img");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0.75" } });
  await screen.findByRole("img");
  fireEvent.click(button("Open video"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Decoder missing");
  expect(screen.getByTitle(path)).toBeVisible();
  expect(screen.getByRole("spinbutton")).toHaveValue(0.75);
  expect(screen.getByRole("img")).toHaveAttribute("src", latestFrame);
  expect(preview.mock.calls).toEqual([[0, path], [0.75, path], [0, "broken.mp4"]]);
  expect(JSON.parse(localStorage.getItem("cipherloom.workspace.v1")!).recent)
    .toEqual([expect.objectContaining({ path, tool: "thumbnail" })]);
});

it("ignores a late preview and prevents capture of invalid timestamps", async () => {
  let finish!: (frame: string) => void;
  const stale = new Promise<string>(resolve => { finish = resolve; });
  openThumbnail(async seconds => seconds === 1 ? stale : latestFrame);
  await screen.findByRole("img");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("preview_frame", { path, seconds: 1 }));
  fireEvent.change(screen.getByRole("slider"), { target: { value: "1.99" } });
  const preview = await screen.findByRole<HTMLImageElement>("img");
  await act(async () => finish("data:image/png;base64,AAAA"));
  expect(preview.src).toContain(latestFrame);
  const time = screen.getByRole("spinbutton");
  expect(time).toHaveValue(1.99);
  for (const value of ["-1", "2.01", ""]) {
    fireEvent.change(time, { target: { value } });
    expect(button("Save frame")).toBeDisabled();
    expect(screen.queryByRole("img")).toBeNull();
  }
  expect(invoke).not.toHaveBeenCalledWith("save_frame", expect.anything());
});

it("keeps a failed preview visible across format changes and retries without reloading", async () => {
  openThumbnail(vi.fn().mockResolvedValueOnce(latestFrame)
    .mockRejectedValueOnce(Error("Codec unavailable")).mockResolvedValue(latestFrame));
  await screen.findByRole("img");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "1" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Codec unavailable");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "jpg" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Codec unavailable");
  expect(button("Save frame")).toBeDisabled();
  fireEvent.click(button("Retry preview"));
  expect(await screen.findByRole("img")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("uses preview time for repeated captures, preserves canceled work and invalidates failed replacements", async () => {
  openThumbnail(async () => latestFrame);
  await screen.findByRole("img");
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "0.625" } });
  await screen.findByRole("img");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "jpg" } });
  fireEvent.click(button("Save frame"));
  await screen.findByText("Saved: out (2).jpg");
  expect(invoke).toHaveBeenCalledWith("preview_frame", { path, seconds: 0.625 });
  expect(invoke).toHaveBeenCalledWith("save_frame", { path, seconds: 0.625, format: "jpg", target: "out.jpg" });
  await act(async () => { fireEvent.click(button("Save frame")); });
  expect(button("Send to")).toBeVisible();
  await act(async () => { fireEvent.click(button("Save frame")); });
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "save_frame")).toHaveLength(2);
  fireEvent.click(button("Open video"));
  expect(await screen.findByRole("alert")).toHaveTextContent("No video stream");
  expect(screen.getByRole("spinbutton")).toHaveValue(0.625);
  expect(screen.getByRole("img")).toBeVisible();
  expect(screen.queryByText("Send to")).toBeNull();
});
