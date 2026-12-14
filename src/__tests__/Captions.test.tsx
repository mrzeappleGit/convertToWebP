import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Captions } from "../components/Captions";
import { timestamp } from "../components/cues";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { useWorkspace } from "../workspace/session";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const speech = vi.fn();
const scan = vi.fn();
let path: string | null;

beforeEach(() => {
  vi.resetAllMocks();
  path = "one.mp4";
  speech.mockResolvedValue([{ start: 1250, end: 2000, text: "Héllo" }, { start: 32250, end: 34000, text: "Next" }]);
  calls.mockImplementation(async (command, args) => {
    if (command === "queue_sources") return queueSources(args);
    if (command === "queue_begin" || command === "queue_end") return;
    if (command === "pick_file") return path;
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "caption_info") {
      if (args?.path === "long.aac") return scan(args);
      if (args?.path === "bad.mp4") throw Error("No audio");
      return { duration: 42, video: args?.path !== "a.wav", render: args?.path === "one.mp4" };
    }
    if (command === "installed_fonts") return ["Arial"];
    if (command === "transcribe") return speech(args);
    if (command === "preview_captions") return new ArrayBuffer(1);
    if (command === "save_file_dialog") return args?.defaultName;
    if (command === "write_captions") return "out (2)." + args?.format;
  });
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

function CaptionPane() {
  return <div inert={useWorkspace().transferring("captions")}><Captions /></div>;
}

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="captions" active><CaptionPane /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open media");
  await waitFor(() => expect(button("Transcribe")).toBeEnabled());
  expect(speech).not.toHaveBeenCalled();
}

describe("Captions · Automatic Captions", () => {
  it("formats millisecond times and validates edits before writing UTF-8 cues", async () => {
    const srt = timestamp(1250, "srt");
    expect(srt).toContain("00:00:01,250");
    expect(timestamp(1250, "vtt")).toBe("00:00:01.250");
    await open();
    change("Language", "fr");
    click("Transcribe");
    await screen.findByDisplayValue("Héllo");
    expect(speech).toHaveBeenCalledWith({ language: "fr", path, job: expect.any(String) });
    change("Cue 1", "  ");
    expect(button("Export SRT")).toBeDisabled();
    change("Cue 1", "Édit");
    change("Start 2 (ms)", "1999");
    expect(screen.getByText(/overlap/i)).toBeVisible();
    expect(button("Export MP4")).toBeDisabled();
    change("Start 2 (ms)", "2000");
    change("End 2 (ms)", "42001");
    expect(button("Export VTT")).toBeDisabled();
    change("End 2 (ms)", "4000");
    click("Export VTT");
    await screen.findByText("Saved: out (2).vtt");
    expect(calls).toHaveBeenCalledWith("write_captions", expect.objectContaining({ source: path, format: "vtt",
      cues: [{ start: 1250, end: 2000, text: "Édit" }, { start: 2000, end: 4000, text: "Next" }] }));
    change("Position", "top");
    expect(screen.queryByText("Send to")).toBeNull();
    click("Export MP4");
    await screen.findByText("Saved: out (2).mp4");
    expect(calls).toHaveBeenCalledWith("write_captions", expect.objectContaining({
      format: "mp4", style: expect.objectContaining({ position: "top" }) }));
  });

  it.each(["SRT", "VTT"])("protects MP4 style edits after exporting %s until a video is saved", async format => {
    await open();
    if (format === "SRT") change("Position", "top");
    click("Add cue");
    change("Cue 1", "Draft");
    if (format === "VTT") change("Position", "top");
    click("Export " + format);
    await screen.findByText("Send to");
    path = "a.wav";
    click("Open media");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Export MP4");
    await screen.findByText("Saved: out (2).mp4");
    click("Open media");
    await screen.findByTitle("a.wav");
  });

  it.each(["late success", "native cancellation"])("keeps the draft after a canceled duration scan with %s", async result => {
    await open();
    click("Add cue");
    change("Cue 1", "Draft");
    let finish!: () => void;
    scan.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => result === "late success" ? resolve({ duration: 500, video: false, render: false }) : reject("Canceled");
    }));
    path = "long.aac";
    click("Open media");
    await screen.findByRole("alertdialog");
    click("Discard and replace");
    await waitFor(() => expect(scan).toHaveBeenCalled());
    expect(button("Cancel").closest("[inert]")).toBeNull();
    expect(button("Transcribe")).toBeDisabled();
    click("Cancel");
    const { job } = scan.mock.calls[0][0];
    expect(job).toEqual(expect.any(String));
    expect(calls).toHaveBeenCalledWith("cancel_job", { job });
    expect(button("Open media")).toBeDisabled();
    await act(async () => finish());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTitle("one.mp4")).toBeVisible();
    expect(screen.getByDisplayValue("Draft")).toBeVisible();
    expect(button("Open media")).toBeEnabled();
    click("Open media");
    await screen.findByRole("alertdialog");
  });

  it("ties playback to source milliseconds and preserves work through canceled and failed replacement", async () => {
    await open();
    click("Transcribe");
    await screen.findByDisplayValue("Next");
    expect(speech).toHaveBeenCalledWith(expect.objectContaining({ language: null }));
    change("Preview from (ms)", "32000");
    click("Preview");
    const player = await screen.findByLabelText("Caption playback");
    expect(calls).toHaveBeenCalledWith("preview_captions", expect.objectContaining({ start: 32000 }));
    fireEvent.timeUpdate(player, { target: { currentTime: 0.25 } });
    expect(screen.getByLabelText("Current caption")).toHaveTextContent("Next");
    fireEvent.timeUpdate(player, { target: { currentTime: 2 } });
    expect(screen.getByLabelText("Current caption")).toBeEmptyDOMElement();
    click("Open media");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Export SRT");
    await screen.findByText("Send to");
    path = null;
    await act(async () => click("Open media"));
    expect(button("Send to")).toBeVisible();
    path = "bad.mp4";
    click("Open media");
    expect(await screen.findByRole("alert")).toHaveTextContent("No audio");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByDisplayValue("Next")).toBeVisible();
  });

  it.each(["a.wav", "no-ass.mp4"])("keeps text export without MP4 support for %s and cancels inference", async file => {
    path = file;
    await open();
    let reject!: () => void;
    speech.mockImplementationOnce(() => new Promise((_, fail) => { reject = () => fail(Error("Canceled")); }));
    click("Transcribe");
    await waitFor(() => expect(speech).toHaveBeenCalled());
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job: speech.mock.calls[0][0].job });
    await act(async () => reject());
    expect(button("Export SRT")).toBeDisabled();
    click("Transcribe");
    await screen.findByDisplayValue("Next");
    expect(button("Export SRT")).toBeEnabled();
    expect(button("Export MP4")).toBeDisabled();
  });
});
