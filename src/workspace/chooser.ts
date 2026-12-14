import { createContext, useContext } from "react";
import type { ToolId } from "./catalog";

export type Actions = {
  choose(paths: string[], exclude?: ToolId): Promise<void>;
  browse(): void;
  reopen(path: string, id: ToolId): void;
};

export const Chooser = createContext<Actions | null>(null);
export function useInputActions() { return useContext(Chooser); }
export function useChooseInput(): Actions["choose"] {
  const actions = useInputActions();
  return actions?.choose ?? (async () => { throw Error("Opening files requires InputChooserProvider"); });
}
