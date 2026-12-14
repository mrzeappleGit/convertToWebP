import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { readPrefs, remember, useWorkspacePrefs, type Recent } from "../workspace/preferences";

const items: Recent[] = Array.from({ length: 21 }, (_, at) => ({
  path: `C:/images/${at}.png`, tool: "crop", at,
}));

describe("readPrefs", () => {
  it("defaults missing or mistyped fields independently", () => {
    const defaults = {
      favorites: ["converter", "vcompress", "crop", "renamer"],
      collapsed: false, history: true, recent: [],
    };
    expect(readPrefs(null)).toEqual(defaults);
    expect(readPrefs({ favorites: "pdf", collapsed: 1, history: 0, recent: {} })).toEqual(defaults);
  });

  it("respects unstar all", () => {
    expect(readPrefs({ favorites: [] }).favorites).toEqual([]);
  });

  it("ignores unknown and repeated IDs while keeping saved order", () => {
    expect(readPrefs({ favorites: ["gone", "pdf", null, "pdf", "crop"] }).favorites).toEqual(["pdf", "crop"]);
  });

  it("drops malformed recent entries and keeps only path, tool and timestamp", () => {
    const item = items[0];
    const recent = [
      null, 42, {}, { ...item, path: 1 }, { ...item, path: " " }, { ...item, path: "bad\0path" },
      { ...item, tool: "gone" }, { ...item, at: "0" }, { ...item, at: NaN },
      { ...item, at: Infinity }, { ...item, at: -1 }, { ...item, at: Number.MAX_SAFE_INTEGER },
      { ...item, thumbnail: "ignored" },
    ];
    expect(readPrefs({ recent }).recent).toEqual([item]);
  });

  it("restores the newest 20 distinct paths with their latest tool", () => {
    const latest = { ...items[1], tool: "converter", at: 22 };
    expect(readPrefs({ recent: [...items, latest] }).recent).toEqual([latest, ...items.slice(2).reverse()]);
  });
});

describe("remember", () => {
  it("bounds history", () => {
    expect(items.reduce(remember, readPrefs(null)).recent).toEqual(items.slice(1).reverse());
  });

  it("moves a reopened path to the front with the new tool and timestamp", () => {
    const prefs = readPrefs({ recent: items.slice(0, 2) });
    const reopened: Recent = { ...items[0], tool: "converter", at: 2 };
    expect(remember(prefs, reopened).recent).toEqual([reopened, items[1]]);
  });

  it("does not log when disabled", () => {
    expect(remember(readPrefs({ history: false, recent: items }), items[0]).recent).toEqual([]);
  });
});

describe("useWorkspacePrefs", () => {
  const key = "cipherloom.workspace.v1";
  beforeEach(() => localStorage.clear());

  it("repairs stored records and persists a functional update across mounts", () => {
    localStorage.setItem(key, JSON.stringify({ favorites: [], recent: [null, items[0]] }));
    const first = renderHook(useWorkspacePrefs);
    const expected = { favorites: [], recent: [items[0]], collapsed: false, history: true };
    expect(first.result.current[0]).toEqual(expected);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(expected);
    act(() => first.result.current[1](p => ({ ...p, collapsed: true })));
    first.unmount();
    expect(renderHook(useWorkspacePrefs).result.current[0]).toEqual({ ...expected, collapsed: true });
  });

  it("erases stored paths on disable and leaves them empty when re-enabled", () => {
    const { result } = renderHook(useWorkspacePrefs);
    act(() => result.current[1](p => remember(p, items[0])));
    act(() => result.current[1]({ ...result.current[0], history: false }));
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ history: false, recent: [] });
    act(() => result.current[1](p => ({ ...p, history: true })));
    expect(result.current[0].recent).toEqual([]);
  });
});
