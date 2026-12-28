import { useEffect, useRef, useState } from "react";
import { invoke } from "../invoke";
import type { SourceStamp } from "../automation/queue";
import { images } from "../workspace/catalog";
import { Icon } from "../workspace/Dashboard";
import { useInputLoader } from "../workspace/inputs";
import { SendTo } from "../workspace/SendTo";
import { usePending, useToolStatus } from "../workspace/session";
import { pickFile, pickFolder, savePath, ToolPanel } from "./ToolPanel";

type Entry = { index: number; name: string; size: number };
type Added = { name: string; path: string; size: number };
/** `index` is the entry in the opened zip, `path` a file on disk to add or replace it with.
 *  `removed` is true, or the name of the folder it was removed with. */
type Item = { name: string; size: number; index?: number; path?: string; removed?: true | string; was?: Item };
type Saved = { path: string; previous: string | null };

const LIMIT = 500;
// A leading dot, as in .env, is part of the name.
const TYPE = /(?<=[^/])\.([^./]+)$/;
const extension = (name: string) => name.match(TYPE)?.[1] ?? "";
const isImage = (name: string) => images.includes(extension(name).toLowerCase());
const isFolder = (name: string) => name.endsWith("/");
const parent = (name: string) => name.slice(0, name.replace(/\/$/, "").lastIndexOf("/") + 1);
const label = (name: string) => name.slice(parent(name).length).replace(/\/$/, "");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
const size = (bytes: number) => bytes < 1e6 ? `${Math.ceil(bytes / 1e3).toLocaleString()} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

const original = (item: Item): Item[] =>
  item.was ? [item.was] : item.index === undefined ? [] : [{ ...item, removed: undefined }];

function state(item: Item) {
  if (item.removed) return "Removed";
  if (item.path) return item.index === undefined ? "Added" : "Replaced";
}

/** The folder, or the closest one above it that still holds something. */
function nearest(folder: string, items: { name: string }[]) {
  while (folder && !items.some(item => item.name.startsWith(folder))) folder = parent(folder);
  return folder;
}

/** An added file that was removed again changes nothing. */
const isChange = (item: Item) => item.index === undefined ? !item.removed : !!state(item);

/** Spells the folders in a new name as the zip already does, so that "web" goes into "Web". */
function inFolder(items: Item[], name: string) {
  for (let end = name.lastIndexOf("/") + 1; end; end = parent(name.slice(0, end)).length) {
    const found = items.filter(item => !item.removed).map(item => item.name.slice(0, end))
      .filter(folder => same(folder, name.slice(0, end)));
    if (found.length) return found.includes(name.slice(0, end)) ? name : found[0] + name.slice(end);
  }
  return name;
}

function put(items: Item[], { name, path, size }: Added) {
  const matches = items.filter(item => same(item.name, name));
  const at = items.indexOf(matches.find(item => !item.removed && item.name === name)
    ?? matches.find(item => !item.removed) ?? matches[0]);
  if (at < 0) return [...items, { name: inFolder(items, name), path, size }];
  const old = items[at];
  return items.with(at, { ...old, path, size, removed: undefined, was: original(old)[0] });
}

export function ZipEditor() {
  const [source, setSource] = useState<SourceStamp>();
  const [items, setItems] = useState<Item[]>([]);
  const [folder, setFolder] = useState("");
  const [query, setQuery] = useState("");
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Saved>();
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const requested = useRef(new Set<string>());
  const decoding = useRef(Promise.resolve());

  const files = items.filter(item => !isFolder(item.name));
  const tally = (kind: string) => files.filter(item => isChange(item) && state(item) === kind).length;
  const changes = (["Added", "Replaced", "Removed"] as const).map(kind => [kind, tally(kind)] as const).filter(([, n]) => n);
  const dirty = items.some(isChange);
  useToolStatus(busy, dirty);

  const folders = [...new Set(items.flatMap(({ name }) =>
    [...name.matchAll(/\//g)].map(slash => name.slice(0, slash.index + 1))))];
  const term = query.trim().toLowerCase();
  const visible = (name: string) => term ? label(name).toLowerCase().includes(term) : parent(name) === folder;
  const order = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const shownFolders = folders.filter(visible).sort(order);
  const shownFiles = files.filter(item => visible(item.name)).sort((a, b) => order(a.name, b.name));
  const listed = shownFiles.slice(0, LIMIT);

  const thumbKey = (item: Item) => JSON.stringify(item.path ? [item.path, item.size] : [source, item.index]);
  const wanted = JSON.stringify(listed.filter(item => isImage(item.path ?? item.name))
    .map(item => [thumbKey(item), item.path ?? source?.path, item.path ? null : item.index]));
  // One at a time, because a print photo can take hundreds of megabytes to decode.
  useEffect(() => {
    let stopped = false;
    decoding.current = decoding.current.then(async () => {
      for (const [key, path, index] of JSON.parse(wanted)) {
        if (stopped) return;
        if (requested.current.has(key)) continue;
        requested.current.add(key);
        // A photo that can't be previewed keeps the plain icon.
        const url = await invoke<string>("zip_thumbnail", { path, index }).catch(() => "");
        if (url) setThumbs(all => ({ ...all, [key]: url }));
      }
    });
    return () => { stopped = true; };
  }, [wanted]);

  async function load(path: string) {
    const listing = await invoke<{ source: SourceStamp; entries: Entry[] }>("open_zip", { path });
    setSource(listing.source);
    setItems(listing.entries);
    // The open folder is gone if everything in it was removed.
    setFolder(name => nearest(name, listing.entries));
    setQuery("");
    setError("");
  }

  const open = useInputLoader(async ({ path }) => {
    await track(load(path));
    setSaved(undefined);
    setFolder("");
  });

  function change(edited: Item[]) {
    // A folder with something in it again is no longer removed.
    const next = edited.map(item => item.removed && isFolder(item.name)
      && edited.some(other => !other.removed && other.name.startsWith(item.name)) ? { ...item, removed: undefined } : item);
    setItems(next);
    // Undoing the last addition to a new folder takes the folder away.
    setFolder(name => nearest(name, next));
    setSaved(undefined);
    setError("");
  }

  /** A folder is given by name, and a file as its item because a removed file can share its name. */
  const within = (target: string | Item) => (item: Item) =>
    typeof target === "string" ? item.name.startsWith(target) : item === target;
  const remove = (target: string | Item) => change(items.map(item => within(target)(item) && !item.removed
    ? { ...item, removed: typeof target === "string" ? target : true } : item));
  /** Undoes the removal if there is one, and otherwise the change before it. */
  function undo(target: string | Item) {
    const inside = items.filter(within(target));
    const together = inside.filter(item => item.removed === target);
    const removed = together.length ? together : inside.filter(item => item.removed);
    const restored = new Map((removed.length ? removed : inside).map(item =>
      [item, removed.length ? [{ ...item, removed: undefined }] : original(item)]));
    const next = items.flatMap(item => restored.get(item) ?? [item]);
    // Zips made on Linux can hold names that differ only by case, so ignore entries that haven't changed.
    const clash = [...restored.values()].flat().find(item => next.some(other =>
      other !== item && !other.removed && same(other.name, item.name) && (other.path || item.path)));
    if (clash) return setError(`Another file is now named ${label(clash.name)}. Remove or undo that one first.`);
    change(next);
  }

  function run(action: () => Promise<void>) {
    setError("");
    void track(action()).catch(reason => setError(String(reason)));
  }

  async function add(paths: string[]) {
    if (!paths.length) return;
    const additions = await invoke<Added[]>("zip_additions", { paths });
    if (!additions.length) throw Error("That folder has no files to add.");
    const names = new Map<string, string>();
    for (const { name } of additions) {
      const twin = names.get(name.toLowerCase());
      if (twin) throw Error(`Nothing was added, because ${twin} and ${name} would have the same name on Windows and Mac. Rename one first.`);
      names.set(name.toLowerCase(), name);
    }
    change(additions.reduce((all, item) => put(all, { ...item, name: folder + item.name }), items));
    setQuery("");
  }

  async function replace(item: Item) {
    const title = `Replace ${label(item.name)}`;
    const path = await (isImage(item.name) ? pickFile(title, "Images", images)
      : invoke<string | null>("pick_file", { title, filters: [] }));
    if (!path) return;
    const [file] = await invoke<Added[]>("zip_additions", { paths: [path] });
    if (!file) throw Error("Choose a different file.");
    // The name stays, so anything that points at it keeps working. Only the file type can change.
    const type = extension(file.name);
    const name = same(type, extension(item.name)) ? item.name
      : item.name.replace(TYPE, "") + (type && "." + type);
    if (items.some(other => other !== item && !other.removed && same(other.name, name))) throw Error(`${name} is already in this zip.`);
    const [before] = original(item);
    change(items.map(other => other === item ? { ...item, ...file, name, was: before } : other));
  }

  async function save(target: string | null) {
    const now = new Date();
    const result = await invoke<Saved>("save_zip", {
      source, target,
      removed: items.filter(item => item.index !== undefined && state(item)).map(item => item.index),
      added: items.filter(item => item.path && !item.removed).map(({ name, path, size }) => ({ name, path, size })),
      modified: [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()],
    });
    setSaved(result);
    await load(result.path);
  }

  async function saveAs() {
    const target = await savePath(source!.path.split(/[\\/]/).pop()!, "zip");
    if (target) await save(target);
  }

  const crumbs = folders.filter(name => folder.startsWith(name)).sort((a, b) => a.length - b.length);

  function actions(target: string | Item, status: string | undefined) {
    const what = label(typeof target === "string" ? target : target.name);
    return <>
      {status && <span className="zip-state" data-state={status}>{status}</span>}
      {status && <button className="wwk-btn sm" aria-label={`Undo ${what}`} onClick={() => undo(target)}>Undo</button>}
      {status !== "Removed" && <>
        {typeof target !== "string" && <button className="wwk-btn sm" aria-label={`Replace ${what}`} onClick={() => run(() => replace(target))}>Replace</button>}
        <button className="wwk-btn sm" aria-label={`Remove ${what}`} onClick={() => remove(target)}>Remove</button>
      </>}
    </>;
  }

  return <ToolPanel title="Zip Editor" busy={busy} error={error}
    description="Replace, remove or add files inside a zip without unpacking it. Nothing changes until you save.">
    <div className="tool-row">
      <button className="wwk-btn" disabled={busy}
        onClick={() => void open(() => pickFile("Open zip", "Zip files", ["zip"]), "file")}>Open zip</button>
      {source && <span className="mono">{source.path}</span>}
    </div>
    {saved && <section className="tool-section">
      {saved.previous && <p role="status">Zip updated. The version from before is kept as {saved.previous.split(/[\\/]/).pop()}.</p>}
      <SendTo source="zip" paths={[saved.path]} />
    </section>}
    {source && <fieldset disabled={busy} className="tool-section" style={{ margin: 0 }}>
      <div className="tool-row">
        <nav className="tool-row zip-crumbs" aria-label="Folder in zip">
          {["", ...crumbs].map(name => <button key={name} className="wwk-btn sm" aria-current={!term && name === folder ? "page" : undefined}
            onClick={() => { setFolder(name); setQuery(""); }}>{label(name) || "Zip"}</button>)}
        </nav>
        <input type="search" className="wwk-input" aria-label="Search all folders" placeholder="Search all folders for a name"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="tool-row">
        <button className="wwk-btn" onClick={() => run(async () => add(await invoke("pick_files", { title: "Add files" })))}>Add files</button>
        <button className="wwk-btn" onClick={() => run(async () => {
          const path = await pickFolder("Add folder");
          if (path) await add([path]);
        })}>Add folder</button>
        <span className="tool-note">Adds to {folder ? label(folder) : "the top of the zip"}. A file with the same name is replaced.</span>
      </div>
      <ul className="zip-list" aria-label="Files in zip">
        {shownFolders.map(name => {
          const inside = items.filter(within(name));
          const left = inside.filter(item => !item.removed && !isFolder(item.name));
          const status = (["Removed", "Added"] as const).find(kind => inside.every(item => state(item) === kind));
          return <li key={name}>
            <span className="zip-thumb"><Icon name="Files & PDFs" size={26} /></span>
            <button className="zip-name" onClick={() => { setFolder(name); setQuery(""); }}>
              <strong>{label(name)}</strong>
              <span className="tool-note">{term && parent(name) ? parent(name) + " · " : ""}{count(left.length, "file")}</span>
            </button>
            {actions(name, status)}
          </li>;
        })}
        {listed.map(item => <li key={`${item.index ?? item.path} ${item.name}`}>
          <span className="zip-thumb">{thumbs[thumbKey(item)] ? <img src={thumbs[thumbKey(item)]} alt="" /> : <Icon name="file" size={24} />}</span>
          <span className="zip-name">
            <strong>{label(item.name)}</strong>
            <span className="tool-note">{term && parent(item.name) ? parent(item.name) + " · " : ""}{size(item.size)}</span>
          </span>
          {actions(item, state(item))}
        </li>)}
      </ul>
      {!shownFolders.length && !listed.length && <p>{term ? "Nothing in this zip matches that name." : "This folder is empty."}</p>}
      {shownFiles.length > LIMIT && <p className="tool-note">Showing the first {LIMIT} of {count(shownFiles.length, "file")}. Search to find the rest.</p>}
      <div className="tool-row">
        <button className="wwk-btn primary" disabled={!dirty} onClick={() => run(() => save(null))}>Update zip</button>
        <button className="wwk-btn" disabled={!dirty} onClick={() => run(saveAs)}>Save as new zip</button>
        <span className="tool-note">{changes.length ? changes.map(([kind, n]) => `${n} ${kind.toLowerCase()}`).join(", ") : dirty ? "Empty folder removed" : "No changes yet"}</span>
      </div>
      <p className="tool-note">Update zip keeps the same filename and moves the current version beside it, marked “(previous)”.</p>
    </fieldset>}
  </ToolPanel>;
}
