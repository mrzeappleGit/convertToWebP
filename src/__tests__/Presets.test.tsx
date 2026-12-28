import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { tools, type ToolId } from "../workspace/catalog";
import { GuardContext } from "../workspace/guards";
import { FileRenamer } from "../components/FileRenamer";
import { Metadata } from "../components/Metadata";
import { TextFormatter } from "../components/TextFormatter";
import { invoke } from "../invoke";
import { panelOptions, presetOptions, hasPresets, type Options } from "../automation/options";
import { saveRecord, listRecords, type LibraryRecord } from "../automation/library";
import { Presets } from "../automation/Presets";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const examples: Record<ToolId, Options | null> = {
  converter: { format: "WebP", quality: 82, resizePercent: 50 }, crop: { aspect: "1:1" },
  favicon: { solid: true }, compare: { fit: false }, background: { format: "webp" },
  screenshot: { kind: "redact" }, social: { variants: [
    { label: "Story", width: "900", height: "1600", fit: true, color: "#123456" },
  ] }, watermark: { scale: "20" }, video: { fmt: "webm", vc: "VP9" },
  vcompress: { size: "25" }, thumbnail: { format: "jpg" }, gif: { fps: "12" }, audio: { bitrate: 192 },
  trim: null, captions: { language: "es" }, audioconvert: { format: "wav", channels: 2 },
  svg: { strokeWidth: 1.5 }, svgopt: { precision: 4 }, palette: { count: 6 }, picker: null,
  gradient: { kind: "radial" }, contrast: null,
  renamer: { prefix: "img-", suffix: "-thumb", slug: true, caseMode: "lowercase" },
  pdf: { fmt: "JPEG" }, pdfkit: { reduce: false }, metadata: { allowReencode: false }, comments: null, zip: null,
  text: { mode: "camelCase" }, json: { indent: "\t" }, code: { lang: "css", indent: "4" },
  diff: { ignoreSpace: true }, base64: { dataUrl: true }, qr: { correction: "M" },
};

const records = new Map<string, LibraryRecord>();
beforeEach(() => {
  records.clear();
  vi.mocked(invoke).mockReset().mockImplementation(async (command, payload) => {
    const entry = payload as LibraryRecord;
    switch (command) {
      case "save_record": records.set(entry.id, structuredClone(entry)); return;
      case "list_records": return [...records.values()];
      case "load_record": return records.get(entry.id);
      case "delete_record": records.delete(entry.id); return;
      default: throw Error(command);
    }
  });
});

describe("Presets · Custom Presets", () => {
  it.each(tools)("only accepts reusable settings for $name", ({ id }) => {
    const sample = examples[id];
    expect(hasPresets(id)).toBe(!!sample);
    const filtered = presetOptions(id, { ...sample, path: "a", src: "b", dest: "x", text: "secret",
      logo: { path: "private" }, x: 8, focus: [1, 2], queue: ["a"], selected: 3, ranges: "1-9" });
    expect(filtered).toEqual(sample ?? {});
    if (sample) expect(() => presetOptions(id, { [Object.keys(sample)[0]]: null })).toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(tools)("applies $name by value in steps, hiding unsupported controls", async ({ id }) => {
    const sample = examples[id];
    const apply = vi.fn();
    render(<Presets step tool={id} draft={{}} apply={apply} />);
    if (!sample) {
      expect(screen.queryByText("Custom Presets")).toBeNull();
      return;
    }
    const value = { name: "Test", tool: id, options: sample };
    records.set("good", { id: "good", version: 1, value });
    records.set("older", { id: "older", version: 0, value });
    records.set("invalid", { id: "invalid", version: 1,
      value: { ...value, options: { [Object.keys(sample)[0]]: null } } });
    fireEvent.click(screen.getByText("Custom Presets"));
    const button = await screen.findByText("Apply");
    vi.mocked(invoke).mockClear();
    fireEvent.click(button);
    await waitFor(() => expect(apply).toHaveBeenCalledWith(sample));
    expect(apply.mock.calls[0][0]).not.toBe(sample);
    expect(invoke).not.toHaveBeenCalled();
    expect(records.size).toBe(3);
  });

  it("validates joint limits and strips nested selection data by value", () => {
    expect(() => presetOptions("crop", { aspect: "2:0" })).toThrow();
    expect(() => presetOptions("renamer", { prefix: "../" })).toThrow();
    expect(() => presetOptions("video", { fmt: "mp4", vc: "VP9" })).toThrow();
    expect(() => presetOptions("audioconvert", { format: "ogg", bitrate: 320 })).toThrow();
    expect(() => presetOptions("converter", { quality: 120 })).toThrow();
    const variant = { label: "Story", width: "900", height: "1600", fit: true, color: "#123456", selected: true, focus: [1, 2] };
    const result = presetOptions("social", { variants: [variant] });
    variant.width = "1";
    expect(result).toEqual(examples.social);
  });

  it("rejects AAC in WebM presets and partial updates to WebM settings", () => {
    const webm = { fmt: "webm", vc: "VP9", ac: "Opus", crf: 31, res: "original" };
    expect(presetOptions("video", webm)).toEqual(webm);
    expect(() => presetOptions("video", { ...webm, ac: "AAC" })).toThrow();
    expect(() => panelOptions("video", webm, { ac: "AAC" })).toThrow();
    expect(() => panelOptions("video", { ...webm, fmt: "mp4", vc: "H.264", ac: "AAC" },
      { fmt: "webm", vc: "VP9" })).toThrow();
  });

  it("rejects incompatible records without rewriting them", async () => {
    const value = { name: "Bad", tool: "crop", options: { aspect: "1:1" } };
    records.set("old", { id: "old", version: 0, value });
    records.set("bad", { id: "bad", version: 1, value: { ...value, options: { quality: -1 } } });
    records.set("unknown", { id: "unknown", version: 1, value: { ...value, options: { path: "a" } } });
    expect(await listRecords("presets")).toEqual([]);
    await expect(saveRecord("presets", "new", 2, value)).rejects.toThrow();
    await expect(saveRecord("presets", "new", 1, { ...value, options: { quality: NaN } })).rejects.toThrow();
    expect(records.size).toBe(3);
  });

  it("saves and applies legacy panel settings through the guard without executing any action", async () => {
    const guard = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<GuardContext.Provider value={guard}><TextFormatter /></GuardContext.Provider>);
    fireEvent.change(screen.getByPlaceholderText(/Type or paste/), { target: { value: "Secret data" } });
    fireEvent.click(screen.getByText("UPPERCASE"));
    fireEvent.click(screen.getByText("Custom Presets"));
    fireEvent.change(await screen.findByLabelText("Preset name"), { target: { value: "Loud" } });
    fireEvent.click(screen.getByText("Save new"));
    await screen.findByText("Loud");
    expect([...records.values()][0].value).toEqual({ name: "Loud", tool: "text", options: { mode: "UPPERCASE" } });
    fireEvent.click(screen.getByText("Close"));
    fireEvent.click(screen.getByText("lowercase"));
    fireEvent.click(screen.getByText("Custom Presets"));
    const apply = await screen.findByText("Apply");
    vi.mocked(invoke).mockClear();
    fireEvent.click(apply);
    await waitFor(() => expect(guard).toHaveBeenCalledWith("replace", "text"));
    expect(screen.getByText("secret data")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Apply"));
    await screen.findByText("SECRET DATA");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("changes naming rules while leaving the chosen folder and files alone", async () => {
    localStorage.setItem("cipherloom.renamer.folderPath", JSON.stringify("private-folder"));
    await saveRecord("presets", "rename", 1, { name: "Images", tool: "renamer", options: examples.renamer });
    render(<FileRenamer />);
    fireEvent.click(screen.getByText("Custom Presets"));
    const apply = await screen.findByText("Apply");
    vi.mocked(invoke).mockClear();
    fireEvent.click(apply);
    await screen.findByDisplayValue("img-");
    expect(screen.getByDisplayValue("private-folder")).toBeVisible();
    expect(screen.getByDisplayValue("-thumb")).toBeVisible();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("leaves the re-encoding warning visible and waits for an explicit cleaned export", async () => {
    await saveRecord("presets", "rotate", 1, { name: "Rotate", tool: "metadata", options: { allowReencode: true } });
    vi.mocked(invoke).mockResolvedValueOnce("private.jpg")
      .mockResolvedValueOnce({ path: "private.jpg", kind: "file", hasImages: false })
      .mockResolvedValueOnce({ extension: "jpg", orientation: 6, groups: {} });
    render(<Metadata />);
    fireEvent.click(screen.getByText("Open file"));
    const permission = await screen.findByLabelText(/re-encodes/);
    expect(permission).not.toBeChecked();
    fireEvent.click(screen.getByText("Custom Presets"));
    const apply = await screen.findByText("Apply");
    vi.mocked(invoke).mockClear();
    fireEvent.click(apply);
    await waitFor(() => expect(permission).toBeChecked());
    expect(screen.getByText(/re-encodes/)).toBeVisible();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("updates, duplicates, renames and removes named settings independently", async () => {
    await saveRecord("presets", "item", 1, { name: "Square", tool: "crop", options: { aspect: "1:1" } });
    const apply = vi.fn();
    render(<Presets step tool="crop" draft={{ aspect: "16:9", path: "private" }} apply={apply} />);
    fireEvent.click(screen.getByText("Custom Presets"));
    fireEvent.click(await screen.findByText("Duplicate"));
    await screen.findByText("Square copy");
    expect(records.size).toBe(2);
    const group = (name: string) => within(screen.getByRole("group", { name }));
    fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: "Wide" } });
    fireEvent.click(group("Square").getByText("Rename"));
    await screen.findByText("Wide");
    fireEvent.click(group("Wide").getByText("Update"));
    await waitFor(() => expect(records.get("item")?.value.options).toEqual({ aspect: "16:9" }));
    fireEvent.click(group("Wide").getByText("Delete"));
    fireEvent.click(screen.getByText("Confirm delete"));
    await waitFor(() => expect(records.size).toBe(1));
    fireEvent.click(group("Square copy").getByText("Apply"));
    await waitFor(() => expect(apply).toHaveBeenCalledWith({ aspect: "1:1" }));
  });
});
