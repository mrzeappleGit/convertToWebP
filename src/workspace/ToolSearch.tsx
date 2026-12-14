import { useLayoutEffect, useRef, useState } from "react";
import { searchTools, type Tool, type ToolId } from "./catalog";
import { Icon } from "./Dashboard";
import { Modal } from "./SessionProvider";
import { useWorkspace } from "./session";

export function ToolSummary({ tool }: { tool: Tool }) {
  return <>
    <span className="ws-icon" data-category={tool.category}><Icon name={tool.id} size={19} /></span>
    <span><strong>{tool.name}</strong><small>{tool.purpose}</small></span>
  </>;
}

export function ToolSearch({ open, onClose }: { open(id: ToolId): void; onClose(): void }) {
  const { prefs } = useWorkspace();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const selected = useRef<HTMLDivElement>(null);
  const results = searchTools(query, prefs.favorites);
  const active = results[index];
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  function choose(id: ToolId) {
    onClose();
    open(id);
  }

  return (
    <Modal className="ws-search" aria-label="Find a tool" onDismiss={onClose}>
      <div className="ws-query">
        <Icon name="search" size={21} />
        <input role="combobox" aria-label="Find a tool" aria-controls="tool-results" aria-expanded="true"
          aria-autocomplete="list" aria-activedescendant={active && `result-${active.id}`}
          placeholder="Search tools, tasks or formats…" autoComplete="off" spellCheck={false}
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (!active || event.nativeEvent.isComposing || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
            if (event.key === "Enter") {
              event.preventDefault();
              choose(active.id);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setIndex((index + step + results.length) % results.length);
            }
          }} />
        <button aria-label="Close search" className="wwk-iconbtn" onClick={onClose}><Icon name="close" /></button>
      </div>
      <div className="ws-options" role="listbox" aria-label="Tools" id="tool-results">
        {results.map(tool => (
          <div className="ws-option" key={tool.id} role="option" aria-label={tool.name} id={`result-${tool.id}`}
            aria-selected={tool === active} ref={tool === active ? selected : null}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(tool.id)}>
            <ToolSummary tool={tool} />
            {prefs.favorites.includes(tool.id) && <Icon name="Favorites" size={15} filled />}
          </div>
        ))}
      </div>
      <div role="status" className="ws-search-status">
        {active ? <><span>{index + 1} of {results.length}</span>
          <span aria-hidden="true"><kbd>↑</kbd> <kbd>↓</kbd> Select&emsp;<kbd>Enter</kbd> Open&emsp;<kbd>Esc</kbd> Close</span>
        </> : "No tools found. Try another task or format."}
      </div>
    </Modal>
  );
}
