import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import type { ToolId } from "../workspace/catalog";
import { Modal } from "../workspace/SessionProvider";
import { useGuard } from "../workspace/guards";
import { WorkspaceContext } from "../workspace/session";
import { deleteRecord, duplicateRecord, listPresets, renameRecord, saveRecord, type Preset } from "./library";
import { hasPresets, panelOptions, presetOptions, type Options, type ToolOptions } from "./options";

type Props<T extends ToolId> = {
  tool: T;
  disabled?: boolean;
} & (
  | { step?: false; draft: Options & Record<keyof ToolOptions<T>, unknown>; apply(options: ToolOptions<T>): void }
  | { step: true; draft: Options; apply(options: Options): void }
);

export function Presets<T extends ToolId>(props: Props<T>) {
  const { tool, draft, disabled } = props;
  const guard = useGuard();
  const quick = useContext(WorkspaceContext)?.quick;
  const staged = !props.step && quick?.presets[tool];
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Preset[]>([]);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [remove, setRemove] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  if (!hasPresets(tool)) return null;

  async function run(action: () => Promise<void>) {
    setError("");
    setMessage("");
    setPending(true);
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { setPending(false); }
  }

  function named(value: string, except?: string) {
    const clean = value.trim();
    if (!clean) throw Error("Enter a preset name.");
    if (items.some(p => p.id !== except && p.value.name.toLowerCase() === clean.toLowerCase())) {
      throw Error("That name is already in use.");
    }
    return clean;
  }

  function change(action: () => Promise<unknown>, feedback: string) {
    void run(async () => {
      await action();
      setRemove("");
      setName("");
      setItems(await listPresets(tool));
      setMessage(feedback);
    });
  }

  function save(item?: Preset) {
    const title = item?.value.name ?? named(name);
    const options = presetOptions(tool, draft);
    return saveRecord("presets", item?.id ?? crypto.randomUUID(), 1, { name: title, tool, options });
  }

  function duplicate(item: Preset) {
    const base = item.value.name.slice(0, 85) + " copy";
    let title = base;
    let index = 2;
    while (items.some(p => p.value.name.toLowerCase() === title.toLowerCase())) title = base + " " + index++;
    return duplicateRecord("presets", item.id, title);
  }

  async function apply(item: Preset) {
    if (props.step) {
      props.apply(presetOptions(tool, item.value.options));
    } else {
      const settings = panelOptions(tool, draft, item.value.options);
      if (!await guard("replace", tool)) return;
      props.apply(settings);
      if (staged) quick?.stagePreset(tool);
    }
    setOpen(false);
  }

  function show() {
    setOpen(true);
    setRemove("");
    setName("");
    setItems([]);
    void run(async () => { setItems(await listPresets(tool)); });
  }

  return <>
    <button className="wwk-btn sm" disabled={disabled} onClick={show}>Custom Presets</button>
    {staged && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", overflowWrap: "anywhere", minWidth: 0 }}>
      <button className="wwk-btn sm primary" disabled={pending || disabled}
        style={{ whiteSpace: "normal", maxWidth: "100%" }}
        onClick={() => void run(() => apply(staged))}>Apply {staged.value.name}</button>
      <button className="wwk-btn sm" disabled={pending} onClick={() => quick?.stagePreset(tool)}>Dismiss preset</button>
      {disabled && <small>Finish setup in this tool to apply the preset.</small>}
      {error && !open && <span role="alert">{error}</span>}
    </div>}
    {open && createPortal(<Modal className="preset-dialog" aria-label="Custom Presets"
      style={{ width: 550, maxHeight: "85vh", overflow: "auto" }}
      onDismiss={() => setOpen(false)}>
      <div className="wwk-dialog-head">
        <strong>Custom Presets</strong>
        <button className="wwk-btn sm" onClick={() => setOpen(false)}>Close</button>
      </div>
      <div className="wwk-dialog-body" style={{ display: "grid", gap: 12, overflowWrap: "anywhere" }}>
        <div style={{ display: "flex", gap: 8 }}>
          <input className="wwk-input" style={{ flex: 1, minWidth: 0 }} aria-label="Preset name"
            maxLength={100} placeholder="Preset name" value={name} onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !pending && !e.nativeEvent.isComposing) change(() => save(), "Preset saved.");
            }} />
          <button className="wwk-btn primary" disabled={pending} onClick={() => change(() => save(), "Preset saved.")}>Save new</button>
        </div>
        <span className="dim">Enter a name to save or rename. Update replaces the saved settings with your current ones.</span>
        {error && <span role="alert" style={{ color: "var(--error)" }}>{error}</span>}
        {message && <span role="status">{message}</span>}
        {items.map(item => <div key={item.id} role="group" aria-label={item.value.name}
          style={{ display: "grid", gap: 6, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
          <strong>{item.value.name}</strong>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button className="wwk-btn sm primary" disabled={pending || disabled} onClick={() => void run(() => apply(item))}>Apply</button>
            <button className="wwk-btn sm" disabled={pending} onClick={() => change(() => save(item), "Preset updated.")}>Update</button>
            <button className="wwk-btn sm" disabled={pending} onClick={() => change(() => duplicate(item), "Preset copied.")}>Duplicate</button>
            <button className="wwk-btn sm" disabled={pending}
              onClick={() => change(() => renameRecord("presets", item.id, named(name, item.id)), "Preset renamed.")}>Rename</button>
            {remove === item.id ? <>
              <button className="wwk-btn sm" disabled={pending}
                onClick={() => change(() => deleteRecord("presets", item.id), "Preset deleted.")}>Confirm delete</button>
              <button className="wwk-btn sm" onClick={() => setRemove("")}>Cancel</button>
            </> : <button className="wwk-btn sm" disabled={pending} onClick={() => setRemove(item.id)}>Delete</button>}
          </div>
        </div>)}
      </div>
    </Modal>, document.body)}
  </>;
}
