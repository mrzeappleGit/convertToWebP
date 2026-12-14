import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VideoTrimmer } from "../components/VideoTrimmer";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const seek = (ms: number) => fireEvent.change(screen.getByLabelText("Video timeline"), { target: { value: String(ms) } });
const join = vi.fn();
let path: string | null;
let target: string | null;

beforeEach(() => {
  vi.resetAllMocks();
  path = "one.mp4";
  target = "out.mp4";
  join.mockResolvedValue("out (2).mp4");
  calls.mockImplementation(async (command, args) => {
    if (command === "queue_sources") return queueSources(args);
    if (command === "queue_begin" || command === "queue_end") return;
    if (command === "pick_file") return path;
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "save_file_dialog") return target;
    if (command === "media_info") return args?.path === "one.mp4"
      ? { width: 640, height: 360, duration: 5, hasAudio: true }
      : { width: 360, height: 640, duration: 2, hasAudio: false };
    if (command === "preview_frame") {
      if (args?.path === "bad.mp4") throw Error("Cannot decode");
      return String(args?.path) + "-" + args?.seconds;
    }
    if (command === "join_ranges") return join(args);
  });
});

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="trim" active><VideoTrimmer /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open video");
  expect(await screen.findByRole("img")).toHaveAttribute("src", "one.mp4-0");
}

describe("VideoTrimmer · Video Trimmer", () => {
  it("previews, marks, splits and reorders the selected ranges in milliseconds", async () => {
    await open();
    seek(525);
    click("Mark in");
    seek(3525);
    click("Mark out");
    seek(1525);
    await waitFor(() => expect(screen.getByRole("img")).toHaveAttribute("src", "one.mp4-1.525"));
    click("Split");
    click("Delete clip");
    path = "two.mov";
    click("Add video");
    await screen.findByText(/two.mov/);
    click("Move earlier");
    expect(screen.getByText(/360 × 640 px.*30 fps/)).toHaveTextContent("3.000 s");
    expect(join).not.toHaveBeenCalled();
    click("Export MP4");
    await screen.findByText("Saved: out (2).mp4");
    expect(calls).toHaveBeenCalledWith("queue_sources", { paths: ["two.mov", "one.mp4"] });
    expect(join).toHaveBeenCalledWith({ target, job: expect.stringMatching(/^q-/), clips: [
      { path: "two.mov", start: 0, end: 2000 },
      { path: "one.mp4", start: 525, end: 1525 },
    ] });
    seek(500);
    click("Mark in");
    expect(screen.queryByText("Send to")).toBeNull();
  });

  it("blocks empty cuts and protects edits even when replacement fails", async () => {
    await open();
    expect(button("Split")).toBeDisabled();
    expect(button("Mark out")).toBeDisabled();
    seek(5000);
    expect(button("Mark in")).toBeDisabled();
    seek(2000);
    click("Mark out");
    expect(button("Split")).toBeDisabled();
    path = "bad.mp4";
    click("Open video");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    expect(screen.getByText(/2.000 s.*30 fps|30 fps.*2.000 s/)).toBeVisible();
    click("Export MP4");
    await screen.findByText("Send to");
    path = target = null;
    await act(async () => click("Open video"));
    await act(async () => click("Add video"));
    await act(async () => click("Export MP4"));
    expect(button("Send to")).toBeVisible();
    path = "bad.mp4";
    click("Open video");
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot decode");
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText(/one.mp4/)).toBeVisible();
    expect(screen.getByText(/2.000 s.*30 fps|30 fps.*2.000 s/)).toBeVisible();
  });

  it("ignores late frame responses and cancels only the active export", async () => {
    await open();
    let finish!: () => void;
    calls.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve("old"); }));
    seek(300);
    await waitFor(() => expect(finish).toBeDefined());
    seek(400);
    await waitFor(() => expect(screen.getByRole("img")).toHaveAttribute("src", "one.mp4-0.4"));
    await act(async () => finish());
    expect(screen.getByRole("img")).toHaveAttribute("src", "one.mp4-0.4");
    join.mockImplementationOnce(() => new Promise((_,reject) => { finish = () => reject(Error("Canceled")); }));
    click("Export MP4");
    await waitFor(() => expect(join).toHaveBeenCalled());
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job: join.mock.calls[0][0].job });
    expect(button("Open video")).toBeDisabled();
    await act(async () => finish());
    expect(screen.queryByText("Send to")).toBeNull();
    expect(button("Export MP4")).toBeEnabled();
  });
});
