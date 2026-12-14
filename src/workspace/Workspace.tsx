import { Component as ReactComponent, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type JSX, type PropsWithChildren } from "react";
import { LoadFailure } from "./InputProvider";
import { tools, type ToolId } from "./catalog";
import { Dashboard, Icon } from "./Dashboard";
import { useInputActions } from "./chooser";
import { ToolProvider } from "./SessionProvider";
import { useDismissOnGoTo, useWorkspace } from "./session";
import { automationPages, isAutomation, type Page, type WorkId } from "./tabs";
import "../styles/workspace.css";

const panes = new Map(tools.map(tool => [tool.id, { ...tool, Component: lazy(tool.load) }]));
const categories = [...new Set(tools.map(tool => tool.category))];
const automation = {
  "Watch Folders": lazy(() => import("../automation/WatchFolders").then(module => ({ default: module.WatchFolders }))),
  "Workflow Builder": lazy(() => import("../automation/WorkflowBuilder").then(module => ({ default: module.WorkflowBuilder }))),
  Queue: lazy(() => import("../automation/Queue.tsx").then(module => ({ default: module.Queue }))),
  "Brand Kits": lazy(() => import("../automation/BrandKits").then(module => ({ default: module.BrandKits }))),
};

class PaneBoundary extends ReactComponent<PropsWithChildren<{ id: WorkId }>> {
  state = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return isAutomation(this.props.id) ? <p role="alert">Could not load {this.props.id}. {String(this.state.error)}</p>
      : <LoadFailure id={this.props.id} error={this.state.error} />;
  }
}

export function Workspace({ onTitle }: { onTitle(label: string): void }): JSX.Element {
  const { tabs, dispatch, prefs, setPrefs, busy, transferring, closeTab, installing } = useWorkspace();
  const actions = useInputActions();
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1000);
  const [drawer, setDrawer] = useState(false);
  useDismissOnGoTo(() => setDrawer(false));
  const trigger = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const focusHeading = useRef(false);
  const collapsed = !narrow && prefs.collapsed;

  useEffect(() => {
    function resize() {
      setNarrow(window.innerWidth < 1000);
      if (window.innerWidth >= 1000) setDrawer(false);
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    onTitle(tabs.active ? panes.get(tabs.active)!.name : tabs.page);
  }, [tabs, onTitle]);

  useLayoutEffect(() => {
    if (focusHeading.current) {
      main.current?.querySelector<HTMLElement>(".ws-dashboard h1")?.focus({ preventScroll: true });
      focusHeading.current = false;
    }
    const selected = tabList.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.focus({ preventScroll: true });
    selected?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tabs]);

  function dismiss() {
    setDrawer(false);
    trigger.current?.focus();
  }

  function visit(page: Page) {
    if (drawer) dismiss();
    dispatch({ page });
  }

  function open(id: ToolId) {
    dispatch({ open: id });
  }

  function navItem(page: Page, count?: number) {
    return (
      <button key={page} aria-label={page} title={collapsed ? page : undefined}
        ref={page === "Home" && !narrow ? home : undefined}
        aria-current={!tabs.active && tabs.page === page ? "page" : undefined} onClick={() => visit(page)}>
        <Icon name={page} />
        {!collapsed && <>{page}{count !== undefined && <small>{count}</small>}</>}
      </button>
    );
  }

  const toggle = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const navigation = (
    <nav className={collapsed ? "ws-nav collapsed" : "ws-nav"} aria-label="Tools">
      {navItem("Home")}
      {navItem("All tools", tools.length)}
      {navItem("Favorites", prefs.favorites.length)}
      {navItem("Recent")}
      {collapsed ? <hr /> : <div className="ws-caption">Categories</div>}
      {categories.map(category => navItem(category))}
      {collapsed ? <hr /> : <div className="ws-caption">Automation</div>}
      {automationPages.map(page => navItem(page))}
      {!narrow && (
        <button className="ws-collapse" aria-label={toggle} title={toggle}
          onClick={() => setPrefs(prev => ({ ...prev, collapsed: !prev.collapsed }))}>
          <Icon name="panel" />{!collapsed && toggle}
        </button>
      )}
    </nav>
  );

  return (
    <div className="ws-shell" inert={installing}>
      <div className="ws-strip">
        {narrow && <button ref={trigger} aria-label="Open navigation" aria-expanded={drawer}
          onClick={() => setDrawer(true)}><Icon name="panel" /></button>}
        <button ref={narrow ? home : undefined} aria-label="Go Home" onClick={() => visit("Home")}
          aria-current={!tabs.active && tabs.page === "Home" ? "page" : undefined}>
          <Icon name="Home" />Home
        </button>
        <div role="tablist" aria-label="Open tools" ref={tabList} className="ws-tabs">
          {tabs.opened.map((id, index) => {
            const tool = panes.get(id)!;
            return (
              <div className="ws-tab" key={id} role="presentation">
                <button role="tab" aria-selected={id === tabs.active} id={`tab-${id}`} aria-busy={busy(id)}
                  aria-controls={`pane-${id}`} onClick={() => open(id)}
                  onKeyDown={event => {
                    const count = tabs.opened.length;
                    const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count,
                      Home: 0, End: count - 1 }[event.key];
                    if (next === undefined) return;
                    event.preventDefault();
                    open(tabs.opened[next]);
                  }}>
                  <Icon name={id} size={15} />{tool.name}
                  {busy(id) && <span className="wwk-dot active" aria-hidden="true" />}
                </button>
                <button className="ws-close" aria-label={`Close ${tool.name}`} onClick={() => closeTab(id, () => {
                  const next = tabs.active === id ? tabs.mru[1] : tabs.active;
                  (document.getElementById(`tab-${next}`) ?? home.current)?.focus();
                })}><Icon name="close" size={14} /></button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="ws-body">
        {!narrow && navigation}
        {drawer && (
          <div className="ws-scrim" onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
            <div role="dialog" aria-modal="true" aria-label="Navigation" className="ws-drawer"
              onKeyDown={event => {
                if (event.key === "Escape") dismiss();
                if (event.key !== "Tab") return;
                const buttons = event.currentTarget.querySelectorAll("button");
                const first = buttons[0], last = buttons[buttons.length - 1];
                if (event.target === (event.shiftKey ? first : last)) {
                  event.preventDefault();
                  (event.shiftKey ? last : first).focus();
                }
              }}>
              <button autoFocus className="ws-close" aria-label="Close navigation" onClick={dismiss}>
                <Icon name="close" />
              </button>
              {navigation}
            </div>
          </div>
        )}
        <main ref={main} className="ws-main">
          {!tabs.active && !isAutomation(tabs.page) && (
            <Dashboard key={tabs.page} page={tabs.page} prefs={prefs} setPrefs={setPrefs}
              visit={page => { focusHeading.current = true; visit(page); }} open={open}
              browse={actions?.browse} reopen={actions?.reopen} />
          )}
          {tabs.visited?.map(page => {
            const Component = automation[page];
            return <div className="ws-pane" key={page} hidden={!!tabs.active || tabs.page !== page}>
              <PaneBoundary id={page}>
                <Suspense fallback={<p role="status">Loading {page}…</p>}><Component /></Suspense>
              </PaneBoundary>
            </div>;
          })}
          {tabs.opened.map(id => {
            const { Component, name } = panes.get(id)!;
            return (
              <div key={id} role="tabpanel" className="ws-pane" id={`pane-${id}`}
                aria-labelledby={`tab-${id}`} hidden={id !== tabs.active} inert={transferring(id)}>
                <PaneBoundary id={id}>
                  <Suspense fallback={<p role="status">Loading {name}…</p>}>
                    <ToolProvider id={id} active={id === tabs.active}><Component /></ToolProvider>
                  </Suspense>
                </PaneBoundary>
              </div>
            );
          })}
        </main>
      </div>
    </div>
  );
}
