import { createContext, useContext } from "react";
import type { ToolId } from "./catalog";

export type Action = "close" | "replace" | "quit" | "install";
export type Guard = (action: Action, id?: ToolId) => Promise<boolean>;
export const GuardContext = createContext<Guard>(async () => true);
export function useGuard(): Guard {
  return useContext(GuardContext);
}

export type Status = { busy: boolean; dirty: boolean; replacingDirty?: () => boolean };

export function checkWork(statuses: Map<ToolId, Status>, transfers: Set<ToolId>, action: Action, target?: ToolId) {
  const ids = target ? [target] : [...new Set([...statuses.keys(), ...transfers])];
  const busy = ids.filter(id => statuses.get(id)?.busy || transfers.has(id));
  if (busy.length) return { busy: true, ids: busy };
  const dirty = ids.filter(id => {
    const status = statuses.get(id);
    return action === "replace" && status?.replacingDirty ? status.replacingDirty() : status?.dirty;
  });
  if (dirty.length) return { busy: false, ids: dirty };
  return null;
}
