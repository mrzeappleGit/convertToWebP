/** Tauri source metadata for panel tests. Native stamp validation has real filesystem fixtures. */
export function queueSources(args?: Record<string, unknown>) {
  return (args?.paths as string[]).map(path => ({
    Ok: { path, identity: path, size: "100", modified: "10" },
  }));
}
