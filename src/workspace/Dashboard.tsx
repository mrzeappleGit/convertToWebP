import { tools, type ToolId } from "./catalog";
import { useSyncExternalStore } from "react";
import { getWatches, subscribeWatches } from "../automation/watch";
import type { useWorkspacePrefs } from "./preferences";
import type { Page } from "./tabs";

const icons = {
  "Watch Folders": "M3 17V5h6l2 3h10v4M3 17h5m2 0q6-9 12 0-6 9-12 0Zm6 0h.1",
  "Workflow Builder": "M3 3h6v6H3zM15 15h6v6h-6zM9 6h6a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6",
  Queue: "M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5",
  "Brand Kits": "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5v5",
  Home: "M3 10 12 3l9 7v10H15v-7H9v7H3Z",
  "All tools": "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  Favorites: "M12 2 15 8.6 22 9.2 16.7 14l1.6 7-6.3-3.7L5.7 21l1.6-7L2 9.2l7-.6Z",
  Recent: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2",
  Images: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-6 5 6M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  Video: "M3 5h13v14H3zM16 10l5-3v10l-5-3Z",
  Audio: "M3 11v2M7 7v10M12 3v18M17 6v12M21 10v4",
  Design: "m12 4 8 8-4 8L3 21 4 8ZM3 21l7-7M10 4l3-3 10 10-3 3M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  "Files & PDFs": "M2 6a2 2 0 0 1 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 10h20",
  Text: "M3 6V4h18v2M12 4v16M8 20h8",
  Developer: "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18",
  code: "m7 4-4 4 4 4m10-8 4 4-4 4m-4-10-2 12M4 18h16M4 22h10",
  diff: "M12 3v18M2 12h7m6 0h7m-3.5-3.5v7",
  compare: "M12 2v20M9 5H3v14h6M15 5h6v14h-6M3 16l4-5 2 2m6 0 2-3 4 6",
  background: "M3 7V3h4m10 0h4v4M3 17v4h4m10 0h4v-4M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM6 18a6 5 0 0 1 12 0Z",
  social: "M3 3h12v12H3zM8 18v3h13V8h-3M6 12l3-4 3 4",
  watermark: "M4 21h16M3 17v-2a3 3 0 0 1 3-3h4V9a4 4 0 1 1 4 0v3h4a3 3 0 0 1 3 3v2Z",
  screenshot: "M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M7 17l1-4 7-7 3 3-7 7-4 1Zm6-9 3 3",
  svgopt: "M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6M7 12l5-5 5 5-5 5Z",
  metadata: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6M10 10v3m0-6v.1",
  comments: "M4 4h16q1 0 1 1v11q0 1-1 1h-9l-5 4v-4H4q-1 0-1-1V5q0-1 1-1ZM9 8l6 5m0-5-6 5",
  zip: "M3 6h7l2 2h9v12H3zM12 11v2m0 2v2m-2-4h2m0 2h2",
  picker: "M14 6l3-3a3 3 0 0 1 4 4l-3 3M12 5l7 7M13 8l-9 9-1 4 4-1 9-9",
  json: "M9 3H7a2 2 0 0 0-2 2v4a3 3 0 0 1-3 3 3 3 0 0 1 3 3v4a2 2 0 0 0 2 2h2m6-18h2a2 2 0 0 1 2 2v4a3 3 0 0 0 3 3 3 3 0 0 0-3 3v4a2 2 0 0 1-2 2h-2",
  base64: "M8 6l-5 6 5 6m8-12 5 6-5 6m-3-13-2 14",
  thumbnail: "M3 6h5l2-3h4l2 3h5v14H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  gif: "M4 10V8a4 4 0 0 1 4-4h12m-3-3 3 3-3 3M20 14v2a4 4 0 0 1-4 4H4m3 3-3-3 3-3M10 8l6 4-6 4z",
  trim: "M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8 8l12 12M8 16 20 4",
  captions: "M2 5h20v14H2zM10 10H6v4h4m8-4h-4v4h4",
  audio: "M9 18V6l11-3v12M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  audioconvert: "M3 7h17l-4-4M21 17H4l4 4M8 10v3M12 9v6M16 11v3",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4m-7 4h3m4-7v1m0 5v1",
  favicon: "M3 4h18v16H3zM3 9h18M6 6.5h1M9 6.5h1M9 13h6v4H9z",
  palette: "M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 1.5-3.3 1.6 1.6 0 0 1 1.2-2.7H18a3 3 0 0 0 3-3 9 9 0 0 0-9-9ZM7 10h.01M11 7h.01M16 8h.01M7 15h.01",
  gradient: "M3 5h18v14H3zM7 5v14M11 5v14M16 5v14",
  contrast: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 3v18M12 6l5 1M12 10l8 1M12 14l7 1M12 18l4 1",
  crop: "M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14",
  pdf: "M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4",
  pdfkit: "M8 3h9l4 4v10H8ZM17 3v5h4M3 7v14h13M11 11h7M11 14h4",
  vcompress: "M3 3l6 6M3 9h6V3M21 21l-6-6M15 21v-6h6M15 9l6-6M15 3v6h6M9 15l-6 6M3 15h6v6",
  upload: "M12 16V3M7 8l5-5 5 5M3 14v5q0 2 2 2h14q2 0 2-2v-5",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5",
  file: "M5 3h9l5 5v13H5ZM14 3v6h5",
  panel: "M3 4h18v16H3zM9 4v16",
  next: "M9 6l6 6-6 6",
  close: "M6 6l12 12M18 6 6 18",
};

const byId = new Map(tools.map(tool => [tool.id, tool]));

export function Icon({ name, size = 17, filled = false }: {
  name: keyof typeof icons | ToolId; size?: number; filled?: boolean;
}) {
  const key = name in icons ? name as keyof typeof icons : byId.get(name as ToolId)!.category;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={filled ? "currentColor" : "none"}
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={icons[key]} />
    </svg>
  );
}

const waves = (
  <svg className="ws-waves" preserveAspectRatio="none" viewBox="0 0 460 120" aria-hidden="true">
    <defs>
      <linearGradient id="wave">
        <stop stopColor="var(--primary)" stopOpacity="0" />
        <stop offset=".43" stopColor="var(--primary)" />
        <stop offset=".78" stopColor="var(--secondary)" />
        <stop offset="1" stopColor="var(--ws-violet)" />
      </linearGradient>
    </defs>
    {Array.from({ length: 42 }, (_, i) => (
      <path key={i} fill="none" stroke="url(#wave)" strokeWidth=".85" opacity=".65"
        d={`M-5 ${57+i*2} C125 ${145-i*2.9} 151 ${18+i*3.4} 232 ${49+i*1.5} S359 ${-58+i*4.1} 470 ${27+i*2.35}`} />
    ))}
  </svg>
);

type DashboardProps = {
  page: Page;
  prefs: ReturnType<typeof useWorkspacePrefs>[0];
  setPrefs: ReturnType<typeof useWorkspacePrefs>[1];
  visit(page: Page): void;
  open(id: ToolId): void;
  browse?: () => void;
  reopen?: (path: string, id: ToolId) => void;
};

export function Dashboard({ page, prefs, setPrefs, visit, open, browse, reopen }: DashboardProps) {
  const isHome = page === "Home";
  const watches = useSyncExternalStore(subscribeWatches, getWatches);
  const active = watches.filter(w => !w.paused).length;
  const favorites = prefs.favorites.map(id => byId.get(id)!);
  const entries = isHome ? favorites.slice(0, 4) : page === "Favorites" ? favorites
    : tools.filter(tool => page === "All tools" || tool.category === page);
  const recent = isHome ? prefs.recent.slice(0, 3) : prefs.recent;

  function toggleFavorite(id: ToolId) {
    setPrefs(prev => ({
      ...prev,
      favorites: prev.favorites.includes(id)
        ? prev.favorites.filter(item => item !== id)
        : [...prev.favorites, id],
    }));
  }

  return (
    <div className="ws-dashboard">
      <h1 tabIndex={-1}>{page === "Recent" ? "Recent files" : page}</h1>
      {isHome && <>
        {watches.length > 0 && <div className="ws-heading">
          <h2>Watch Folders · {active} active · {watches.length - active} paused</h2>
          <button onClick={() => visit("Watch Folders")}>Manage watches <Icon name="next" size={14} /></button>
        </div>}
        <div className="ws-drop">
          {waves}
          <span className="ws-icon"><Icon name="upload" size={23} /></span>
          <div>
            <h2>Drop a file or folder here</h2>
            <p>See which tools can work with it.</p>
          </div>
          <button className="ws-browse" aria-haspopup="dialog" disabled={!browse} onClick={browse}>Browse</button>
        </div>
        <div className="ws-heading">
          <h2>Favorites</h2>
          <button aria-label="Explore all tools" onClick={() => visit("All tools")}>All tools <Icon name="next" size={14} /></button>
        </div>
      </>}
      {page !== "Recent" && (
        <div className="ws-grid">
          {entries.map(tool => {
            const starred = prefs.favorites.includes(tool.id);
            const action = `${starred ? "Unfavorite" : "Favorite"} ${tool.name}`;
            return (
              <div key={tool.id} className="ws-tile">
                <button className="ws-card" aria-label={tool.name} aria-describedby={`purpose-${tool.id}`} onClick={() => open(tool.id)}>
                  <span className="ws-icon" data-category={tool.category}><Icon name={tool.id} size={22} /></span>
                  <strong>{tool.name}</strong>
                  <small id={`purpose-${tool.id}`}>{tool.purpose}</small>
                </button>
                <button className="ws-star" aria-label={action} title={action} aria-pressed={starred}
                  onClick={() => toggleFavorite(tool.id)}><Icon name="Favorites" size={16} filled={starred} /></button>
              </div>
            );
          })}
          {!entries.length && (
            <div className="ws-empty">
              <p>Select the star on a tool to add it here.</p>
              {!isHome && <button onClick={() => visit("All tools")}>Explore all tools <Icon name="next" size={14} /></button>}
            </div>
          )}
        </div>
      )}
      {isHome && (
        <div className="ws-heading">
          <h2>Recent files</h2>
          <button onClick={() => visit("Recent")}>View all <Icon name="next" size={14} /></button>
        </div>
      )}
      {page === "Recent" && (
        <div className="ws-heading">
          <label>
            <input type="checkbox" checked={prefs.history}
              onChange={() => setPrefs(prev => ({ ...prev, history: !prev.history, recent: [] }))} />
            Remember recent files
          </label>
          <button disabled={!prefs.recent.length} onClick={() => setPrefs(prev => ({ ...prev, recent: [] }))}>
            Clear recent files
          </button>
        </div>
      )}
      {(isHome || page === "Recent") && (
        <div className="ws-files">
          {recent.map(({ path, at, tool }) => {
            const name = path.split(/[\\/]/).pop() || path;
            const entry = byId.get(tool)!;
            const date = new Date(at);
            return (
              <div key={path} className="ws-file">
                <button className="ws-reopen" title={path} aria-label={`Open ${name} in ${entry.name}`}
                  disabled={!reopen} onClick={() => reopen?.(path, tool)}>
                  <span className="ws-icon" data-category={entry.category}><Icon name={tool} /></span>
                  <span>{name}</span>
                  <span>{entry.name}</span>
                  <time dateTime={date.toISOString()}>{date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</time>
                </button>
                <button className="ws-close" aria-label={`Remove ${name} from recent files`}
                  onClick={() => setPrefs(prev => ({ ...prev, recent: prev.recent.filter(item => item.path !== path) }))}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            );
          })}
          {!recent.length && (
            <p className="ws-empty">{prefs.history ? "No recent files. Files and folders you open will appear here." : "Recent file history is off."}</p>
          )}
        </div>
      )}
    </div>
  );
}
