import { createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";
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
    deliver(hex: string, signal?: AbortSignal) {
      if (unavailable || signal?.aborted) return Promise.resolve(false);
      pending?.();
      return new Promise<boolean>(resolve => {
        const cancel = () => pending?.();
        const timer = window.setTimeout(cancel, 30000);
        signal?.addEventListener("abort", cancel);
        pending = receive => {
          pending = undefined;
          window.clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          if (signal?.aborted) return resolve(false);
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
  const current = useRef<AbortController | undefined>(undefined);
  const cancelOffer = useCallback(() => current.current?.abort(), []);
  useLayoutEffect(() => cancelOffer, [cancelOffer]);
  async function offerColor(hex: string): Promise<boolean> {
    cancelOffer();
    current.current = new AbortController();
    const { signal } = current.current;
    if (!workspace || !channel || !await guard("replace", "contrast") || signal.aborted
      || !workspace.claimTransfer("contrast")) return false;
    try {
      workspace.dispatch({ open: "contrast" });
      return await channel.deliver(hex, signal);
    } finally {
      workspace.setTransferring("contrast", false);
    }
  }
  return { offerColor, cancelOffer };
}
