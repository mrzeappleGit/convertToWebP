import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import { usePersistentState } from "../useSettings";
import { tools, type ToolId } from "./catalog";

export type Recent = { path: string; tool: ToolId; at: number };
export type Prefs = { favorites: ToolId[]; collapsed: boolean; history: boolean; recent: Recent[] };

const recentLimit = 20;
const maxDateMs = 8.64e15;
const toolIds = new Set<string>(tools.map(tool => tool.id));

function isToolId(value: unknown): value is ToolId {
  return typeof value === "string" && toolIds.has(value);
}

function readRecent(raw: unknown): Recent[] {
  if (!Array.isArray(raw)) return [];
  const byPath = new Map<string, Recent>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { path, tool, at } = item;
    if (typeof path !== "string" || !path.trim() || path.includes("\0")) continue;
    if (!isToolId(tool) || !Number.isSafeInteger(at) || at < 0 || at > maxDateMs) continue;
    const previous = byPath.get(path);
    if (!previous || at > previous.at) byPath.set(path, { path, tool, at });
  }
  return [...byPath.values()].sort((a, b) => b.at - a.at).slice(0, recentLimit);
}

export function readPrefs(raw: unknown): Prefs {
  const data = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const history = data.history !== false;
  return {
    favorites: Array.isArray(data.favorites)
      ? [...new Set(data.favorites.filter(isToolId))]
      : ["converter", "vcompress", "crop", "renamer"],
    collapsed: data.collapsed === true,
    history,
    recent: history ? readRecent(data.recent) : [],
  };
}

export function remember(p: Prefs, item: Recent): Prefs {
  return { ...p, recent: p.history ? readRecent([item, ...p.recent]) : [] };
}

export function useWorkspacePrefs(): [Prefs, Dispatch<SetStateAction<Prefs>>] {
  const [stored, setStored] = usePersistentState("cipherloom.workspace.v1", readPrefs(null));
  // Validate once before usePersistentState writes the restored data back on mount.
  const [validated, setValidated] = useState(false);
  const prefs = validated ? stored : readPrefs(stored);
  if (!validated) {
    setStored(prefs);
    setValidated(true);
  }

  const setPrefs = useCallback<Dispatch<SetStateAction<Prefs>>>(update => {
    setStored(prev => readPrefs(typeof update === "function" ? update(prev) : update));
  }, [setStored]);
  return [prefs, setPrefs];
}
