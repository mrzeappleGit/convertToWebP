import { queueSources } from "./queueFixture";
import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { ImageConverter } from "../components/ImageConverter";
import { invoke } from "../invoke";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
vi.mock("../invoke", () => ({ invoke: vi.fn() }));

describe("ImageConverter", () => {
  it("renders all sections", () => {
    render(<ImageConverter />);
    expect(screen.getByText("Source")).toBeInTheDocument();
    expect(screen.getByText("Destination")).toBeInTheDocument();
    expect(screen.getByText("Output Format")).toBeInTheDocument();
    expect(screen.getByText("Options")).toBeInTheDocument();
    expect(screen.getByText("Preview")).toBeInTheDocument();
    expect(screen.getByText("Queue")).toBeInTheDocument();
  });

  it("renders all format pills", () => {
    render(<ImageConverter />);
    expect(screen.getByText("WebP")).toBeInTheDocument();
    expect(screen.getByText("PNG")).toBeInTheDocument();
    expect(screen.getByText("JPEG")).toBeInTheDocument();
    expect(screen.getByText("AVIF")).toBeInTheDocument();
    expect(screen.getByText("TIFF")).toBeInTheDocument();
    expect(screen.getByText("BMP")).toBeInTheDocument();
    expect(screen.getByText("GIF")).toBeInTheDocument();
    expect(screen.getByText("ICO")).toBeInTheDocument();
  });

  it("renders option checkboxes", () => {
    render(<ImageConverter />);
    expect(screen.getByText("Convert")).toBeInTheDocument();
    expect(screen.getByText("Compress")).toBeInTheDocument();
    expect(screen.getByText(/Rename to slug/)).toBeInTheDocument();
    expect(screen.getByText("Resize")).toBeInTheDocument();
  });

  it("shows quality slider when Compress is checked", () => {
    render(<ImageConverter />);
    // Compress is checked by default
    expect(screen.getByText(/Quality target/)).toBeInTheDocument();
    expect(screen.getByText("82%")).toBeInTheDocument();
  });

  it("shows size mode pills when Compress is checked", () => {
    render(<ImageConverter />);
    expect(screen.getByText("Quality")).toBeInTheDocument();
    expect(screen.getByText("Target size")).toBeInTheDocument();
  });

  it("switches to target size mode with KB/MB units", () => {
    render(<ImageConverter />);
    fireEvent.click(screen.getByText("Target size"));
    expect(screen.getByText(/Max size per image/)).toBeInTheDocument();
    expect(screen.getByText("KB")).toBeInTheDocument();
    expect(screen.getByText("MB")).toBeInTheDocument();
    expect(screen.queryByText(/Quality target/)).not.toBeInTheDocument();
  });

  it("defaults to 200 KB in target size mode", () => {
    render(<ImageConverter />);
    fireEvent.click(screen.getByText("Target size"));
    expect(screen.getByDisplayValue("200")).toBeInTheDocument();
    expect(screen.getByText("KB").className).toContain("active");
  });

  it("switches back to quality mode", () => {
    render(<ImageConverter />);
    fireEvent.click(screen.getByText("Target size"));
    fireEvent.click(screen.getByText("Quality"));
    expect(screen.getByText(/Quality target/)).toBeInTheDocument();
    expect(screen.queryByText(/Max size per image/)).not.toBeInTheDocument();
  });

  it("shows resize slider when Resize is checked", () => {
    render(<ImageConverter />);
    // Click Resize checkbox
    fireEvent.click(screen.getByText("Resize"));
    expect(screen.getByText(/Scale relative/)).toBeInTheDocument();
  });

  it("has the Run button", () => {
    render(<ImageConverter />);
    expect(screen.getByText(/Run/)).toBeInTheDocument();
  });

  it("Run button is disabled without source/dest paths", () => {
    render(<ImageConverter />);
    const btn = screen.getByText(/Run/).closest("button");
    expect(btn).toBeDisabled();
  });

  it("shows the savings and file count returned by the native converter", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ path: "/photo.png", kind: "file", hasImages: false })
      .mockResolvedValueOnce([{ path: "/photo.png", name: "photo.png", size: 4096 }])
      .mockImplementationOnce(async (_, args) => queueSources(args))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({
        filesProcessed: 1, totalFiles: 1, inputSizeBytes: 4096, outputSizeBytes: 1024,
        outputPaths: ["/out/photo.webp"],
      }).mockResolvedValueOnce(undefined);
    render(<ImageConverter />);
    fireEvent.change(screen.getByPlaceholderText(/Drop a folder/), { target: { value: "/photo.png" } });
    fireEvent.change(screen.getByPlaceholderText("Output folder"), { target: { value: "/out" } });
    expect(invoke).not.toHaveBeenCalledWith("list_source_files", expect.anything());
    fireEvent.blur(screen.getByPlaceholderText(/Drop a folder/));
    await screen.findByText("photo.png");
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await screen.findByText("100%");
    expect(screen.getByText(/saved 75%/)).toBeVisible();
    expect(screen.getByText(/saved 75%/)).toHaveTextContent("1 file · saved 75% (4 KB input)");
  });

  it("shows progress bar", () => {
    const { container } = render(<ImageConverter />);
    expect(container.querySelector(".wwk-progress")).toBeInTheDocument();
  });

  it("waits for a restored queue before Run, and clears the queue when the path is erased", async () => {
    localStorage.setItem("cipherloom.converter.sourcePath", JSON.stringify("saved.jpg"));
    localStorage.setItem("cipherloom.converter.destPath", JSON.stringify("out"));
    let finish!: () => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve([{ name: "saved.jpg", size: 200 }]);
    }));
    render(<ImageConverter />);
    const run = screen.getByRole("button", { name: /Run/ });
    const field = screen.getByPlaceholderText(/Drop a folder/);
    expect(run).toBeDisabled();
    expect(field).toBeEnabled();
    await act(async () => { finish(); });
    expect(screen.getByText("saved.jpg")).toBeVisible();
    expect(run).toBeEnabled();
    fireEvent.change(field, { target: { value: "" } });
    await act(async () => { fireEvent.blur(field); });
    expect(screen.queryByText("saved.jpg")).toBeNull();
    expect(field).toHaveValue("");
    expect(localStorage.getItem("cipherloom.converter.sourcePath")).toBe(JSON.stringify(""));
    expect(run).toBeDisabled();
  });
});
