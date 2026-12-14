/**
 * Type-safe wrapper around Tauri's invoke.
 * Falls back to a no-op in browser dev mode (no Tauri runtime).
 */
export function invoke<T = void>(cmd: string, args: Uint8Array, options: { headers: Record<string, string> }): Promise<T>;
export function invoke<T = void>(cmd: string, args?: Record<string, unknown>): Promise<T>;
export async function invoke<T = void>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array,
  options?: { headers: Record<string, string> },
): Promise<T> {
  if (window.__TAURI_INTERNALS__) {
    const { invoke: tauriInvoke } = await import("@tauri-apps/api/core");
    return tauriInvoke<T>(cmd, args, options);
  }
  console.warn(`[dev] invoke("${cmd}") — no Tauri runtime, returning null`);
  return null as T;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}
