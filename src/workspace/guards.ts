import { getQueue } from "../automation/queue";
import { createContext, useContext } from "react";
import type { WorkId } from "./tabs";

export type Action = "close" | "replace" | "quit" | "install";
export type Guard = (action: Action, id?: WorkId) => Promise<boolean>;
export const GuardContext = createContext<Guard>(async () => true);
export function useGuard(): Guard {
  return useContext(GuardContext);
}

export function needsQueueGuard(action: Action) {
  return (action === "quit" || action === "install") && getQueue().pending > 0;
}

export type Status = { busy: boolean; dirty: boolean; replacingDirty?: () => boolean };

export function checkWork(statuses: Map<WorkId, Status>, transfers: ReadonlySet<WorkId>, action: Action, target?: WorkId) {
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
