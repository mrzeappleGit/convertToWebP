import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Favicon } from "../components/Favicon";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";
import { ToolContext } from "../workspace/session";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["bad.png", /invalid PNG/i],
  ["missing.png", /file disappeared/i],
  ["video.mp4", /cannot open video.mp4/i],
] as const)("keeps the logo but clears stale handoffs after selecting %s", async (replacement, error) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const picks = ["logo.gif", "out", null, null, replacement, "out"];
  vi.mocked(invoke).mockClear().mockImplementation(async (cmd, args) => {
    if (cmd === "pick_file" || cmd === "pick_folder") return picks.shift();
    if (cmd === "inspect_input") {
      if (args?.path === "missing.png") throw Error("file disappeared");
      return { path: args?.path, kind: "file", hasImages: false };
    }
    if (cmd === "inspect_art") {
      if (args?.path === "bad.png") throw Error("invalid PNG");
      return { preview: "data:image/png;base64,AQID", width: 64, height: 32, animated: true };
    }
    if (cmd === "export_icons") return { paths: ["out/icons/favicon.ico", "out/icons/favicon-16.png"], html: "<link>" };
    throw Error(cmd);
  });
  render(<SessionProvider><InputProvider><ToolContext.Provider value={{ id: "favicon", active: true }}>
    <Favicon />
  </ToolContext.Provider></InputProvider></SessionProvider>);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Open image");
  expect(await screen.findByText(/first frame/i)).toBeTruthy();
  expect(screen.getByText(/enlarg/i)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Center crop"));
  expect(invoke).not.toHaveBeenCalledWith("export_icons", expect.anything());
  click("Export icons");
  await screen.findByText("Send to");
  click("Copy HTML");
  await screen.findByText("Copied");
  expect(writeText).toHaveBeenCalledWith("<link>");
  expect(invoke).toHaveBeenCalledWith("export_icons", { path: "logo.gif", folder: "out", crop: true, background: null });
  click("Export icons");
  await waitFor(() => expect(screen.getByRole("button", { name: "Export icons" })).toBeEnabled());
  expect(screen.getByText("Send to")).toBeTruthy();
  click("Open image");
  await waitFor(() => expect(picks).toHaveLength(2));
  expect(screen.getByText("Send to")).toBeTruthy();
  click("Open image");
  expect(await screen.findByText(error)).toBeTruthy();
  expect(screen.getByText(/logo.gif/)).toBeTruthy();
  expect(screen.getByLabelText("Center crop")).toBeChecked();
  expect(screen.queryByText("Send to")).toBeNull();
  expect(screen.queryByText("Copy HTML")).toBeNull();
  expect(screen.queryByText("Copied")).toBeNull();
  expect(screen.queryByText(/Saved in/)).toBeNull();
  click("Export icons");
  await screen.findByText("Send to");
  fireEvent.click(screen.getByLabelText("Fit whole image"));
  expect(screen.queryByText("Send to")).toBeNull();
});
