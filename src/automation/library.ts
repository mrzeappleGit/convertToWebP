import { invoke } from "../invoke";
import type { ToolId } from "../workspace/catalog";
import { hasPresets, presetOptions, type Options } from "./options";

export type LibraryRecord = { id: string; version: number; value: Options };
export type Preset = LibraryRecord & { value: { name: string; tool: ToolId; options: Options } };

function object(value: unknown): value is Options {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Stored options must already be safe. A partial read of a newer schema could
// otherwise silently discard fields when the user updates or renames a record.
function sameKeys(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameKeys(x, b[i]));
  if (!object(a)) return a === b;
  return object(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && sameKeys(a[key], b[key]));
}

function validate(kind: string, record: LibraryRecord) {
  if (record.version !== 1 || !object(record.value)) throw Error("Incompatible record.");
  const { name, tool, options } = record.value;
  if (typeof name !== "string" || !name.trim() || name.length > 100 || /\p{Cc}/u.test(name)) {
    throw Error("Enter a name of up to 100 characters.");
  }
  if (kind === "presets") {
    if (typeof tool !== "string" || !hasPresets(tool as ToolId) || !object(options) || !Object.keys(options).length ||
        !sameKeys(record.value, { name, tool, options: presetOptions(tool as ToolId, options) })) {
      throw Error("Incompatible preset.");
    }
  }
  return record;
}

export async function saveRecord(kind: string, id: string, version: number, value: Options): Promise<void> {
  validate(kind, { id, version, value });
  await invoke("save_record", { kind, id, version, value });
}

export async function listRecords(kind: string): Promise<LibraryRecord[]> {
  const records = await invoke<LibraryRecord[]>("list_records", { kind });
  if (!records) throw Error("Open the desktop app to use the local library.");
  return records.filter(record => {
    try { validate(kind, record); return true; }
    catch { return false; }
  }).sort((a, b) => String(a.value.name).localeCompare(String(b.value.name)));
}

export async function listPresets(tool?: ToolId): Promise<Preset[]> {
  return (await listRecords("presets")).filter((item): item is Preset => !tool || item.value.tool === tool);
}

export async function loadRecord(kind: string, id: string): Promise<LibraryRecord> {
  const record = await invoke<LibraryRecord>("load_record", { kind, id });
  if (record?.id !== id) throw Error("Library item not found.");
  return validate(kind, record);
}

export async function duplicateRecord(kind: string, id: string, name: string): Promise<string> {
  const record = await loadRecord(kind, id);
  const copy = crypto.randomUUID();
  await saveRecord(kind, copy, record.version, { ...record.value, name: name.trim() });
  return copy;
}

export async function renameRecord(kind: string, id: string, name: string): Promise<void> {
  const record = await loadRecord(kind, id);
  await saveRecord(kind, id, record.version, { ...record.value, name: name.trim() });
}

export async function deleteRecord(kind: string, id: string): Promise<void> {
  await loadRecord(kind, id);
  await invoke("delete_record", { kind, id });
}
