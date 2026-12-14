import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Thumbnail } from "../components/Thumbnail";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";
import { ToolContext } from "../workspace/session";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const button = (name: string) => screen.getByRole("button", { name });
const latestFrame = "data:image/png;base64,AQID";
const path = "portrait.mp4";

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
