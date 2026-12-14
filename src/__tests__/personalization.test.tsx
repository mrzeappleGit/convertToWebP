import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { invoke } from "../invoke";
import { applyTheme, getCustomThemes, getStoredTheme, validateThemes } from "../themes";
import { UpdatePanel } from "../workspace/Updates";
import pkg from "../../package.json";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const menu = (name: RegExp) => { click("Menu"); click(name); };
const fill = (name: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
const check = vi.fn();
const install = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === "check_for_updates") return check();
    if (cmd === "download_and_install_update") return install();
  });
});

it("opens the installed version's offline tour once and reopens it from the menu", () => {
  localStorage.setItem("cipherloom.whats-new.version", "0.0.1");
  const view = render(<App />);
  const tour = screen.getByRole("dialog", { name: "What’s new" });
  expect(tour).toHaveTextContent(pkg.version);
  expect(tour).toHaveTextContent("24 new tools");
  fireEvent.click(within(tour).getByText("Browse the new tools"));
  fireEvent.click(within(tour).getByText("JSON Formatter"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("cipherloom.whats-new.version")).toBe(pkg.version);
  view.unmount();
  render(<App />);
  expect(screen.queryByRole("dialog")).toBeNull();
  menu(/What’s new/);
  click("Explore themes");
  expect(screen.getByRole("dialog", { name: "Choose a theme" })).toBeVisible();
});

it("previews, validates, saves, edits and removes a custom theme without affecting built-ins", async () => {
  await act(async () => { render(<App />); });
  menu(/Theme/);
  click("Create theme");
  fill("Theme name", "Graphite");
  fill("Background", "#fefefe");
  fill("Text", "#111111");
  fill("Accent", "#007");
  expect(screen.getByText(/different name/)).toBeVisible();
  fill("Theme name", "My ink");
  fill("Text", "#fff");
  expect(screen.getByText("Save and apply")).toBeDisabled();
  fill("Text", "#zzzzzz");
  expect(screen.getByText("Save and apply")).toBeDisabled();
  fill("Text", "#111111");
  expect(getStoredTheme()).toBe("atelier");
  click("Save and apply");
  const [theme] = getCustomThemes();
  expect(theme.name).toBe("My ink");
  expect(getStoredTheme()).toBe(theme.id);
  expect(document.documentElement).toHaveClass("wwk-light");
  expect(document.documentElement.style.getPropertyValue("--primary")).toBe("#000077");
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("save_settings", {
    settings: expect.objectContaining({ theme: theme.id, customThemes: [theme] }),
  }));
  menu(/Theme/);
  click("Edit My ink");
  fill("Theme name", "Unsaved");
  click("Cancel");
  expect(getCustomThemes()[0].name).toBe("My ink");
  click("Edit My ink");
  fill("Theme name", "Paper");
  click("Save and apply");
  expect(getCustomThemes()).toHaveLength(1);
  expect(getCustomThemes()[0].id).toBe(theme.id);
  menu(/Theme/);
  click("Edit Paper");
  click("Delete theme");
  click("Confirm delete");
  expect(getCustomThemes()).toEqual([]);
  expect(getStoredTheme()).toBe("atelier");
  expect(document.documentElement.style.getPropertyValue("--primary")).toBe("");
  expect(document.documentElement).not.toHaveClass("wwk-light");
});

it("rejects corrupted palettes and reserved IDs", () => {
  const colors = { bg: "#fff", text: "#000", primary: "#fea", secondary: "#aaa", tertiary: "#148" };
  const theme = { name: "Paper", id: "custom-123", colors };
  const valid = validateThemes([null, {}, { ...theme, id: "bone" }, { ...theme, colors: { ...colors, bg: "invalid" } }, theme, theme]);
  expect(valid).toHaveLength(1);
  applyTheme(theme.id, valid);
  expect(getStoredTheme()).toBe(theme.id);
  applyTheme("atelier");
});

const available = { available: true, latestVersion: "v999.0.0", downloadUrl: "mock", downloadBytes: 1048576,
  releaseUrl: "https://github.com/mrzeappleGit/convertToWebP/releases/tag/v999.0.0",
  releaseNotes: "Full notes " + "a".repeat(380) + " and the end" };

it("shows byte progress and only offers cancellation during the download", () => {
  const updater = {
    info: available, auto: true, setAuto: vi.fn(), checking: false, checkedAt: undefined, installing: true,
    canceling: false, canceled: false, error: "", check: vi.fn(), install: vi.fn(), cancel: vi.fn(),
    progress: { stage: "download" as const, downloaded: 524288 },
  };
  const panel = render(<UpdatePanel updater={updater} openUrl={vi.fn()} />);
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "50");
  expect(screen.getByText(/50%/)).toBeVisible();
  click("Cancel download");
  expect(updater.cancel).toHaveBeenCalledOnce();
  panel.rerender(<UpdatePanel updater={{ ...updater, progress: { stage: "verify", downloaded: 1048576 } }} openUrl={vi.fn()} />);
  expect(screen.getByText(/Verifying signature/)).toBeVisible();
  expect(screen.queryByText("Cancel download")).toBeNull();
});

it("honors disabled startup checks but still lets the user check manually", async () => {
  localStorage.setItem("cipherloom.updates.auto", "false");
  vi.useFakeTimers();
  try {
    await act(async () => { render(<App />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(check).not.toHaveBeenCalled();
    check.mockResolvedValue({ available: false });
    click("Menu");
    await act(async () => { click(/About/); });
    expect(check).toHaveBeenCalledOnce();
    expect(screen.getByText(/up to date/)).toBeVisible();
  } finally { vi.useRealTimers(); }
});

it("retries failed checks, shows long notes, and offers manual downloads for unsupported builds", async () => {
  check.mockRejectedValueOnce("offline").mockResolvedValueOnce({ ...available, downloadUrl: "" });
  render(<App />);
  menu(/About/);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  click("Retry");
  expect(await screen.findByText(/and the end/)).toBeVisible();
  expect(screen.queryByText("Install Update")).toBeNull();
  expect(screen.getByText(/Release page/)).toBeVisible();
  fireEvent.click(screen.getByLabelText(/Check for updates on startup/));
  expect(localStorage.getItem("cipherloom.updates.auto")).toBe("false");
});

it("recovers from a canceled download and lets the user retry a failed install", async () => {
  check.mockResolvedValue(available);
  let reject!: (error: string) => void;
  install.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockRejectedValueOnce("Invalid signature");
  render(<App />);
  menu(/About/);
  fireEvent.click(await screen.findByText("Install Update"));
  await screen.findByRole("progressbar");
  click("Cancel download");
  expect(invoke).toHaveBeenCalledWith("cancel_update_download");
  await act(async () => reject("Download canceled."));
  expect(screen.getByText(/current version is unchanged/)).toBeVisible();
  click("Retry install");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Invalid signature"));
  expect(screen.getByText("Done")).toBeEnabled();
});
