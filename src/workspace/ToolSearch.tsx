import { useLayoutEffect, useRef, useState } from "react";
import type { Tool, ToolId } from "./catalog";
import { useActionResults, type ActionResult } from "../automation/QuickActions";
import { Icon } from "./Dashboard";
import { Modal } from "./SessionProvider";
import { useGuard, useWorkspace } from "./session";

function ShortcutDialog({ close }: { close(): void }) {
  const { supported, binding, saved, pending, error, configure } = useWorkspace().quick.shortcut;
  const [value, setValue] = useState(binding || saved || "Ctrl+Alt+K");
  return <Modal className="ws-guard" aria-label="Global shortcut" onDismiss={close}>
    <strong className="wwk-dialog-head">Global shortcut</strong>
    <div className="wwk-dialog-body" style={{ display: "grid", gap: 10 }}>
      {supported ? <>
        <span>Open Quick Actions from another app while CipherLoom is running.</span>
        <span>Use Ctrl+Alt or Ctrl+Shift with a letter A to X. Y and Z are reserved for undo and redo.</span>
        <input aria-label="Shortcut binding" className="wwk-input" disabled={pending} value={value}
          onChange={e => setValue(e.target.value)} spellCheck={false} />
        <span role="status">{pending ? "Updating…" : binding ? "Active · " + binding : "Off"}</span>
        {error && <span role="alert">{error}</span>}
      </> : <span>Global shortcuts are only available in the Windows desktop app.</span>}
      <span>{/Mac/.test(navigator.platform) ? "Cmd" : "Ctrl"}+K still opens search in CipherLoom.</span>
    </div>
    <div className="wwk-dialog-foot">
      {supported && <>
        <button className="wwk-btn primary" disabled={pending || !value.trim()}
          onClick={() => void configure(value.trim())}>{binding ? "Update" : "Enable"}</button>
        {(binding || saved) && <button className="wwk-btn" disabled={pending}
          onClick={() => void configure(null)}>Disable</button>}
      </>}
      <button className="wwk-btn" onClick={close}>Done</button>
    </div>
  </Modal>;
}

export function ToolSummary({ tool }: { tool: Tool }) {
  return <>
    <span className="ws-icon" data-category={tool.category}><Icon name={tool.id} size={19} /></span>
    <span><strong>{tool.name}</strong><small>{tool.purpose}</small></span>
  </>;
}

export function ToolSearch({ open, onClose }: { open(id: ToolId): void; onClose(): void }) {
  const { prefs, dispatch, quick } = useWorkspace();
  const guard = useGuard();
  const [settings, setSettings] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const selected = useRef<HTMLDivElement>(null);
  const { results, error } = useActionResults(query, prefs.favorites);
  const active = results[index];
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [index, query, results.length]);

  async function choose(item: ActionResult) {
    onClose();
    if (item.kind === "Workflows") {
      if (!await guard("replace", "Workflow Builder")) return;
      quick.stageWorkflow(item.workflow);
      dispatch({ page: "Workflow Builder" });
    } else {
      if (item.kind === "Presets") quick.stagePreset(item.tool.id, item.preset);
      open(item.tool.id);
    }
  }

  const optionId = (item: ActionResult) => "result-" + item.kind + "-" + item.id;
  return <>
    <Modal className="ws-search" aria-label="Find a tool" onDismiss={onClose}>
      <div className="ws-query">
        <Icon name="search" size={21} />
        <input role="combobox" aria-label="Find a tool" aria-controls="tool-results" aria-expanded="true"
          aria-autocomplete="list" aria-activedescendant={active && optionId(active)}
          placeholder="Search tools, presets or workflows…" autoComplete="off" spellCheck={false}
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (!active || event.nativeEvent.isComposing || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
            if (event.key === "Enter") {
              event.preventDefault();
              void choose(active);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setIndex((index + step + results.length) % results.length);
            }
          }} />
        <button className="wwk-btn sm" onClick={() => setSettings(true)}>Global shortcut</button>
        <button aria-label="Close search" className="wwk-iconbtn" onClick={onClose}><Icon name="close" /></button>
      </div>
      {quick.shortcut.error && !settings && <small role="alert">Global shortcut · {quick.shortcut.error}</small>}
      {error && <small role="alert">{error}</small>}
      <div className="ws-options" role="listbox" aria-label="Quick Actions" id="tool-results">
        {["Tools", "Presets", "Workflows"].map(kind => {
          const group = results.filter(item => item.kind === kind);
          return group.length ? <div key={kind} role="group" aria-label={kind}>
            <div className="ws-caption">{kind}</div>
            {group.map(item => (
              <div className="ws-option" key={item.id} role="option" aria-label={item.name} id={optionId(item)}
                aria-selected={item === active} ref={item === active ? selected : null}
                onMouseDown={event => event.preventDefault()} onClick={() => void choose(item)}>
                {item.kind === "Tools" ? <>
                  <ToolSummary tool={item.tool} />
                  {prefs.favorites.includes(item.id) && <Icon name="Favorites" size={15} filled />}
                </> : <>
                  <span className="ws-icon"><Icon name={item.kind === "Presets" ? item.tool.id : "Workflow Builder"} /></span>
                  <span style={{ overflowWrap: "anywhere" }}><strong>{item.name}</strong>
                    <small>{item.kind === "Presets" ? item.tool.name + " preset" : "Open in Workflow Builder"}</small></span>
                </>}
              </div>
            ))}
          </div> : null;
        })}
      </div>
      <div role="status" className="ws-search-status">
        {active ? <><span>{index + 1} of {results.length}</span>
          <span aria-hidden="true"><kbd>↑</kbd> <kbd>↓</kbd> Select&emsp;<kbd>Enter</kbd> Open&emsp;<kbd>Esc</kbd> Close</span>
        </> : "No tools, presets or workflows found."}
      </div>
    </Modal>
    {settings && <ShortcutDialog close={() => setSettings(false)} />}
  </>;
}
