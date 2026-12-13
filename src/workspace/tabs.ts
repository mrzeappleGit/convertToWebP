import type { Tool, ToolId } from "./catalog";

export type Page = "Home" | "All tools" | "Favorites" | "Recent" | Tool["category"];
export type Tabs = { opened: ToolId[]; mru: ToolId[]; active: ToolId | null; page: Page };

export function changeTab(state: Tabs, action: { open: ToolId } | { close: ToolId } | { page: Page }): Tabs {
  if ("page" in action) return { ...state, active: null, page: action.page };
  if ("open" in action) {
    const active = action.open;
    return {
      ...state, active,
      opened: state.opened.includes(active) ? state.opened : [...state.opened, active],
      mru: [active, ...state.mru.filter(id => id !== active)],
    };
  }

  const opened = state.opened.filter(id => id !== action.close);
  const mru = state.mru.filter(id => id !== action.close);
  if (state.active !== action.close) return { ...state, opened, mru };
  return { opened, mru, active: mru[0] ?? null, page: "Home" };
}
