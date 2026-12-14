import type { ReactNode } from "react";
import { invoke } from "../invoke";
import "../styles/tools.css";

/* eslint-disable react-refresh/only-export-components -- shared panel actions are part of the lazy panel module */
export function pickFile(title: string, name: string, extensions: string[]) {
  return invoke<string | null>("pick_file", { title, filters: [{ name, extensions }] });
}

export function pickFolder(title: string) {
  return invoke<string | null>("pick_folder", { title });
}

export function savePath(name: string, extension: string): Promise<string | null> {
  return invoke<string | null>("save_file_dialog", {
    title: "Save " + extension.toUpperCase(),
    defaultName: name,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

/* eslint-enable react-refresh/only-export-components */

type PanelProps = {
  title: string;
  description?: string;
  busy?: boolean;
  error?: string;
  presets?: ReactNode;
  children: ReactNode;
};

export function ToolPanel({ title, description, busy, error, presets, children }: PanelProps) {
  return (
    <section className="tool-panel" aria-label={title}>
      <div className="tool-body">
        <header>
          <div className="tool-row">
            <h1>{title}</h1>
            {presets}
            {busy && <span role="status">Working…</span>}
          </div>
          {description && <p className="tool-note">{description}</p>}
        </header>
        {error && <p role="alert">{error}</p>}
        {children}
      </div>
    </section>
  );
}
