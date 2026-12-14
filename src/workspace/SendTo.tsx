import { useState } from "react";
import type { ToolId } from "./catalog";
import { useChooseInput } from "./chooser";

export function SendTo({ source, paths }: { source: ToolId; paths: string[] }) {
  const choose = useChooseInput();
  const [selected, setSelected] = useState("");
  const outputs = [...new Set(paths)];
  const path = outputs.includes(selected) ? selected : outputs[0];
  if (!path) return null;

  return (
    <div className="wwk-field-row ws-send-to">
      {outputs.length > 1 ? (
        <select className="wwk-input" aria-label="Saved output" title={path}
          value={path} onChange={event => setSelected(event.target.value)}>
          {outputs.map(file => <option key={file} value={file}>{file.split(/[\\/]/).pop()}</option>)}
        </select>
      ) : (
        <span className="mono dim" title={path}>Saved: {path}</span>
      )}
      <button className="wwk-btn" onClick={() => void choose([path], source)}>Send to</button>
    </div>
  );
}
