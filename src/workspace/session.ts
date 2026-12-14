import { createContext, useCallback, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { ToolId } from "./catalog";
import type { useQuickActions } from "../automation/QuickActions";
import type { Status } from "./guards";
import type { Prefs } from "./preferences";
import type { changeTab, Tabs, WorkId } from "./tabs";

export { useGuard } from "./guards";

interface Session {
  quick: ReturnType<typeof useQuickActions>;
  tabs: Tabs;
  dispatch: Dispatch<Parameters<typeof changeTab>[1]>;
  prefs: Prefs;
  setPrefs: Dispatch<SetStateAction<Prefs>>;
  busy: (id: ToolId) => boolean;
  transferring: (id: ToolId) => boolean;
  setTransferring: (id: ToolId, value: boolean) => void;
  claimTransfer: (id: ToolId) => boolean;
  installing: boolean;
  prompting: boolean;
  isPrompting: () => boolean;
  onGoTo: (dismiss: () => void) => () => void;
  canStartEntry: () => boolean;
  setInstalling: (value: boolean) => void;
  closeTab: (id: ToolId, onApproved: () => void) => void;
  report: (id: WorkId, status?: Status) => void;
}

export const WorkspaceContext = createContext<Session | null>(null);
export const ToolContext = createContext<{ id: ToolId; active: boolean } | null>(null);

export function useWorkspace() {
  const session = useContext(WorkspaceContext);
  if (!session) throw new Error("Workspace needs a SessionProvider");
  return session;
}

export function useTool() { return useContext(ToolContext); }

/** Close overlays in the same event that reveals a busy tool. */
export function useDismissOnGoTo(dismiss: () => void) {
  const { onGoTo } = useWorkspace();
  useLayoutEffect(() => onGoTo(dismiss), [onGoTo, dismiss]);
}

export function useToolStatus(busy: boolean, dirty: boolean, replacingDirty?: () => boolean) {
  useWorkStatus(useTool()?.id, busy, dirty, replacingDirty);
}

export function useWorkStatus(id: WorkId | undefined, busy: boolean, dirty: boolean, replacingDirty?: () => boolean) {
  const report = useContext(WorkspaceContext)?.report;
  useLayoutEffect(() => {
    if (id && report) report(id, { busy, dirty, replacingDirty });
  }, [id, report, busy, dirty, replacingDirty]);
  useLayoutEffect(() => () => { if (id && report) report(id); }, [id, report]);
}

/** Count overlapping async reads and dialogs until the last one settles. */
export function usePending() {
  const [count, setCount] = useState(0);
  const track = useCallback(<T,>(promise: Promise<T>) => {
    setCount(n => n + 1);
    return promise.finally(() => setCount(n => n - 1));
  }, []);
  return [count > 0, track] as const;
}
