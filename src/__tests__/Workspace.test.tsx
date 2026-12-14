import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import App from "../App";
import { changeTab, type Tabs } from "../workspace/tabs";

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const key = "cipherloom.workspace.v1";

afterEach(() => vi.unstubAllGlobals());

describe("Workspace", () => {
  it("keeps stable order and selects the last active survivor after closing", () => {
    let tabs: Tabs = { active: null, opened: [], mru: [], page: "Home" };
    tabs = changeTab(tabs, { open: "text" });
    tabs = changeTab(tabs, { open: "crop" });
    tabs = changeTab(tabs, { open: "svg" });
    tabs = changeTab(tabs, { open: "text" });
    expect(tabs.opened).toEqual(["text", "crop", "svg"]);
    tabs = changeTab(tabs, { close: "crop" });
    expect(tabs.active).toBe("text");
    tabs = changeTab(tabs, { close: "text" });
    expect(tabs.active).toBe("svg");
    tabs = changeTab(tabs, { close: "svg" });
    expect(tabs).toEqual({ active: null, opened: [], mru: [], page: "Home" });
  });

  it("filters by category, stars independently, and shows all favorites beyond four", () => {
    render(<App />);
    click("Video");
    expect(button("Video Converter")).toBeVisible();
    expect(button("Video Compressor")).toBeVisible();
    expect(screen.queryByText("Image Crop")).toBeNull();
    click("Favorite Video Converter");
    expect(screen.queryByRole("tab")).toBeNull();
    click("Home");
    expect(screen.queryByText("Video Converter")).toBeNull();
    click("Favorites");
    expect(button("Video Converter")).toBeVisible();
    for (const name of ["Video Converter", "Video Compressor", "Image Crop", "File Renamer", "Image Converter"]) {
      click("Unfavorite " + name);
    }
    click("Home");
    expect(screen.getByText(/select the star/i)).toBeVisible();
    click("All tools");
    expect(screen.getAllByRole("button", { name: /^Favorite / })).toHaveLength(32);
  });

  it("opens Automatic Captions from Video without transcribing", async () => {
    render(<App />);
    click("Video");
    click("Automatic Captions");
    expect(await screen.findByRole("heading", { name: "Automatic Captions" })).toBeVisible();
    expect(button("Open media")).toBeEnabled();
    expect(button("Transcribe")).toBeDisabled();
  });

  it("opens Watermark Studio from Images without starting an export", async () => {
    render(<App />);
    click("Images");
    click("Watermark Studio");
    expect(await screen.findByRole("heading", { name: "Watermark Studio" })).toBeVisible();
    expect(button("Open image")).toBeEnabled();
    expect(button("Export PNGs")).toBeDisabled();
  });

  it("opens Audio Converter from Audio with an empty queue and leaves Audio Extractor in Video", async () => {
    render(<App />);
    click("Video");
    expect(button("Audio Extractor")).toBeVisible();
    click("Audio");
    expect(screen.queryByText("Audio Extractor")).toBeNull();
    click("Audio Converter");
    expect(await screen.findByRole("heading", { name: "Audio Converter" })).toBeVisible();
    expect(button("Open audio")).toBeEnabled();
    expect(button("Run")).toBeDisabled();
  });

  it("opens Video Trimmer from Video without exporting", async () => {
    render(<App />);
    click("Video");
    click("Video Trimmer");
    expect(await screen.findByRole("heading", { name: "Video Trimmer" })).toBeVisible();
    expect(button("Open video")).toBeEnabled();
    expect(button("Export MP4")).toBeDisabled();
  });

  it("opens Social Media Resizer from Images without exporting", async () => {
    render(<App />);
    click("Images");
    click("Social Media Resizer");
    expect(await screen.findByRole("heading", { name: "Social Media Resizer" })).toBeVisible();
    expect(button("Open photo")).toBeEnabled();
    expect(button("Export PNGs")).toBeDisabled();
  });

  it("opens Screenshot Editor from Images without capturing", async () => {
    render(<App />);
    click("Images");
    click("Screenshot Editor");
    expect(await screen.findByRole("heading", { name: "Screenshot Editor" })).toBeVisible();
    expect(button("Capture region")).toBeEnabled();
    expect(screen.queryByLabelText("Capture preview")).toBeNull();
  });

  it("opens Background Remover from Images without starting segmentation", async () => {
    render(<App />);
    click("Images");
    click("Background Remover");
    expect(await screen.findByRole("heading", { name: "Background Remover" })).toBeVisible();
    expect(button("Open photo")).toBeEnabled();
    expect(button("Run")).toBeDisabled();
  });

  it("opens PDF Toolkit from Files & PDFs without starting an export", async () => {
    render(<App />);
    click("Files & PDFs");
    click("PDF Toolkit");
    expect(await screen.findByRole("heading", { name: "PDF Toolkit" })).toBeVisible();
    expect(button("Open PDF")).toBeEnabled();
    expect(button("Export PDF")).toBeDisabled();
  });

  it("opens Image Comparison from Images with two empty slots", async () => {
    render(<App />);
    click("Images");
    click("Image Comparison");
    expect(await screen.findByRole("heading", { name: "Image Comparison" })).toBeVisible();
    expect(button("Open A")).toBeEnabled();
    expect(button("Open B")).toBeEnabled();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("opens Metadata Inspector from Files & PDFs with no automatic export", async () => {
    render(<App />);
    click("Files & PDFs");
    click("Metadata Inspector");
    expect(await screen.findByRole("heading", { name: "Metadata Inspector" })).toBeVisible();
    expect(button("Open file")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save cleaned copy" })).toBeNull();
  });

  it("opens Screen Color Picker from Design without capturing", async () => {
    render(<App />);
    click("Design");
    click("Screen Color Picker");
    expect(await screen.findByRole("heading", { name: "Screen Color Picker" })).toBeVisible();
    expect(button("Capture desktop")).toBeEnabled();
    expect(screen.queryByAltText("Sampling preview")).toBeNull();
  });

  it("opens SVG Optimizer from Design without starting a job", async () => {
    render(<App />);
    click("Design");
    click("SVG Optimizer");
    expect(await screen.findByRole("heading", { name: "SVG Optimizer" })).toBeVisible();
    expect(button("Open SVG")).toBeEnabled();
    expect(button("Optimize")).toBeDisabled();
  });

  it("opens Diff Checker from Developer with two empty drafts", async () => {
    render(<App />);
    click("Developer");
    click("Diff Checker");
    expect(await screen.findByRole("heading", { name: "Diff Checker" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Left text" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Right text" })).toHaveValue("");
    expect(button("Compare")).toBeDisabled();
  });

  it("opens the Code Formatter from Developer without starting a job", async () => {
    render(<App />);
    click("Developer");
    click("Code Formatter");
    expect(await screen.findByRole("heading", { name: "Code Formatter" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Output" })).toHaveValue("");
    expect(button("Format")).toBeDisabled();
  });

  it("keeps a single instance and retains text while hidden", async () => {
    render(<App />);
    click("Text");
    click("Text Formatter");
    const input = await screen.findByPlaceholderText("Type or paste text here…");
    fireEvent.change(input, { target: { value: "keep me" } });
    click("Go Home");
    expect(input).not.toBeVisible();
    click("Text");
    click("Text Formatter");
    expect(screen.getAllByRole("tab", { name: "Text Formatter" })).toHaveLength(1);
    expect(input).toBeVisible();
    expect(input).toHaveValue("keep me");
    fireEvent.change(input, { target: { value: "" } });
    click("Close Text Formatter");
    expect(input).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Home" })).toBeVisible();
  });

  it("switches by keyboard and closes a background tab without leaving the active tool", async () => {
    render(<App />);
    click("Text");
    click("Text Formatter");
    const input = await screen.findByPlaceholderText("Type or paste text here…");
    click("Images");
    click("Image Crop");
    const crop = screen.getByRole("tab", { name: "Image Crop" });
    expect(crop).toHaveFocus();
    fireEvent.keyDown(crop, { key: "ArrowLeft" });
    const text = screen.getByRole("tab", { name: "Text Formatter" });
    expect(text).toHaveFocus();
    click("Close Image Crop");
    expect(text).toHaveFocus();
    expect(text).toHaveAttribute("aria-selected", "true");
    expect(input).toBeVisible();
  });

  it("shows three recent inputs and lets users remove, clear, or disable history", () => {
    const recent = [1, 2, 3, 4].map(at => ({ path: "C:\\files\\" + at + ".png", tool: "crop", at }));
    localStorage.setItem(key, JSON.stringify({ recent }));
    render(<App />);
    expect(screen.getByText("4.png")).toBeVisible();
    expect(screen.queryByText("1.png")).toBeNull();
    click("Recent");
    expect(screen.getByText("1.png")).toBeVisible();
    click("Remove 2.png from recent files");
    expect(screen.queryByText("2.png")).toBeNull();
    click("Clear recent files");
    expect(screen.getByText(/no recent files/i)).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", { name: "Remember recent files" }));
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ recent: [], history: false });
  });

  it("retains the manual collapse preference", () => {
    const { unmount } = render(<App />);
    click("Collapse sidebar");
    unmount();
    render(<App />);
    click("Expand sidebar");
    expect(button("Collapse sidebar")).toBeVisible();
  });

  it("uses a temporary drawer below 1000 pixels and returns focus on Escape", () => {
    vi.stubGlobal("innerWidth", 999);
    render(<App />);
    const drawerButton = button("Open navigation");
    expect(drawerButton).toBeVisible();
    fireEvent.click(drawerButton);
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    expect(within(drawer).getByText("Images")).toBeVisible();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(drawerButton).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.stubGlobal("innerWidth", 1000);
    fireEvent.resize(window);
    expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
    expect(within(screen.getByRole("navigation")).getByText("Images")).toBeVisible();
  });
});
