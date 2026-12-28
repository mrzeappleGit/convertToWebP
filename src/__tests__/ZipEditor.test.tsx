import { expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../App";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));
const click = async (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const source = { path: "C:\\Press.zip", identity: "1", size: "9", modified: "5" };
const names = ["Press/", "Press/Print/Jane Doe.jpg", "Press/Web/Jane Doe.jpg", "Press/Web/Sam.jpg", "Press/Web/Old/Kim.jpg", "Press/Empty/", "Press/.env", "Press/Case/A.txt", "Press/Case/a.txt"];
let picked: string, chosen: string[], fail: boolean;

function mockZip() {
  picked = "D:\\IMG_4411.PNG";
  chosen = [];
  fail = false;
  vi.mocked(invoke).mockReset().mockImplementation(async (cmd, args) => {
    const { path, paths } = (args ?? {}) as { path: string; paths: string[] };
    if (cmd === "save_zip" && fail) throw Error("This zip changed after you opened it.");
    if (cmd === "inspect_input") return { path, kind: "file", hasImages: false };
    if (cmd === "zip_additions") return paths.map(p => ({ name: p.split("\\").pop(), path: p, size: 2000 }));
    return ({
      pick_file: picked, pick_files: chosen, zip_thumbnail: "data:image/png;base64,AA==",
      open_zip: { source: { ...source, path }, entries: names.map((name, index) => ({ index, name, size: 1000 })) },
      save_zip: { path: source.path, previous: "C:\\Press (previous).zip" },
    } as Record<string, unknown>)[cmd];
  });
}

const row = (name: string) => screen.getByText(name).closest("li")!;
const savedWith = () => vi.mocked(invoke).mock.calls.findLast(([cmd]) => cmd === "save_zip")![1];

async function openZip() {
  mockZip();
  render(<App />);
  await click("Files & PDFs");
  await click("Zip Editor");
  await screen.findByRole("heading", { name: "Zip Editor" });
  picked = source.path;
  await click("Open zip");
  picked = "D:\\IMG_4411.PNG";
  fireEvent.click(await screen.findByText("Press"));
}

it("replaces, adds and removes people across nested folders", async () => {
  await openZip();
  expect(row("Web")).toHaveTextContent("3 files");
  fireEvent.click(screen.getByText("Web"));
  expect(screen.queryByText("Kim.jpg")).toBeNull();

  await click("Replace Jane Doe.jpg");
  expect(row("Jane Doe.PNG")).toHaveTextContent("Replaced");
  chosen = ["D:\\Lee.jpg", "D:\\sam.jpg"];
  await click("Add files");
  expect(row("Lee.jpg")).toHaveTextContent("Added");
  expect(row("Sam.jpg")).toHaveTextContent("Replaced");
  await click("Remove Old");
  expect(row("Old")).toHaveTextContent("Removed");

  fireEvent.change(screen.getByRole("searchbox", { name: "Search all folders" }), { target: { value: "jane" } });
  expect(within(screen.getByRole("list", { name: "Files in zip" })).getAllByRole("listitem")).toHaveLength(2);
  await click("Remove Jane Doe.jpg");
  expect(screen.getByText("1 added, 2 replaced, 2 removed")).toBeVisible();

  await click("Update zip");
  expect(savedWith()).toMatchObject({
    source, target: null, removed: [1, 2, 3, 4],
    added: [
      { name: "Press/Web/Jane Doe.PNG", path: "D:\\IMG_4411.PNG" },
      { name: "Press/Web/Sam.jpg", path: "D:\\sam.jpg" },
      { name: "Press/Web/Lee.jpg", path: "D:\\Lee.jpg" },
    ],
  });
  expect(await screen.findByText(/kept as Press \(previous\)\.zip/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Update zip" })).toBeDisabled();
});

it("undoes each change and keeps edits when saving fails", async () => {
  await openZip();
  await click("Remove Web");
  expect(row("Web")).toHaveTextContent("0 files");
  await click("Undo Web");
  expect(screen.getByRole("button", { name: "Update zip" })).toBeDisabled();

  fireEvent.click(screen.getByText("Web"));
  await click("Replace Sam.jpg");
  await click("Remove Sam.PNG");
  expect(row("Sam.PNG")).toHaveTextContent("Removed");
  fail = true;
  await click("Update zip");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/changed after you opened it/));
  expect(row("Sam.PNG")).toHaveTextContent("Removed");
  await click("Undo Sam.PNG");
  expect(row("Sam.PNG")).toHaveTextContent("Replaced");
  await click("Undo Sam.PNG");
  expect(row("Sam.jpg")).not.toHaveTextContent("Replaced");
  expect(screen.getByText("No changes yet")).toBeVisible();
});

it("refuses an undo that would give two files the same name", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Web"));
  await click("Replace Sam.jpg");
  chosen = ["D:\\Sam.jpg"];
  await click("Add files");
  await click("Undo Sam.PNG");
  expect(screen.getByRole("alert")).toHaveTextContent("Another file is now named Sam.jpg");
  expect(row("Sam.PNG")).toHaveTextContent("Replaced");
  await click("Undo Sam.jpg");
  await click("Undo Sam.PNG");
  expect(screen.getByText("No changes yet")).toBeVisible();
});

it("undoes removing an empty folder and keeps the whole name of a dotfile", async () => {
  await openZip();
  await click("Remove Empty");
  expect(row("Empty")).toHaveTextContent("Removed");
  await click("Undo Empty");
  expect(row("Empty")).not.toHaveTextContent("Removed");
  picked = "D:\\config.txt";
  await click("Replace .env");
  expect(row(".env.txt")).toHaveTextContent("Replaced");
});

it("loads new thumbnails for a second zip with the same date", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Web"));
  const loaded = (path: string) => expect(invoke).toHaveBeenCalledWith("zip_thumbnail", { path, index: 3 });
  await waitFor(() => loaded(source.path));
  picked = "C:\\Other.zip";
  await click("Open zip");
  fireEvent.click(await screen.findByText("Press"));
  fireEvent.click(screen.getByText("Web"));
  await waitFor(() => loaded("C:\\Other.zip"));
});

it("brings back edits made in a folder before it was removed", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Web"));
  await click("Replace Sam.jpg");
  chosen = ["D:\\Lee.jpg"];
  await click("Add files");
  await click("Remove Jane Doe.jpg");
  await click("Press");
  await click("Remove Web");
  expect(screen.getByText("3 removed")).toBeVisible();
  await click("Undo Web");
  expect(screen.getByText("1 added, 1 replaced, 1 removed")).toBeVisible();
});

it("replaces a file with the name of one that was removed", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Web"));
  picked = "D:\\new.png";
  await click("Replace Sam.jpg");
  await click("Remove Sam.png");
  chosen = ["D:\\Sam.jpg"];
  await click("Add files");
  await click("Replace Sam.jpg");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getAllByText("Sam.png")).toHaveLength(2);
  // Undoing that removal would now make two active files named Sam.png.
  const gone = screen.getAllByRole("listitem").find(item => item.textContent!.includes("Removed"))!;
  await act(async () => fireEvent.click(within(gone).getByRole("button", { name: "Undo Sam.png" })));
  expect(screen.getByRole("alert")).toHaveTextContent("Another file is now named Sam.png");
});

it("edits a zip whose names differ only by case", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Case"));
  await click("Remove A.txt");
  await click("Remove a.txt");
  await click("Undo A.txt");
  await click("Undo a.txt");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("No changes yet")).toBeVisible();
});

it("leaves a folder that saving emptied", async () => {
  await openZip();
  fireEvent.click(screen.getByText("Web"));
  fireEvent.click(screen.getByText("Old"));
  await click("Remove Kim.jpg");
  names.splice(names.indexOf("Press/Web/Old/Kim.jpg"), 1);
  await click("Update zip");
  expect(await screen.findByText(/^Adds to Web\./)).toBeVisible();
});

it("adds nothing when two new files have the same name", async () => {
  await openZip();
  chosen = ["D:\\Lee.jpg", "D:\\lee.JPG"];
  await click("Add files");
  expect(screen.getByRole("alert")).toHaveTextContent("Nothing was added, because Lee.jpg and lee.JPG");
  expect(screen.getByText("No changes yet")).toBeVisible();
});

it("leaves a new folder when its only file is undone", async () => {
  await openZip();
  chosen = ["D:\\New/Zoe.jpg"];
  await click("Add files");
  fireEvent.click(screen.getByText("New"));
  await click("Undo Zoe.jpg");
  expect(screen.getByText(/^Adds to Press\./)).toBeVisible();
  expect(screen.queryByText("New")).toBeNull();
});

it("puts files from a folder spelled differently into the one in the zip", async () => {
  await openZip();
  chosen = ["D:\\web/Lee.jpg", "D:\\web/New/Zoe.jpg"];
  await click("Add files");
  expect(screen.queryByText("web")).toBeNull();
  await click("Update zip");
  expect(savedWith()).toMatchObject({ added: [{ name: "Press/Web/Lee.jpg" }, { name: "Press/Web/New/Zoe.jpg" }] });
});

it("has no changes left once everything in a removed folder is undone", async () => {
  await openZip();
  await click("Zip");
  await click("Remove Press");
  fireEvent.click(screen.getByText("Press", { selector: "strong" }));
  for (const name of ["Print", "Web", "Case", "Empty", ".env"]) await click(`Undo ${name}`);
  expect(screen.getByText("No changes yet")).toBeVisible();
});

it("loads one preview at a time when the folder changes", async () => {
  await openZip();
  const mocked = vi.mocked(invoke).getMockImplementation()!;
  const previews: (() => void)[] = [];
  vi.mocked(invoke).mockImplementation((cmd, args) => cmd === "zip_thumbnail"
    ? new Promise(resolve => previews.push(() => resolve(""))) : mocked(cmd, args));
  fireEvent.click(screen.getByText("Web"));
  await waitFor(() => expect(previews).toHaveLength(1));
  await click("Press");
  await act(async () => fireEvent.click(screen.getByText("Print")));
  expect(previews).toHaveLength(1);
  await act(async () => previews[0]());
  expect(previews).toHaveLength(2);
  expect(invoke).toHaveBeenLastCalledWith("zip_thumbnail", { path: source.path, index: 1 });
});
