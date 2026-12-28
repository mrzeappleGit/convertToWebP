import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "./invoke";
import { getCustomThemes, getStoredTheme, validateThemes, type CustomTheme } from "./themes";

export interface AppSettings {
  theme: string;
  customThemes: CustomTheme[];
  converter: {
    format: string;
    quality: number;
    compress: boolean;
    rename: boolean;
    resize: boolean;
    resizePercent: number;
    lastSource: string;
    lastDest: string;
  };
  renamer: {
    slug: boolean;
    caseMode: string;
    prefix: string;
    suffix: string;
  };
  pdf: {
    format: string;
    quality: number;
    includeMargins: boolean;
  };
  video: {
    format: string;
    videoCodec: string;
    audioCodec: string;
    crf: number;
    resolution: string;
  };
  text: {
    mode: string;
  };
  crop: {
    aspect: string;
    format: string;
    quality: number;
  };
}

const DEFAULTS: AppSettings = {
  theme: "atelier",
  customThemes: [],
  converter: {
    format: "WebP", quality: 82, compress: true, rename: false,
    resize: false, resizePercent: 75, lastSource: "", lastDest: "",
  },
  renamer: { slug: true, caseMode: "original", prefix: "", suffix: "" },
  pdf: { format: "WebP", quality: 85, includeMargins: true },
  video: { format: "mp4", videoCodec: "H.264", audioCodec: "AAC", crf: 23, resolution: "original" },
  text: { mode: "slug" },
  crop: { aspect: "free", format: "png", quality: 90 },
};

export function deepMerge<T extends object>(target: T, source: object): T {
  const out = { ...target } as Record<string, unknown>;
  for (const [key, value] of Object.entries(source)) {
    const current = out[key];
    out[key] = value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object"
      ? deepMerge(current, value) : value;
  }
  return out as T;
}

/** useState backed by localStorage — for per-tool conveniences like last paths and options. */
export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return initial;
      const parsed = JSON.parse(raw);
      return typeof parsed === typeof initial ? parsed : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  }, [key, value]);
  return [value, setValue] as const;
}

export function useSettings() {
  const [settings, setSettingsState] = useState<AppSettings>(() => {
    const customThemes = getCustomThemes();
    return { ...DEFAULTS, customThemes, theme: getStoredTheme(customThemes) };
  });
  const [loaded, setLoaded] = useState(false);
  const pending = useRef<Partial<AppSettings>>({});
  const saves = useRef(Promise.resolve());

  useEffect(() => {
    let active = true;
    void Promise.resolve(invoke<Partial<AppSettings>>("load_settings")).then(stored => {
      if (!active || !stored || typeof stored !== "object") return;
      const customThemes = validateThemes(stored.customThemes);
      const native = deepMerge(DEFAULTS, { ...stored, customThemes });
      // Keep edits made while the native settings were still loading.
      setSettingsState(deepMerge(native, pending.current));
    }).catch(() => { /* Keep cached settings. */ }).finally(() => {
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, []);

  // A saved palette can be followed immediately by a restart. Write without
  // debouncing, and keep rapid changes in order.
  useEffect(() => {
    if (!loaded || !Object.keys(pending.current).length) return;
    pending.current = {};
    saves.current = saves.current.then(() => invoke("save_settings", { settings }))
      .catch(error => console.error("Could not save settings", error));
  }, [loaded, settings]);

  const updateSettings = useCallback((partial: Partial<AppSettings>) => {
    pending.current = deepMerge(pending.current, partial);
    setSettingsState(prev => deepMerge(prev, partial));
  }, []);

  const updateSection = useCallback(<K extends keyof AppSettings>(
    section: K,
    partial: Partial<AppSettings[K]>,
  ) => updateSettings({ [section]: partial }), [updateSettings]);

  return { settings, loaded, updateSettings, updateSection };
}
