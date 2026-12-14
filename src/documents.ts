import { invoke } from "./invoke";

export async function readDocument(path: string, limit: number): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("read_document", { path, limit }));
}

export function publishDocument(path: string, bytes: Uint8Array): Promise<string> {
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(path)));
  return invoke<string>("publish_document", bytes, { headers: { "x-document-path": encoded } });
}
