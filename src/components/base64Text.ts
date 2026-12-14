export function encodeText(text: string): string {
  return encodeBytes(new TextEncoder().encode(text));
}

export function encodeBytes(bytes: Uint8Array): string {
  const chunks = [];
  const chunkSize = 24 * 1024; // A multiple of 3 keeps padding at the end.
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join("");
}

export function decodeText(data: string): string {
  const compact = data.replace(/[\t\n\v\f\r ]/g, "");
  let binary: string;
  try {
    binary = atob(compact);
    if (btoa(binary) !== compact) throw Error();
  } catch {
    throw Error("Invalid Base64.");
  }
  try {
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw Error("The Base64 data is not valid UTF-8 text.");
  }
}
