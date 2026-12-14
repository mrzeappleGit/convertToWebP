import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import App from "../App";
import { decodeText, encodeText } from "../components/base64Text";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const edit = (name: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name }), {
  target: { value },
});
const image = { mime: "image/png", extension: "png", encoded: "aW1hZ2U=", preview: "data:image/png;base64,cHJldmlldw==" };

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

async function openTool() {
  render(<App />);
  click("Developer");
  click("Base64 Encoder");
  await screen.findByRole("textbox", { name: "Text input" });
}

it("round-trips UTF-8 and rejects malformed Base64 and UTF-8", () => {
  expect(decodeText(encodeText("\u{1F3A8}"))).toBe("\u{1F3A8}");
  expect(decodeText(encodeText("\ufeffhello"))).toBe("\ufeffhello");
  expect(() => decodeText("/w==")).toThrow(/UTF-8/);
  for (const invalid of ["Z!==", "Zg=", "Zh==", "Zg-_"]) {
    expect(() => decodeText(invalid)).toThrow(/Base64/);
  }
  expect(decodeText(" Zm9v\nYmFy ")).toBe("foobar");
});

it("keeps independent drafts across modes and guards hidden edits", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await openTool();
  edit("Text input", "original");
  click("Decode");
  edit("Base64 input", "Y29weQ==");
  click("Convert");
  expect(screen.getByRole("textbox", { name: "Text result" })).toHaveValue("copy");
  click("Copy result");
  await screen.findByText("Copied");
  expect(writeText).toHaveBeenCalledWith("copy");
  click("Encode");
  expect(screen.getByRole("textbox", { name: "Text input" })).toHaveValue("original");
  click("Close Base64 Encoder");
  await screen.findByRole("alertdialog");
});

it("clears an image result on edit and saves exact decoded data through the native command", async () => {
  vi.mocked(invoke).mockImplementation(async command => ({
    decode_raster: image,
    save_file_dialog: "out/decoded.png",
    save_raster: "out/decoded (2).png",
  })[command]);
  await openTool();
  click("Decode");
  click("Image");
  const data = "data:image/png;base64,aW1hZ2U=";
  edit("Base64 input", data);
  click("Convert");
  expect(await screen.findByRole("img", { name: "Image preview" })).toHaveAttribute("src", image.preview);
  expect(invoke).toHaveBeenCalledWith("decode_raster", { data });
  click("Save image");
  expect(await screen.findByText("Saved: out/decoded (2).png")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("save_raster", { path: "out/decoded.png", data });
  edit("Base64 input", "invalid");
  expect(screen.queryByRole("img", { name: "Image preview" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
});

it("ignores an image decode that finishes after the input changes", async () => {
  let complete!: (value: typeof image) => void;
  vi.mocked(invoke).mockImplementation(async command => command === "decode_raster"
    ? new Promise(resolve => { complete = resolve; }) : undefined);
  await openTool();
  click("Decode");
  click("Image");
  edit("Base64 input", image.encoded);
  click("Convert");
  edit("Base64 input", "edited");
  await act(async () => complete(image));
  expect(screen.queryByRole("img", { name: "Image preview" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Base64 input" })).toHaveValue("edited");
});

it("offers raw and data URL copies with full bytes after opening an image", async () => {
  const path = "C:/images/source.png";
  const source = { ...image, encoded: "aW1h".repeat(2200) };
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(invoke).mockImplementation(async cmd => ({
    pick_file: path,
    inspect_input: { path, kind: "file", hasImages: false },
    encode_raster: source,
  })[cmd]);
  await openTool();
  click("Image");
  click("Open image");
  await screen.findByText("source.png");
  expect(invoke).toHaveBeenCalledWith("validate_raster_file", { path });
  expect(invoke).not.toHaveBeenCalledWith("encode_raster", expect.anything());
  expect(screen.queryByRole("img", { name: "Image preview" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Base64 result" })).toBeNull();
  click("Convert");
  expect(await screen.findByRole("textbox", { name: "Base64 result" })).toHaveValue(source.encoded.slice(0, 8192));
  expect(invoke).toHaveBeenCalledWith("encode_raster", { path });
  click("Copy result");
  await screen.findByText("Copied");
  expect(writeText).toHaveBeenLastCalledWith(source.encoded);
  fireEvent.change(screen.getByRole("combobox", { name: "Output format" }), { target: { value: "url" } });
  click("Copy result");
  await screen.findByText("Copied");
  expect(writeText).toHaveBeenLastCalledWith(`data:image/png;base64,${source.encoded}`);
});

it("keeps a newer draft dirty when a clipboard write completes", async () => {
  let complete!: () => void;
  const writeText = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await openTool();
  edit("Text input", "old");
  click("Convert");
  click("Copy result");
  edit("Text input", "new");
  await act(async () => complete());
  expect(writeText).toHaveBeenCalledWith(encodeText("old"));
  click("Close Base64 Encoder");
  await screen.findByRole("alertdialog");
});

it("keeps a decoded image and dirty input after canceling a save", async () => {
  vi.mocked(invoke).mockImplementation(async command => ({
    decode_raster: image,
    save_file_dialog: null,
  })[command]);
  await openTool();
  click("Decode");
  click("Image");
  edit("Base64 input", image.encoded);
  click("Convert");
  const preview = await screen.findByRole("img", { name: "Image preview" });
  await act(async () => click("Save image"));
  expect(invoke).not.toHaveBeenCalledWith("save_raster", expect.anything());
  expect(preview).toBeVisible();
  click("Close Base64 Encoder");
  await screen.findByRole("alertdialog");
});
