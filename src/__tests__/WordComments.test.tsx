import { expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import App from "../App";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function mockFile({ count = 3, target = "clean.docx" as string | null, fail = false } = {}) {
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "remove_comments" && fail) throw Error("This document is digitally signed.");
    return ({
      pick_file: "report.docx",
      inspect_input: { path: "report.docx", kind: "file", hasImages: false },
      save_file_dialog: target,
      remove_comments: { count, path: (args as { target?: string })?.target ? "clean (2).docx" : null },
    })[cmd];
  });
}

async function openTool() {
  vi.clearAllMocks();
  render(<App />);
  click("Files & PDFs");
  click("Word Comment Remover");
  await screen.findByRole("heading", { name: "Word Comment Remover" });
  click("Open document");
}

it("counts comments, saves only to a chosen path and clears the result on failure", async () => {
  mockFile({ target: null });
  await openTool();
  expect(await screen.findByText(/3 comments found/)).toBeVisible();
  await act(async () => click("Save copy without comments"));
  expect(invoke).not.toHaveBeenCalledWith("remove_comments", { path: "report.docx", target: expect.any(String) });
  mockFile();
  click("Save copy without comments");
  expect(await screen.findByText("Saved: clean (2).docx")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("remove_comments", { path: "report.docx", target: "clean.docx" });
  mockFile({ fail: true });
  click("Save copy without comments");
  expect(await screen.findByRole("alert")).toHaveTextContent(/signed/);
  expect(screen.queryByRole("button", { name: "Send to" })).toBeNull();
});

it("offers nothing to save when there are no comments", async () => {
  mockFile({ count: 0 });
  await openTool();
  expect(await screen.findByText("No comments found.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save copy without comments" })).toBeDisabled();
});
