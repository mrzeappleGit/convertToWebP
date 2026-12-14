import { invoke } from "../invoke";
import { listRecords, loadRecord, saveRecord, type LibraryRecord } from "./library";

export type BrandLogo = { path: string; hash: string; width: number; height: number };
export type BrandFont = { name: string; family: string; hash: string; weight: number; style: "normal" | "italic" | "oblique" };
export type BrandKit = { name: string; colors: string[]; logo: BrandLogo | null; fonts: BrandFont[] };
export type BrandSnapshot = BrandKit & { id: string; version: 1 };

function exact(value: unknown, keys: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const digest = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9+/]{43}=$/.test(s);
const text = (s: unknown, max: number) => typeof s === "string" && s.trim() && s.length <= max && !/\p{Cc}/u.test(s);
const fontName = (s: string) => text(s, 128) && !/[,"\\]/.test(s);
const dimension = (n: number) => Number.isInteger(n) && n >= 1 && n <= 8192;

function valid(kit: BrandKit) {
  const { name, colors, logo, fonts } = kit;
  return text(name, 100)
    && Array.isArray(colors) && colors.length >= 1 && colors.length <= 8
    && colors.every(value => typeof value === "string" && /^#[\da-f]{6}$/i.test(value))
    && (logo === null || (exact(logo, ["path", "hash", "width", "height"]) && text(logo.path, 32767)
      && digest(logo.hash) && dimension(logo.width) && dimension(logo.height)))
    && Array.isArray(fonts) && fonts.length <= 4
    && fonts.every(face => exact(face, ["name", "family", "hash", "weight", "style"]) && fontName(face.name)
      && fontName(face.family) && digest(face.hash) && Number.isInteger(face.weight)
      && face.weight >= 1 && face.weight <= 1000 && ["normal", "italic", "oblique"].includes(face.style));
}

function unpack({ id, version, value }: LibraryRecord): BrandSnapshot {
  if (version !== 1 || !exact(value, ["name", "logo", "colors", "fonts"]) || !valid(value as BrandKit)) {
    throw Error("Incompatible brand kit.");
  }
  return { id, version, ...structuredClone(value as BrandKit) };
}

export async function listKits(): Promise<BrandSnapshot[]> {
  return (await listRecords("kits")).flatMap(record => {
    try { return [unpack(record)]; }
    catch { return []; }
  });
}

export async function readLogo(path: string, hash?: string, preview = true) {
  const info = await invoke<Omit<BrandLogo, "path"> & { preview: string | null }>("brand_logo", { path, hash, preview });
  if (!info || (hash && info.hash !== hash)) throw Error("Missing or changed logo. Choose it again in Brand Kits.");
  return { logo: { path, width: info.width, height: info.height, hash: info.hash }, preview: info.preview };
}

export async function readFont(name: string, hash?: string) {
  const face = await invoke<BrandFont>("brand_font", { name, hash });
  if (!face || face.name !== name || (hash && face.hash !== hash)) throw Error("Missing or changed font " + name + ".");
  if (!fontName(face.name) || !fontName(face.family)) throw Error("Choose a font compatible with captions.");
  return face;
}

// Check a pinned run/watch against its own references. Never re-read a kit
// from the library here, since its name, contents or existence can change.
export async function checkBrand(snapshot: BrandSnapshot, preview = false): Promise<string | null> {
  const { id, version, ...kit } = snapshot;
  unpack({ id, version, value: kit });
  for (const font of kit.fonts) {
    const face = await readFont(font.name, font.hash);
    if (face.family !== font.family || face.weight !== font.weight || face.style !== font.style) {
      throw Error("Font changed for " + font.name + ".");
    }
  }
  if (!kit.logo) return null;
  const { path, hash, width, height } = kit.logo;
  const result = await readLogo(path, hash, preview);
  if (result.logo.width !== width || result.logo.height !== height) throw Error("Logo dimensions changed.");
  return result.preview;
}

export async function resolveKit(id: string): Promise<BrandSnapshot> {
  const snapshot = unpack(await loadRecord("kits", id));
  await checkBrand(snapshot);
  return snapshot;
}

export async function saveKit(id: string, kit: BrandKit) {
  const value = { ...kit, name: kit.name.trim() };
  if (!value.name) throw Error("Enter a kit name.");
  if (!valid(value)) throw Error("Use six-digit hex colors and valid brand assets.");
  await checkBrand({ id, version: 1, ...value });
  await saveRecord("kits", id, 1, value);
}
