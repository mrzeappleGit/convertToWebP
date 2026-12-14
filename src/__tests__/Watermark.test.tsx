import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Watermark } from "../components/Watermark";
import { invoke } from "../invoke";
import { SessionProvider, ToolProvider } from "../workspace/SessionProvider";
import { InputProvider } from "../workspace/InputProvider";
import { InputChooserProvider } from "../workspace/InputChooser";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const preview = vi.fn();
const apply = vi.fn();
let pick: string | null;
let batch: string[];
let fonts: string[];

beforeEach(() => {
  vi.resetAllMocks();
  pick = "one.jpg";
  batch = ["two.bmp", "three.png"];
  fonts = ["Arial", "Verdana"];
  preview.mockResolvedValue("preview");
  apply.mockImplementation(async args => args.target);
  calls.mockImplementation(async (command, args) => {
    if (command === "queue_sources") return queueSources(args);
    if (command === "queue_begin" || command === "queue_end") return;
    if (command === "pick_file") return pick;
    if (command === "pick_watermark_images") return batch;
    if (command === "pick_folder") return "C:\\Output";
    if (command === "installed_fonts") return fonts;
    if (command === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (command === "watermark_info") {
      if (args?.path === "bad.jpg") throw Error("Invalid image");
      return { width: 480, height: 270, hash: "hash-" + args?.path };
    }
    if (command === "preview_watermark") return preview(args);
    if (command === "apply_watermark") return apply(args);
  });
});

async function open() {
  render(<SessionProvider><InputProvider><InputChooserProvider>
    <ToolProvider id="watermark" active><Watermark /></ToolProvider>
  </InputChooserProvider></InputProvider></SessionProvider>);
  click("Open image");
  await screen.findByText("one.jpg");
}

describe("Watermark · Watermark Studio", () => {
  it("previews the exact text settings, guards edits and publishes separate actual paths", async () => {
    await open();
    click("Add images");
    await screen.findByText("three.png");
    change("Watermark text", "Studio");
    change("Font", "Verdana");
    change("Text color", "#224466");
    change("Placement", "topLeft");
    change("Width (%)", "25");
    change("Opacity (%)", "50");
    change("Horizontal margin (px)", "30");
    await screen.findByAltText("Watermark preview");
    const settings = { mark: { kind: "text", font: "Verdana", text: "Studio", color: [34,68,102] },
      anchor: "topLeft", marginX: 30, marginY: 24, scale: 25, opacity: 50 };
    expect(preview.mock.lastCall?.[0].settings).toEqual(settings);
    expect(apply).not.toHaveBeenCalled();
    click("Open image");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    apply.mockResolvedValueOnce("C:\\Output\\one-watermarked (2).png").mockRejectedValueOnce(Error("Disk full"));
    click("Export PNGs");
    const outputs = await screen.findByLabelText("Saved output");
    expect(outputs).toHaveValue("C:\\Output\\one-watermarked (2).png");
    expect(outputs.children).toHaveLength(2);
    expect(screen.getByText(/Disk full/)).toBeVisible();
    expect(new Set(apply.mock.calls.map(([args]) => args.job)).size).toBe(3);
    expect(apply.mock.calls[0][0]).toEqual({ path: pick, settings, sourceHash: "hash-one.jpg",
      job: expect.any(String), target: "C:\\Output\\one-watermarked.png" });
    change("Opacity (%)", "60");
    expect(screen.queryByText("Send to")).toBeNull();
  });

  it("reserves distinct batch targets across folders, extensions and filename case", async () => {
    batch = ["C:\\A\\one.png", "C:\\B\\ONE.bmp"];
    await open();
    click("Add images");
    await screen.findByText("ONE.bmp");
    await screen.findByAltText("Watermark preview");
    apply.mockResolvedValueOnce("C:\\Output\\one-watermarked (4).png");
    click("Export PNGs");
    const outputs = await screen.findByLabelText("Saved output");
    expect(apply.mock.calls.map(([args]) => args.target)).toEqual([
      "C:\\Output\\one-watermarked.png",
      "C:\\Output\\one-watermarked (2).png",
      "C:\\Output\\ONE-watermarked (3).png",
    ]);
    expect(outputs).toHaveValue("C:\\Output\\one-watermarked (4).png");
    expect(outputs.children).toHaveLength(3);
  });

  it("keeps a valid logo on picker cancellation or failure and retires stale export actions", async () => {
    fonts = [];
    await open();
    expect(button("Export PNGs")).toBeDisabled();
    pick = "logo.png";
    click("Choose logo");
    await screen.findByAltText("Watermark preview");
    click("Export PNGs");
    await screen.findByText("Send to");
    expect(apply.mock.calls[0][0].settings.mark).toEqual({ kind: "logo", path: pick, hash: "hash-logo.png" });
    pick = null;
    for (const action of ["Open image", "Choose logo"]) await act(async () => click(action));
    expect(button("Send to")).toBeVisible();
    pick = "bad.jpg";
    click("Choose logo");
    await screen.findByText(/Invalid image/);
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText("logo.png")).toBeVisible();
    click("Export PNGs");
    await screen.findByText("Send to");
    click("Open image");
    await screen.findByText(/Invalid image/);
    expect(screen.queryByText("Send to")).toBeNull();
    expect(screen.getByText("one.jpg")).toBeVisible();
  });

  it("ignores old previews, blocks missing fonts and cancels the active export without starting later files", async () => {
    let finish!: () => void;
    preview.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve("obsolete"); }))
      .mockRejectedValueOnce(Error("Missing font"));
    await open();
    await waitFor(() => expect(preview).toHaveBeenCalled());
    change("Watermark text", "New");
    await screen.findByText(/Missing font/);
    await act(async () => finish());
    expect(screen.queryByAltText("Watermark preview")).toBeNull();
    expect(button("Export PNGs")).toBeDisabled();
    change("Font", "Verdana");
    click("Add images");
    await screen.findByText("three.png");
    await screen.findByAltText("Watermark preview");
    apply.mockResolvedValueOnce("one.png").mockImplementationOnce(() => new Promise((_, reject) => {
      finish = () => reject(Error("Canceled"));
    }));
    click("Export PNGs");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    click("Cancel");
    expect(calls).toHaveBeenCalledWith("cancel_job", { job: apply.mock.calls[1][0].job });
    await act(async () => finish());
    expect(apply).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Canceled")).toBeVisible();
    expect(screen.getByText("Skipped")).toBeVisible();
    expect(button("Send to")).toBeVisible();
  });
});
