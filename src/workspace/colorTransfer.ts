import { createContext, useContext, useEffect, useRef } from "react";
import { useGuard, WorkspaceContext } from "./session";

type Receiver = (hex: string) => void;

// One ephemeral handoff per workspace. A lazy Contrast pane can mount after
// dispatch. Never leave a value behind for a later mount or a different session.
export function createColorTransfer() {
  let receiver: Receiver | undefined;
  let pending: ((receive?: Receiver) => void) | undefined;
  let unavailable = false;
  return {
    register(receive: Receiver) {
      receiver = receive;
      pending?.(receive);
      return () => { receiver = undefined; };
    },
    deliver(hex: string) {
      pending?.();
      if (unavailable) return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        const timer = window.setTimeout(() => pending?.(), 30000);
        pending = receive => {
          pending = undefined;
          window.clearTimeout(timer);
          receive?.(hex);
          resolve(!!receive);
        };
        if (receiver) pending(receiver);
      });
    },
    failed() {
      unavailable = true;
      pending?.();
      return () => { unavailable = false; };
    },
  };
}

export const ColorTransfer = createContext<ReturnType<typeof createColorTransfer> | null>(null);

export function useOfferColor() {
  const workspace = useContext(WorkspaceContext);
  const channel = useContext(ColorTransfer);
  const guard = useGuard();
  const latest = useRef(0);
  useEffect(() => () => { latest.current++; }, []);
  return async function offerColor(hex: string): Promise<boolean> {
    const id = ++latest.current;
    if (!workspace || !channel || !await guard("replace", "contrast") || id !== latest.current
      || !workspace.claimTransfer("contrast")) return false;
    try {
      workspace.dispatch({ open: "contrast" });
      return await channel.deliver(hex);
    } finally {
      workspace.setTransferring("contrast", false);
    }
  };
}
