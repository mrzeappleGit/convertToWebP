import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pickFile, ToolPanel } from "../components/ToolPanel";
import { invoke } from "../invoke";
import { images } from "../workspace/catalog";
import { inspect } from "../workspace/inputs";
import { Modal } from "../workspace/SessionProvider";
import { useGuard, usePending, useWorkStatus } from "../workspace/session";
import { checkBrand, listKits, readFont, readLogo, saveKit, type BrandKit, type BrandSnapshot } from "./brand";
import { deleteRecord } from "./library";

const blank: BrandKit = { name: "", logo: null, colors: ["#224466"], fonts: [] };
const fit = { minWidth: 0, maxWidth: "100%", flex: "1 1 130px" };
const swatch = (value: string) => /^#[\da-f]{6}$/i.test(value) ? value : "#000000";

function Samples({ kit, preview }: { kit: BrandKit; preview?: string | null }) {
  return <>
    {preview && <img alt="Logo preview" src={"data:image/png;base64," + preview}
      style={{ maxWidth: "100%", maxHeight: 140, objectFit: "contain", alignSelf: "center" }} />}
    {kit.logo && <p className="tool-note" style={{ userSelect: "text" }}>
      {kit.logo.path} · {kit.logo.width} × {kit.logo.height}
    </p>}
    <div style={{ display: "flex", borderRadius: 6, overflow: "hidden" }}>
      {kit.colors.map((color, i) => <div key={i} title={color} style={{ backgroundColor: swatch(color), flex: 1, height: 38 }} />)}
    </div>
    {kit.fonts.map(face => <div key={face.name}>
      <span style={{ display: "block", fontFamily: JSON.stringify(face.family), fontSize: 24,
        fontWeight: face.weight, fontStyle: face.style }}>
        {kit.name.trim() || "Aa 0123"}
      </span>
      <span className="tool-note">{face.name}</span>
    </div>)}
  </>;
}

export function BrandKits() {
  const guard = useGuard();
  const [busy, track] = usePending();
  const [items, setItems] = useState<BrandSnapshot[]>([]);
  const [installed, setInstalled] = useState<string[]>([]);
  const [id, setId] = useState("");
  const [draft, setDraft] = useState(blank);
  const [preview, setPreview] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useWorkStatus("Brand Kits", busy, dirty);

  useEffect(() => {
    let current = true;
    void track(Promise.all([listKits(), invoke<string[]>("installed_fonts")])).then(([kits, fonts]) => {
      if (!current) return;
      setItems(kits);
      setInstalled(fonts ?? []);
    }, reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [track]);

  function run(action: () => Promise<void>) {
    setError("");
    setMessage("");
    setRemoving(false);
    void track(action()).catch(reason => setError(String(reason)));
  }

  function edit(change: Partial<BrandKit>) {
    setDraft({ ...draft, ...change });
    setDirty(true);
    setError("");
    setMessage("");
    setRemoving(false);
  }

  function reset(kit?: BrandSnapshot) {
    setDraft(kit ? { name: kit.name, logo: kit.logo, colors: kit.colors, fonts: kit.fonts } : blank);
    setId(kit?.id ?? "");
    setPreview(null);
    setDirty(false);
  }

  async function select(key: string) {
    if (!await guard("replace", "Brand Kits")) return;
    const kit = items.find(item => item.id === key);
    run(async () => {
      // Keep the references editable even if a logo or face needs replacing.
      reset(kit);
      if (kit) setPreview(await checkBrand(kit, true));
    });
  }

  async function save() {
    if (items.some(item => item.id !== id && item.name.toLowerCase() === draft.name.trim().toLowerCase())) {
      throw Error("That kit name is already in use.");
    }
    const key = id || crypto.randomUUID();
    await saveKit(key, draft);
    setId(key);
    setDraft({ ...draft, name: draft.name.trim() });
    setDirty(false);
    setItems(await listKits());
    setMessage("Kit saved.");
  }

  async function remove() {
    if (!await guard("replace", "Brand Kits")) return;
    run(async () => {
      await deleteRecord("kits", id);
      reset();
      setItems(await listKits());
      setMessage("Kit deleted.");
    });
  }

  async function chooseLogo() {
    const input = await inspect(() => pickFile("Choose logo", "Images", images), "file");
    if (!input) return;
    const result = await readLogo(input.path);
    edit({ logo: result.logo });
    setPreview(result.preview);
  }

  async function chooseFont(index: number, name: string) {
    const fonts = [...draft.fonts];
    if (name) fonts[index] = await readFont(name);
    else fonts.splice(index, 1);
    edit({ fonts });
  }

  return <ToolPanel title="Brand Kits" busy={busy} error={error}
    description="Reuse colors, installed fonts and a local logo. Keep the original logo in place.">
    <div className="tool-row">
      <select aria-label="Saved kits" className="wwk-input" style={fit} disabled={busy}
        value={id} onChange={e => void select(e.target.value)}>
        <option value="">New kit</option>
        {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <button className="wwk-btn" disabled={busy} onClick={() => void select("")}>New kit</button>
      {id && (removing ? <>
        <button className="wwk-btn" disabled={busy} onClick={() => void remove()}>Confirm delete</button>
        <button className="wwk-btn" onClick={() => setRemoving(false)}>Cancel</button>
      </> : <button className="wwk-btn" disabled={busy} onClick={() => setRemoving(true)}>Delete kit</button>)}
    </div>
    <div className="tool-grid">
      <section className="tool-section">
        <label>Kit name
          <input value={draft.name} className="wwk-input" maxLength={100} disabled={busy} style={{ display: "block", width: "100%" }}
            onChange={e => edit({ name: e.target.value })} />
        </label>
        <h2>Colors</h2>
        {draft.colors.map((color, i) => {
          const change = (value: string) => edit({ colors: draft.colors.map((c, j) => i === j ? value : c) });
          return <div key={i} className="tool-row">
            <input aria-label={"Color " + (i + 1)} type="color" value={swatch(color)} disabled={busy}
              onChange={e => change(e.target.value)} />
            <input aria-label={"Hex " + (i + 1)} className="wwk-input" style={fit} value={color} maxLength={7}
              disabled={busy} onChange={e => change(e.target.value)} />
            {draft.colors.length > 1 && <button className="wwk-btn sm" disabled={busy} aria-label={"Remove color " + (i + 1)}
              onClick={() => edit({ colors: draft.colors.filter((_, j) => j !== i) })}>Remove</button>}
          </div>;
        })}
        {draft.colors.length < 8 && <button className="wwk-btn" disabled={busy}
          onClick={() => edit({ colors: [...draft.colors, "#ffffff"] })}>Add color</button>}
        <h2>Fonts</h2>
        {Array.from({ length: Math.min(4, draft.fonts.length + 1) }, (_, index) => {
          const name = draft.fonts[index]?.name ?? "";
          return <select key={index} className="wwk-input" style={{ maxWidth: "100%" }} aria-label={"Font " + (index + 1)}
            disabled={busy} value={name} onChange={e => run(() => chooseFont(index, e.target.value))}>
            <option value="">{name ? "Remove font" : "Add installed font"}</option>
            {name && !installed.includes(name) && <option disabled>{name}</option>}
            {installed.filter(n => n === name || !draft.fonts.some(f => f.name === n)).map(n => <option key={n}>{n}</option>)}
          </select>;
        })}
        <div className="tool-row">
          <button className="wwk-btn" disabled={busy} onClick={() => run(chooseLogo)}>Choose logo</button>
          {draft.logo && <button className="wwk-btn" disabled={busy}
            onClick={() => { setPreview(null); edit({ logo: null }); }}>Remove logo</button>}
        </div>
      </section>
      <section className="tool-section">
        <h2>Preview</h2>
        <Samples kit={draft} preview={preview} />
        <div className="tool-row">
          <button className="wwk-btn primary" disabled={busy || !dirty} onClick={() => run(save)}>Save kit</button>
          {dirty && <button className="wwk-btn" disabled={busy} onClick={() => void select(id)}>Discard edits</button>}
          {message && <span role="status">{message}</span>}
        </div>
      </section>
    </div>
  </ToolPanel>;
}

type Choice = {
  tool: "watermark" | "screenshot" | "captions";
  disabled: boolean;
  apply(kit: BrandSnapshot, color: string, font?: BrandKit["fonts"][number]): void;
};

export function BrandChoice(props: Choice) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="wwk-btn sm" disabled={props.disabled} onClick={() => setOpen(true)}>Brand kit</button>
    {open && createPortal(<KitDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

function KitDialog({ tool, disabled, apply, close }: Choice & { close(): void }) {
  const [items, setItems] = useState<BrandSnapshot[]>();
  const [kit, setKit] = useState<BrandSnapshot>();
  const [preview, setPreview] = useState<string | null>(null);
  const [color, setColor] = useState("");
  const [font, setFont] = useState("");
  const [error, setError] = useState("");
  const [busy, track] = usePending();
  const guard = useGuard();
  const canceled = useRef(false);
  useLayoutEffect(() => {
    canceled.current = false;
    return () => { canceled.current = true; };
  }, []);
  useEffect(() => { void listKits().then(setItems, e => setError(String(e))); }, []);

  function run(action: () => Promise<void>) {
    setError("");
    void track(action()).catch(e => setError(String(e)));
  }

  async function choose(item: BrandSnapshot) {
    setKit(undefined);
    setPreview(await checkBrand(item, true));
    setKit(item);
    setColor(item.colors[0]);
    setFont(item.fonts[0]?.name ?? "");
  }

  async function commit() {
    if (!kit) return;
    await checkBrand(kit);
    if (canceled.current || !await guard("replace", tool) || canceled.current) return;
    apply(kit, color, kit.fonts.find(face => face.name === font));
    close();
  }

  return <Modal aria-label="Brand kit" onDismiss={close} style={{ width: 480, maxHeight: "85vh", overflow: "auto" }}>
    <div className="wwk-dialog-head">
      <strong>Brand kit</strong>
      <button className="wwk-btn sm" onClick={close}>Cancel</button>
    </div>
    <div className="wwk-dialog-body" style={{ display: "grid", gap: 12, overflowWrap: "anywhere" }}>
      {items?.length === 0 && <span>Create a kit under Automation → Brand Kits.</span>}
      <div className="tool-row">
        {items?.map(item => <button key={item.id} className="wwk-btn" disabled={busy || disabled}
          aria-pressed={item.id === kit?.id} onClick={() => run(() => choose(item))}>{item.name}</button>)}
      </div>
      {busy && <span role="status">Checking assets…</span>}
      {error && <span role="alert" style={{ color: "var(--error)" }}>{error}</span>}
      {kit && <>
        <Samples kit={kit} preview={preview} />
        <div className="tool-row">
          {kit.colors.map((c, i) => <button key={i} className={"wwk-btn sm" + (color === c ? " primary" : "")}
            disabled={busy} aria-pressed={color === c} onClick={() => setColor(c)}>{c}</button>)}
        </div>
        <div className="tool-row">
          {kit.fonts.map(face => <button key={face.name} className={"wwk-btn sm" + (font === face.name ? " primary" : "")}
            disabled={busy} aria-pressed={font === face.name} onClick={() => setFont(face.name)}>{face.name}</button>)}
        </div>
        {tool === "watermark" && kit.logo && <span>Starts with the logo. Switch to Text to use the selected style.</span>}
        {tool === "screenshot" && <span>Applies to new annotations only.</span>}
        <button className="wwk-btn primary" disabled={busy || disabled} onClick={() => run(commit)}>Apply kit</button>
      </>}
    </div>
  </Modal>;
}
