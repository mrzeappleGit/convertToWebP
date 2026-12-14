import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Palette } from "../components/Palette";
import { InputProvider } from "../workspace/InputProvider";
import { SessionProvider } from "../workspace/SessionProvider";
import { ToolContext } from "../workspace/session";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const art = { preview: "data:image/png;base64,AQID", width: 64, height: 32, animated: false };
const css = ":root {\n  --palette-1: #FF0000;\n  --palette-2: #0000FF;\n}\n";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function renderPalette() {
  render(<SessionProvider><InputProvider><ToolContext.Provider value={{ id: "palette", active: true }}>
    <Palette />
  </ToolContext.Provider></InputProvider></SessionProvider>);
}

it("extracts on request, copies colors and CSS, and saves the actual path", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const sources = ["logo.png", "bad.png"];
  const destinations = ["out/palette.css", null];
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "pick_file") return sources.shift();
    if (cmd === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (cmd === "inspect_art") {
      if (args?.path === "bad.png") throw Error("invalid PNG");
      return art;
    }
    if (cmd === "extract_palette") return ["#FF0000", "#0000FF"];
    if (cmd === "save_file_dialog") return destinations.shift();
    if (cmd === "save_text") return "out/palette (2).css";
    throw Error(cmd);
  });

  renderPalette();
  click("Open image");
  expect(await screen.findByRole("img", { name: "Source image preview" })).toBeVisible();
  expect(screen.getByLabelText("Maximum colors")).toHaveValue("5");
  expect(invoke).not.toHaveBeenCalledWith("extract_palette", expect.anything());
  click("Extract palette");
  await screen.findByText("#FF0000");
  expect(invoke).toHaveBeenCalledWith("extract_palette", { path: "logo.png", count: 5 });
  click("Copy HEX #FF0000");
  await screen.findByText("Copied #FF0000");
  click("Copy RGB #FF0000");
  await screen.findByText("Copied rgb(255, 0, 0)");
  click("Copy CSS");
  await screen.findByText("Copied CSS");
  expect(writeText.mock.calls).toEqual([["#FF0000"], ["rgb(255, 0, 0)"], [css]]);
  click("Save CSS");
  await screen.findByText("Saved: out/palette (2).css");
  expect(invoke).toHaveBeenCalledWith("save_text", { path: "out/palette.css", content: css });
  await act(async () => { click("Save CSS"); });
  expect(screen.getByRole("button", { name: "Send to" })).toBeVisible();

  click("Open image");
  expect(await screen.findByRole("alert")).toHaveTextContent("invalid PNG");
  expect(screen.getByRole("img", { name: "Source image preview" })).toBeVisible();
  expect(screen.getByText("#FF0000")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
});

it("ignores a palette for an old count and explains a transparent image", async () => {
  let finish: (colors: string[]) => void = () => {};
  const first = new Promise<string[]>(resolve => { finish = resolve; });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "pick_file") return "transparent.png";
    if (cmd === "inspect_input") return { path: args?.path, kind: "file", hasImages: false };
    if (cmd === "inspect_art") return art;
    if (cmd === "extract_palette") return args?.count === 5 ? first : [];
    throw Error(cmd);
  });
  renderPalette();
  click("Open image");
  await screen.findByRole("img", { name: "Source image preview" });
  click("Extract palette");
  fireEvent.change(screen.getByLabelText("Maximum colors"), { target: { value: "2" } });
  await act(async () => finish(["#FF0000"]));
  expect(screen.queryByText("#FF0000")).toBeNull();
  click("Extract palette");
  expect(await screen.findByText("The image has no visible colors.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save CSS" })).toBeNull();
});
