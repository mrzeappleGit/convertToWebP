import { queueSources } from "./queueFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkBrand, listKits, resolveKit } from "../automation/brand";
import { Watermark } from "../components/Watermark";
import { Captions } from "../components/Captions";
import { invoke } from "../invoke";
import { SessionProvider } from "../workspace/SessionProvider";
import { GuardContext } from "../workspace/guards";
import { useGuard } from "../workspace/session";
import { Workspace } from "../workspace/Workspace";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => vi.fn() }));
const calls = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const hash = btoa("a".repeat(32));
const logo = { path: "C:\\logo.png", width: 320, height: 80, hash };
const face = { name: "Verdana", family: "Verdana", hash, weight: 400, style: "normal" };
const record = { id: crypto.randomUUID(), version: 1,
  value: { name: "Studio", colors: ["#224466", "#ff0000"], fonts: [face], logo } };
let stored: typeof record;
let missing: string;
let selected: string;

beforeEach(() => {
  vi.resetAllMocks();
  stored = structuredClone(record);
  missing = "";
  selected = logo.path;
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === "queue_sources") return queueSources(args);
    if (cmd === "queue_begin" || cmd === "queue_end") return;
    if (cmd === "list_records") return [stored];
    if (cmd === "load_record") return stored;
    if (cmd === "save_record") stored = args as typeof record;
    if (cmd === "brand_logo") {
      if (missing === "logo") throw Error("Missing logo");
      if (missing === "changed" && args?.hash === hash) throw Error("Logo changed");
      return { ...logo, preview: args?.preview ? "thumbnail" : null };
    }
    if (cmd === "brand_font") {
      if (missing === "font") throw Error("Missing font Verdana");
      if (missing === "replaced font" && args?.hash === hash) throw Error("Font Verdana changed");
      return face;
    }
    if (cmd === "pick_file") return selected;
    if (cmd === "inspect_input") return { path: args?.path, kind: "file" };
    if (cmd === "installed_fonts") return ["Arial", "Verdana"];
    if (cmd === "watermark_info") return { width: 720, height: 480, hash };
    if (cmd === "preview_watermark") return "preview";
    if (cmd === "pick_folder") return "C:\\Output";
    if (cmd === "caption_info") return { duration: 42, render: true, video: true };
    if (cmd === "save_file_dialog") return args?.defaultName;
    if (cmd === "write_captions") return args?.target;
  });
});

describe("BrandKits · Brand Kits", () => {
  it("pins a serializable snapshot independently of edits, renames or deletion and detects replaced assets", async () => {
    const snapshot = await resolveKit(record.id);
    stored.value.colors[0] = "#ffffff";
    stored.value.name = "Updated";
    expect(snapshot.colors[0]).toBe("#224466");
    expect(snapshot.name).toBe("Studio");
    expect((await resolveKit(record.id)).name).toBe("Updated");
    expect(snapshot.logo).toEqual(logo);
    stored.version = 2;
    expect(await listKits()).toEqual([]);
    await expect(resolveKit(record.id)).rejects.toThrow();
    await checkBrand(JSON.parse(JSON.stringify(snapshot)));
    for (const cause of ["changed", "logo", "font"]) {
      missing = cause;
      await expect(checkBrand(snapshot)).rejects.toThrow(new RegExp(cause, "i"));
    }
  });

  it("rejects malformed stored colors and unknown fields before resolving assets", async () => {
    stored.value.colors.push("url(https://invalid.example)");
    await expect(resolveKit(record.id)).rejects.toThrow();
    stored.value.colors.pop();
    Object.assign(stored.value, { future: true });
    expect(await listKits()).toEqual([]);
    expect(calls).not.toHaveBeenCalledWith("brand_logo", expect.anything());
  });

  it("lazy-loads a persistent guarded page and saves only a named reference and fingerprints", async () => {
    let guard!: ReturnType<typeof useGuard>;
    function Probe() { guard = useGuard(); return null; }
    render(<SessionProvider><Workspace onTitle={() => {}} /><Probe /></SessionProvider>);
    expect(calls).not.toHaveBeenCalled();
    click("Brand Kits");
    await screen.findByText("Studio");
    change("Kit name", "Label");
    change("Hex 1", "#123456");
    change("Font 1", "Verdana");
    await waitFor(() => expect(button("Choose logo")).toBeEnabled());
    click("Choose logo");
    await screen.findByAltText("Logo preview");
    click("Home");
    let pending!: Promise<boolean>;
    act(() => { pending = guard("quit"); });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Brand Kits");
    click("Keep editing");
    await expect(pending).resolves.toBe(false);
    click("Brand Kits");
    expect(screen.getByLabelText("Kit name")).toHaveValue("Label");
    click("New kit");
    await screen.findByRole("alertdialog");
    click("Keep editing");
    click("Save kit");
    await screen.findByText("Kit saved.");
    expect(stored.value).toEqual({ name: "Label", colors: ["#123456"], fonts: [face], logo });
    expect(stored.id).not.toBe(record.id);
    expect(await guard("quit")).toBe(true);
  });

  it("keeps a canceled application intact, previews a pinned logo and refuses changed bytes at export", async () => {
    render(<Watermark />);
    click("Open image");
    await screen.findByAltText("Watermark preview");
    click("Brand kit");
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    await screen.findByRole("button", { name: "Apply kit" });
    click("Cancel");
    expect(screen.getByLabelText("Text color")).toHaveValue("#ffffff");
    click("Brand kit");
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply kit" }));
    await screen.findByRole("button", { name: "Clear kit" });
    await screen.findByAltText("Watermark preview");
    expect(calls).toHaveBeenCalledWith("preview_watermark", expect.objectContaining({
      settings: expect.objectContaining({ mark: { kind: "logo", path: logo.path, hash } }),
    }));
    missing = "changed";
    click("Export PNGs");
    expect(await screen.findByText(/logo changed/i)).toBeVisible();
    expect(calls).not.toHaveBeenCalledWith("apply_watermark", expect.anything());
  });

  it("rechecks the kit font after choosing a manual logo and switching back to text", async () => {
    render(<Watermark />);
    click("Open image");
    await screen.findByAltText("Watermark preview");
    click("Brand kit");
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply kit" }));
    await screen.findByRole("button", { name: "Clear kit" });
    selected = "manual.png";
    click("Choose logo");
    await screen.findByRole("button", { name: "manual.png" });
    click("Text");
    expect(screen.getByLabelText("Font")).toHaveValue("Verdana");
    await screen.findByAltText("Watermark preview");
    calls.mockClear();
    missing = "replaced font";
    click("Export PNGs");
    await screen.findByText(/Font Verdana changed/);
    expect(calls).toHaveBeenCalledWith("brand_font", { name: "Verdana", hash });
    expect(calls).not.toHaveBeenCalledWith("apply_watermark", expect.anything());
    click("manual.png");
    await screen.findByAltText("Watermark preview");
    click("Export PNGs");
    await waitFor(() => expect(calls).toHaveBeenCalledWith("apply_watermark", expect.objectContaining({
      settings: expect.objectContaining({ mark: { kind: "logo", path: "manual.png", hash } }),
    })));
    expect(calls).not.toHaveBeenCalledWith("brand_logo", expect.anything());
  });

  it("preserves manual settings when the replacement guard rejects the approved style", async () => {
    const guard = vi.fn(async () => false);
    render(<GuardContext.Provider value={guard}><Watermark /></GuardContext.Provider>);
    click("Open image");
    await screen.findByAltText("Watermark preview");
    change("Text color", "#00ff00");
    click("Brand kit");
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply kit" }));
    await waitFor(() => expect(guard).toHaveBeenCalledWith("replace", "watermark"));
    click("Cancel");
    expect(screen.getByLabelText("Text color")).toHaveValue("#00ff00");
    expect(screen.queryByRole("button", { name: "Clear kit" })).toBeNull();
  });

  it("applies the chosen caption style, blocks a missing font for MP4 and permits SRT", async () => {
    selected = "movie.mp4";
    render(<Captions />);
    click("Open media");
    fireEvent.click(await screen.findByRole("button", { name: "Brand kit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Studio" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply kit" }));
    await waitFor(() => expect(screen.getByLabelText("Font")).toHaveValue("Verdana"));
    expect(screen.getByLabelText("Color")).toHaveValue("#224466");
    click("Add cue");
    change("Cue 1", "One");
    missing = "font";
    click("Export MP4");
    await screen.findByText(/Missing font Verdana/);
    expect(calls).not.toHaveBeenCalledWith("write_captions", expect.anything());
    click("Export SRT");
    await waitFor(() => expect(calls).toHaveBeenCalledWith("write_captions", expect.objectContaining({ format: "srt" })));
  });
});
