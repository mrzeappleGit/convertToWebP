import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Contrast } from "../components/Contrast";
import { Gradient } from "../components/Gradient";
import { ratio } from "../components/colors";
import { useToolStatus } from "../workspace/session";

vi.mock("../workspace/session", async importOriginal => ({
  ...await importOriginal<typeof import("../workspace/session")>(), useToolStatus: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function clipboard() {
  const write = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: write } });
  return write;
}

it("classifies contrast with an unrounded ratio", () => {
  expect(ratio("#000000", "#ffffff")).toBe(21);
  expect(ratio("#018768", "#ffffff")).toBeCloseTo(4.4999, 5);
  render(<Contrast />);
  fireEvent.change(screen.getByLabelText("Background HEX"), { target: { value: "#ffffff" } });
  fireEvent.change(screen.getByLabelText("Text HEX"), { target: { value: "#018768" } });
  expect(screen.getByText("< 4.50:1")).toBeInTheDocument();
  expect(screen.getByText("AA regular: Fail")).toBeInTheDocument();
  expect(screen.getByText("AA large: Pass")).toBeInTheDocument();
});

it("swaps and copies the normalized color pair and all four checks", async () => {
  const write = clipboard();
  render(<Contrast />);
  fireEvent.change(screen.getByLabelText("Text HEX"), { target: { value: "000" } });
  fireEvent.change(screen.getByLabelText("Background HEX"), { target: { value: "#FFF" } });
  fireEvent.click(screen.getByRole("button", { name: "Swap colors" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy results" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Results copied");
  expect(write).toHaveBeenCalledWith([
    "WCAG 2.2 color-pair check", "Text #ffffff", "Background #000000", "Contrast 21.00:1",
    "AA regular: Pass (4.5:1 minimum)", "AA large: Pass (3:1 minimum)",
    "AAA regular: Pass (7:1 minimum)", "AAA large: Pass (4.5:1 minimum)",
  ].join("\n"));
});

it("retains the contrast preview on invalid HEX and disables copy", () => {
  render(<Contrast />);
  const preview = screen.getByRole("region", { name: "Text preview" });
  const original = preview.style.cssText;
  fireEvent.change(screen.getByLabelText("Background HEX"), { target: { value: "#xxxxxx" } });
  expect(preview.style.cssText).toBe(original);
  expect(screen.getByRole("alert")).toHaveTextContent("Background HEX");
  expect(screen.getByRole("button", { name: "Copy results" })).toBeDisabled();
});

it("retains the gradient preview on invalid numeric input", () => {
  render(<Gradient />);
  const css = screen.getByLabelText("CSS background");
  const original = css.textContent;
  fireEvent.change(screen.getByLabelText("Angle (°)"), { target: { value: "" } });
  expect(css).toHaveTextContent(original!);
  expect(screen.getByRole("alert")).toHaveTextContent("Angle");
  expect(screen.getByRole("button", { name: "Copy CSS" })).toBeDisabled();
});

it("copies angle and opacity while preserving equal-position order", async () => {
  const write = clipboard();
  render(<Gradient />);
  fireEvent.change(screen.getByLabelText("Angle (°)"), { target: { value: "42" } });
  fireEvent.change(screen.getByLabelText("Stop 1 HEX"), { target: { value: "#102030" } });
  fireEvent.change(screen.getByLabelText("Stop 1 opacity (%)"), { target: { value: "25" } });
  fireEvent.change(screen.getByLabelText("Stop 2 HEX"), { target: { value: "#405060" } });
  fireEvent.change(screen.getByLabelText("Stop 2 position (%)"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Copy CSS" }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(
    "background: linear-gradient(42deg, rgb(16 32 48 / 25%) 0%, rgb(64 80 96 / 100%) 0%);",
  ));
  await waitFor(() => expect(useToolStatus).toHaveBeenLastCalledWith(false, false));
});

it("protects edits after a failed copy and after a stale copy resolves", async () => {
  const write = clipboard();
  write.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  render(<Gradient />);
  const angle = screen.getByLabelText("Angle (°)");
  const copy = screen.getByRole("button", { name: "Copy CSS" });
  fireEvent.change(angle, { target: { value: "45" } });
  fireEvent.click(copy);
  expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard unavailable");
  expect(useToolStatus).toHaveBeenLastCalledWith(false, true);

  let finish!: () => void;
  write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  fireEvent.click(copy);
  fireEvent.change(angle, { target: { value: "46" } });
  await act(async () => finish());
  expect(useToolStatus).toHaveBeenLastCalledWith(false, true);
});

it("supports centered radial CSS and keyboard stop movement within the editing limits", () => {
  render(<Gradient />);
  expect(screen.getByRole("button", { name: "Remove stop 1" })).toBeDisabled();
  const add = screen.getByRole("button", { name: "Add stop" });
  for (let i = 0; i < 6; i++) fireEvent.click(add);
  expect(add).toBeDisabled();
  expect(screen.getAllByRole("slider")).toHaveLength(8);
  expect(new Set(screen.getAllByRole("slider").map(handle => handle.getAttribute("aria-valuenow"))).size).toBe(8);
  fireEvent.click(screen.getByRole("button", { name: "Remove stop 3" }));
  expect(add).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "radial" } });
  const handle = screen.getByRole("slider", { name: "Stop 1 position handle" });
  fireEvent.keyDown(handle, { key: "PageUp" });
  expect(handle).toHaveAttribute("aria-valuenow", "10");
  expect(screen.getByLabelText("Stop 1 position (%)")).toHaveValue(10);
  expect(screen.getByLabelText("CSS background")).toHaveTextContent("background: radial-gradient(circle at center, rgb(64 93 230 / 100%) 10%");
});

it("selects and exposes an earlier handle for pointer dragging when stops coincide", () => {
  render(<Gradient />);
  fireEvent.change(screen.getByLabelText("Stop 2 position (%)"), { target: { value: "0" } });
  const first = screen.getByRole("slider", { name: "Stop 1 position handle" });
  const second = screen.getByRole("slider", { name: "Stop 2 position handle" });
  fireEvent.click(screen.getByRole("button", { name: "Select handle for stop 1" }));
  expect(first).toHaveFocus();
  expect(first).toHaveAttribute("data-selected", "true");
  expect(second).toHaveAttribute("data-selected", "false");
  first.setPointerCapture = vi.fn();
  first.hasPointerCapture = vi.fn(() => true);
  vi.spyOn(first.parentElement!, "getBoundingClientRect").mockReturnValue({ left: 100, width: 400 } as DOMRect);
  fireEvent(first, new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  fireEvent(first, new MouseEvent("pointermove", { bubbles: true, clientX: 220 }));
  expect(first.setPointerCapture).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Stop 1 position (%)")).toHaveValue(30);
  expect(screen.getByLabelText("Stop 2 position (%)")).toHaveValue(0);
});

it("shows copy feedback for the untouched default gradient", async () => {
  clipboard();
  render(<Gradient />);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Copy CSS" }));
  expect(await screen.findByRole("status")).toHaveTextContent("CSS copied.");
  expect(useToolStatus).toHaveBeenLastCalledWith(false, false);
});
