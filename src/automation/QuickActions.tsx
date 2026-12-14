import { useCallback, useEffect, useState } from "react";
import { invoke } from "../invoke";
import { isDesktop } from "../workspace/desktop";
import { searchTools, tools, type Tool, type ToolId } from "../workspace/catalog";
import type { Preset } from "./library";
import type { Workflow } from "./graph";

type Saved = { presets: Preset[]; workflows: Workflow[] };
type SavedResult =
  | { kind: "Presets"; id: string; name: string; preset: Preset; tool: Tool }
  | { kind: "Workflows"; id: string; name: string; workflow: Workflow };
export type ActionResult = SavedResult | { kind: "Tools"; id: ToolId; name: string; tool: Tool };
const empty: Saved = { presets: [], workflows: [] };

export function searchActions(query: string, favorites: ToolId[] = [], saved: Saved = empty): ActionResult[] {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const results: ActionResult[] = searchTools(query, favorites).map(tool => ({
    kind: "Tools", id: tool.id, name: tool.name, tool,
  }));
  for (const preset of saved.presets) {
    const tool = tools.find(t => t.id === preset.value.tool);
    const name = preset.value.name;
    if (tool && matches(name + " Presets " + tool.name))
      results.push({ kind: "Presets", id: preset.id, name, preset, tool });
  }
  for (const workflow of saved.workflows) {
    if (matches(workflow.name + " Workflows"))
      results.push({ kind: "Workflows", id: workflow.graph.id, name: workflow.name, workflow });
  }
  return results;
}

// Each opening gets its own validated snapshots. Never subscribe to or keep a
// library cache across searches, including when a prior read completes late.
export function useActionResults(query: string, favorites: ToolId[]) {
  const [saved, setSaved] = useState<Saved>(empty);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    void Promise.allSettled([
      import("./library").then(m => m.listPresets()),
      import("./graph").then(m => m.listWorkflows()),
    ]).then(([presets, workflows]) => {
      if (!active) return;
      setSaved({
        presets: presets.status === "fulfilled" ? presets.value : [],
        workflows: workflows.status === "fulfilled" ? workflows.value : [],
      });
      if (presets.status === "rejected" || workflows.status === "rejected")
        setError("Some saved actions could not be loaded.");
    });
    return () => { active = false; };
  }, []);
  return { results: searchActions(query, favorites, saved), error };
}

const storage = "cipherloom.quickActions.shortcut";
function savedBinding() {
  try { return localStorage.getItem(storage) ?? ""; }
  catch { return ""; }
}

export function useQuickActions() {
  const [workflow, setWorkflow] = useState<{ key: string; initial: Workflow }>();
  const [presets, setPresets] = useState<Partial<Record<ToolId, Preset>>>({});
  const supported = isDesktop() && /^Win/.test(navigator.platform);
  const [binding, setBinding] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(() => supported && !!savedBinding());

  const configure = useCallback(async (next: string | null) => {
    if (!supported) return;
    setPending(true);
    setError("");
    try {
      await invoke("set_shortcut", { binding: next });
      setBinding(next ?? "");
      try {
        if (next) localStorage.setItem(storage, next);
        else localStorage.removeItem(storage);
      } catch { setError("Changed for this session only. Could not save the preference."); }
    } catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }, [supported]);

  useEffect(() => {
    const saved = supported && savedBinding();
    if (!saved) return;
    let active = true;
    // Skip StrictMode's discarded mount. Native exit releases the registration.
    queueMicrotask(() => { if (active) void configure(saved); });
    return () => { active = false; };
  }, [configure, supported]);

  return {
    workflow,
    stageWorkflow: (initial: Workflow) => setWorkflow({ key: crypto.randomUUID(), initial }),
    presets,
    stagePreset: (tool: ToolId, item?: Preset) => setPresets(prev => ({ ...prev, [tool]: item })),
    shortcut: { supported, binding, saved: savedBinding(), pending, error, configure },
  };
}
