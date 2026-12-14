import { expect, it, vi } from "vitest";
import { readDocument, publishDocument } from "../documents";
import { invoke } from "../invoke";

vi.mock("../invoke", () => ({ invoke: vi.fn() }));

it("keeps document bytes binary and uses a UTF-8 destination with a collision-safe response", async () => {
  const bytes = new Uint8Array([255, 0, 128]);
  const path = "café.pdf";
  vi.mocked(invoke).mockResolvedValueOnce(bytes.buffer).mockResolvedValueOnce("café (2).pdf");
  expect(await readDocument(path, 4096)).toEqual(bytes);
  expect(invoke).toHaveBeenCalledWith("read_document", { path, limit: 4096 });
  expect(await publishDocument(path, bytes)).toBe("café (2).pdf");
  expect(invoke).toHaveBeenCalledWith("publish_document", bytes, {
    headers: { "x-document-path": "Y2Fmw6kucGRm" },
  });
});
