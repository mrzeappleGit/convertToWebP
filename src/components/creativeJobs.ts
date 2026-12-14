import { invoke } from "../invoke";

/** Never settle cancellation before the native worker has released its staging files. */
export async function runCreative<T>(
  operation: string, args: Record<string, unknown>, signal: AbortSignal, onProgress: (fraction: number) => void,
): Promise<T> {
  signal.throwIfAborted();
  const job = crypto.randomUUID();
  const { listen } = await import("@tauri-apps/api/event");
  const cancel = () => { void invoke("cancel_job", { job }).catch(console.error); };
  let active = true;
  const unlisten = await listen<number>("creative-progress-" + job, ({ payload }) => {
    if (!active) return;
    // The initial progress event acknowledges registration if cancel arrived first.
    if (signal.aborted) { if (payload === 0) cancel(); }
    else onProgress(payload);
  });
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    return await invoke<T>(operation, { ...args, job });
  } finally {
    active = false;
    signal.removeEventListener("abort", cancel);
    unlisten();
  }
}
