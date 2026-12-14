import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("crop, save, send, return Home and reopen the converter", async () => {
  const saved = "C:/out/cover-cropped.png";
  const convertImages = vi.fn();
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "load_settings": return {};
      case "check_for_updates": return { available: false };
      case "pick_file": return "C:/in/cover.png";
      case "inspect_input": return { path: args?.path, kind: "file", hasImages: false };
      case "read_file_base64": return "YWJj";
      case "save_base64_image": return saved;
      case "list_source_files": return [{ name: "cover-cropped.png", size: 300 }];
      case "convert_images": return convertImages(args);
      default: throw Error("Unexpected command " + cmd);
    }
  });
  vi.stubGlobal("Image", class {
    width = 600;
    height = 400;
    onload = () => {};
    set src(_: string) { this.onload(); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,Y3JvcA==");

  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
  async function choose(name: string) {
    const chooser = await screen.findByRole("dialog", { name: "Choose a tool" });
    fireEvent.click(within(chooser).getByRole("button", { name }));
  }

  render(<App />);
  expect(screen.getByRole("heading", { name: "Home" })).toBeVisible();
  expect(screen.queryByRole("tab")).toBeNull();
  click("Browse");
  click("File");
  await choose("Image Crop");
  const width = await screen.findByDisplayValue("600");
  fireEvent.change(width, { target: { value: "320" } });
  expect(screen.getByText("320 × 400")).toBeVisible();
  click(/Save Cropped$/);
  fireEvent.click(await screen.findByRole("button", { name: "Send to" }));
  await choose("Image Converter");
  expect(await screen.findByDisplayValue(saved)).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("list_source_files", { sourcePath: saved });

  click("Go Home");
  expect(screen.getByRole("heading", { name: "Home" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Open cover-cropped.png in Image Converter" })).toBeVisible();
  click("Image Converter");
  expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName("Image Converter");
  expect(screen.getByRole("tab", { name: "Image Crop" })).toBeVisible();
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  expect(screen.getByDisplayValue(saved)).toBeVisible();
  expect(convertImages).not.toHaveBeenCalled();
});
