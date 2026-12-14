import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AudioConverter } from "../components/AudioConverter";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

let progress: (event: { payload: number }) => void;
vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (_: string, cb: typeof progress) => {
  progress = cb;
  return vi.fn();
} }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const select = (name: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const convert = vi.fn();
let path: string | null;
let more: string[] | null;
let folder: string | null;
let formats: string[];

beforeEach(() => {
  vi.resetAllMocks();
  formats = ["mp3", "wav", "aac", "flac", "ogg"];
  path = "voice.wav";
  more = ["song.m4a", "interview.flac"];
  folder = "C:\\Output";
  convert.mockImplementation(async args => args.target);
  calls.mockImplementation(async (command, args) => {
    if (command === "queue_sources") return queueSources(args);
    if (command === "queue_begin" || command === "queue_end") return;
    if (command === "audio_formats") return formats;
    if (command === "pick_file") return path;
    if (command === "pick_audio_files") return more;
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "pick_folder") return folder;
    if (command === "audio_info") {
      if (args?.path === "bad.wav") throw Error("Unreadable audio");
      return { sampleRate: 22050, duration: 5, layout: "stereo", codec: "aac" };
    }
    if (command === "convert_audio") return convert(args);
  });
});

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="audioconvert" active><AudioConverter /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open audio");
  await screen.findByText("voice.wav");
}

describe("AudioConverter · Audio Converter", () => {
  it("queues mixed inputs, reports individual failures and hands off only actual saved paths", async () => {
    await open();
    click("Add files");
    await screen.findByText("interview.flac");
    select("Channels", "1");
    select("Sample rate", "44100");
    select("Bitrate", "160");
    expect(convert).not.toHaveBeenCalled();
    convert.mockResolvedValueOnce("C:\\Output\\voice (2).mp3").mockRejectedValueOnce(Error("Disk error"));
    click("Run");
    const outputs = await screen.findByLabelText("Saved output");
    expect(outputs).toHaveValue("C:\\Output\\voice (2).mp3");
    expect(outputs.children).toHaveLength(2);
    expect(screen.getByText(/Disk error/)).toBeVisible();
    expect(screen.getByText(/C:\\Output\\interview.mp3/)).toBeVisible();
    expect(convert).toHaveBeenCalledTimes(3);
    expect(new Set(convert.mock.calls.map(([args]) => args.job)).size).toBe(3);
    expect(convert.mock.calls[0][0]).toEqual({ path, target: "C:\\Output\\voice.mp3", job: expect.any(String),
      settings: { format: "mp3", channels: 1, sampleRate: 44100, bitrate: 160 } });
    select("Format", "flac");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.queryByLabelText("Bitrate")).toBeNull();
  });

  it("locks bitrate during discovery and resets it for the selected encoder", async () => {
    let discover!: (formats: string[]) => void;
    calls.mockImplementationOnce(() => new Promise(resolve => { discover = resolve; }));
    render(<AudioConverter />);
    const rate = screen.getByLabelText("Bitrate");
    expect(rate).toBeDisabled();
    await act(async () => discover(["mp3", "ogg"]));
    expect(rate).toBeEnabled();
    select("Bitrate", "320");
    select("Format", "ogg");
    expect(rate).toHaveValue("128");
  });

  it("filters by local encoders and preserves edits and outputs across picker cancellation", async () => {
    formats = ["wav"];
    await open();
    expect(screen.getByRole("option", { name: /MP3/ })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Format" })).toHaveValue("wav");
    select("Sample rate", "48000");
    path = "bad.wav";
    click("Open audio");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Run");
    await screen.findByText("Send to");
    expect(convert.mock.calls[0][0].settings).toEqual({ format: "wav", sampleRate: 48000, channels: 2 });
    path = folder = more = null;
    for (const action of ["Open audio", "Add files", "Run"]) await act(async () => click(action));
    expect(button("Send to")).toBeVisible();
    path = "bad.wav";
    click("Open audio");
    expect(await screen.findByRole("alert")).toHaveTextContent("Unreadable audio");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText("voice.wav")).toBeVisible();
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it("stops the active job and leaves later files unstarted after cancellation", async () => {
    await open();
    click("Add files");
    await screen.findByText("song.m4a");
    let finish!: () => void;
    convert.mockResolvedValueOnce("one.mp3").mockImplementationOnce(() => new Promise((_, reject) => {
      finish = () => reject(Error("Canceled"));
    }));
    click("Run");
    await waitFor(() => expect(convert).toHaveBeenCalledTimes(2));
    act(() => progress({ payload: 0.47 }));
    expect(screen.getByRole("progressbar", { name: "song.m4a" })).toHaveAttribute("value", "0.47");
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job: convert.mock.calls[1][0].job });
    expect(button("Run")).toBeDisabled();
    await act(async () => finish());
    expect(button("Run")).toBeEnabled();
    expect(convert).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Canceled")).toBeVisible();
    expect(screen.getByText("Skipped")).toBeVisible();
    expect(button("Send to")).toBeVisible();
  });
});
