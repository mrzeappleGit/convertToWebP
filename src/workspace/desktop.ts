import { useEffect, useEffectEvent } from "react";

export const isDesktop = () => !!window.__TAURI_INTERNALS__ || ("isTauri" in window && !!window.isTauri);
let events: Promise<typeof import("@tauri-apps/api/event")> | undefined;
let windowApi: Promise<typeof import("@tauri-apps/api/window")> | undefined;
async function currentWindow() {
  const { getCurrentWindow } = await (windowApi ??= import("@tauri-apps/api/window"));
  return getCurrentWindow();
}

export async function subscribeDrop(receive: (paths: string[]) => void): Promise<() => void> {
  if (!isDesktop()) return () => {};
  const current = await currentWindow();
  if (!current.onDragDropEvent) return () => {};
  return current.onDragDropEvent(({ payload }) => {
    if (payload.type === "drop") receive(payload.paths);
  });
}

export async function subscribeClose(allow: () => Promise<boolean>): Promise<() => void> {
  if (!isDesktop()) return () => {};
  const current = await currentWindow();
  return current.onCloseRequested(async event => {
    // Tauri destroys the window itself unless this handler prevents it.
    if (!await allow()) event.preventDefault();
  });
}

export async function requestClose() {
  if (!isDesktop()) return;
  const current = await currentWindow();
  await current.close();
}

/** Stop accepting events immediately, even while registration is still pending. */
export function watchSubscription(register: (active: () => boolean) => Promise<() => void>) {
  let active = true;
  let dispose: (() => void) | undefined;
  // StrictMode may clean up the first mount before the next microtask.
  Promise.resolve().then(async () => {
    if (!active) return;
    const unlisten = await register(() => active);
    if (active) dispose = unlisten;
    else unlisten();
  }).catch(console.error);
  return () => { active = false; dispose?.(); };
}

export function useDesktopEvent<T>(name: string, receive: (payload: T) => void) {
  const deliver = useEffectEvent(receive);
  useEffect(() => {
    if (!isDesktop()) return;
    return watchSubscription(async active => {
      const { listen } = await (events ??= import("@tauri-apps/api/event"));
      if (!active()) return () => {};
      return listen<T>(name, e => { if (active()) deliver(e.payload); });
    });
  }, [name]);
}
