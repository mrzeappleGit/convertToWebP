import type { Tool, ToolId } from "./catalog";

export const automationPages = ["Workflow Builder", "Brand Kits", "Watch Folders", "Queue"] as const;
export type AutomationPage = typeof automationPages[number];
export type WorkId = ToolId | AutomationPage;
export type Page = "Home" | "All tools" | "Favorites" | "Recent" | Tool["category"] | AutomationPage;
export type Tabs = { opened: ToolId[]; mru: ToolId[]; active: ToolId | null; page: Page; visited?: AutomationPage[] };

export function isAutomation(id: string): id is AutomationPage {
  return automationPages.some(page => page === id);
}

export function changeTab(state: Tabs, action: { open: ToolId } | { close: ToolId } | { page: Page }): Tabs {
  if ("page" in action) {
    const { page } = action;
    const next = { ...state, active: null, page };
    if (isAutomation(page) && !state.visited?.includes(page)) next.visited = [...state.visited ?? [], page];
    return next;
  }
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
  return { ...state, opened, mru, active: mru[0] ?? null, page: "Home" };
}
