import { useState } from "react";
import type { ToolId } from "./catalog";
import { useChooseInput } from "./InputChooser";

export function SendTo({ source, paths }: { source: ToolId; paths: string[] }) {
  const choose = useChooseInput();
  const [index, setIndex] = useState(0);
  const path = paths[index] ?? paths[0];
  if (!path) return null;

  return (
    <div className="wwk-field-row ws-send-to">
      {paths.length > 1 ? (
        <select className="wwk-input" aria-label="Saved output" title={path}
          value={index} onChange={event => setIndex(Number(event.target.value))}>
          {paths.map((file, i) => <option key={i} value={i}>{file.split(/[\\/]/).pop()}</option>)}
        </select>
      ) : (
        <span className="mono dim" title={path}>Saved: {path}</span>
      )}
      <button className="wwk-btn" onClick={() => void choose([path], source)}>Send to</button>
    </div>
  );
}
