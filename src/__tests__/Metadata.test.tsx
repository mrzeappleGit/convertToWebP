import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import App from "../App";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function mockFile(fail = "", media = false) {
  const path = media ? "test.mp4" : "test.jpg";
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === fail) throw Error("Verification failed");
    return ({
      pick_file: fail === "cancel" ? null : path,
      inspect_input: { path, kind: "file", hasImages: false },
      inspect_metadata: media ? {
        groups: { Container: ["Duration 0:15"], Streams: ["Audio AAC"] },
      } : {
        extension: "jpg", orientation: 6, groups: { GPS: ["Latitude 25"], EXIF: ["Camera Model"] },
      },
      save_file_dialog: "clean.jpg",
      clean_photo: { path: "clean (2).jpg", removed: ["GPSLatitude"], retained: ["Orientation 6"] },
    })[cmd];
  });
}

async function openTool() {
  vi.clearAllMocks();
  render(<App />);
  click("Files & PDFs");
  click("Metadata Inspector");
  await screen.findByRole("heading", { name: "Metadata Inspector" });
  click("Open file");
}

describe("Metadata · Metadata Inspector", () => {
  it.each(["inspect_input", "inspect_metadata", "clean_photo"])("preserves inspection on cancel and hides stale output after %s fails", async failure => {
    mockFile();
    await openTool();
    expect(await screen.findByText("Latitude 25")).toBeVisible();
    expect(screen.getByText(/faces/i)).toBeVisible();
    expect(invoke).not.toHaveBeenCalledWith("clean_photo", expect.anything());
    click("Save cleaned copy");
    expect(await screen.findByText("Saved: clean (2).jpg")).toBeVisible();
    expect(invoke).toHaveBeenCalledWith("clean_photo", { path: "test.jpg", target: "clean.jpg", allowReencode: false });
    expect(screen.getByText("GPSLatitude")).toBeVisible();
    expect(screen.getByText("Orientation 6")).toBeVisible();
    mockFile("cancel");
    await act(async () => click("Open file"));
    expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();
    mockFile(failure);
    click(failure === "clean_photo" ? "Save cleaned copy" : "Open file");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Verification failed/);
    expect(screen.getByText("Latitude 25")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
  });

  it("shows read-only media streams separately", async () => {
    mockFile("", true);
    await openTool();
    expect(await screen.findByText("Audio AAC")).toBeVisible();
    expect(screen.getByText("Duration 0:15")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save cleaned copy" })).toBeNull();
  });

  it("requires an explicit choice before transforming pixels", async () => {
    mockFile();
    await openTool();
    const consent = await screen.findByLabelText(/re-encodes/);
    expect(consent).not.toBeChecked();
    expect(screen.getByText(/lossless.*pixel data/i)).toBeVisible();
    expect(screen.getByText(/ICC.*change.*appearance/i)).toBeVisible();
    fireEvent.click(consent);
    expect(screen.queryByText(/lossless/i)).toBeNull();
    expect(screen.getByText(/ICC.*change.*appearance/i)).toBeVisible();
    click("Save cleaned copy");
    await screen.findByText("Saved: clean (2).jpg");
    expect(invoke).toHaveBeenCalledWith("clean_photo", expect.objectContaining({ allowReencode: true }));
  });
});
