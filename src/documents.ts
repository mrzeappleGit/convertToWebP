import { invoke } from "./invoke";

export async function readDocument(path: string, limit: number, job?: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("read_document", job ? { path, limit, job } : { path, limit }));
}

export function publishDocument(path: string, bytes: Uint8Array, job?: string): Promise<string> {
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(path)));
  const headers: Record<string, string> = { "x-document-path": encoded };
  if (job) headers["x-queue-job"] = job;
  return invoke<string>("publish_document", bytes, { headers });
}
