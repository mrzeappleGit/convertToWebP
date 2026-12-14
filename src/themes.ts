const dark = [
  { id: "atelier", name: "Synthetic Atelier", swatch: ["#111317", "#6cdba4", "#55d8e1"] },
  { id: "graphite", name: "Graphite", swatch: ["#0c0c0d", "#c5cad1", "#a1a8b3"] },
  { id: "solar", name: "Solar Flare", swatch: ["#14100c", "#f5b454", "#f47953"] },
  { id: "ultraviolet", name: "Ultraviolet", swatch: ["#0c0a14", "#b794f6", "#7dd3fc"] },
  { id: "forest", name: "Forest Floor", swatch: ["#0b110e", "#84cc8a", "#d4b87a"] },
  { id: "cobalt", name: "Cobalt", swatch: ["#0a0e16", "#5b9dff", "#67e8f9"] },
  { id: "textbook", name: "Textbook", swatch: ["#0c1828", "#e21a23", "#0077c8"] },
  { id: "neon", name: "Neon City", swatch: ["#0c0b16", "#e8f030", "#ff2a6d"] },
  { id: "cipher", name: "Cipher", swatch: ["#0e141b", "#00ffcc", "#11b89c"] },
  { id: "rosewood", name: "Rosewood", swatch: ["#21151d", "#ff95b7", "#ffc095"] },
  { id: "lagoon", name: "Lagoon", swatch: ["#09242c", "#54e2d3", "#f7da83"] },
  { id: "eclipse", name: "Eclipse", swatch: ["#000000", "#ffffff", "#ffdf26"] },
];

const light = [
  { id: "bone", name: "Bone", swatch: ["#f6f3ec", "#3f7d4b", "#1f6b80"] },
  { id: "arctic", name: "Arctic", swatch: ["#f3f9ff", "#174aa8", "#006178"] },
  { id: "blossom", name: "Blossom", swatch: ["#fff4f6", "#9b144a", "#70367b"] },
  { id: "lavender", name: "Lavender", swatch: ["#f8f5ff", "#6031a2", "#304aa6"] },
  { id: "terracotta", name: "Terracotta", swatch: ["#fff6ec", "#963711", "#125e5b"] },
  { id: "spearmint", name: "Spearmint", swatch: ["#f0fcf6", "#005c41", "#005a78"] },
  { id: "buttercup", name: "Buttercup", swatch: ["#fffbea", "#854900", "#475c10"] },
  { id: "porcelain", name: "Porcelain", swatch: ["#ffffff", "#20242c", "#42597a"] },
];

export const THEMES = [
  ...dark.map(theme => ({ ...theme, mode: "dark" as const })),
  ...light.map(theme => ({ ...theme, mode: "light" as const })),
];

export function applyTheme(themeId: string) {
  const theme = THEMES.find(t => t.id === themeId) ?? THEMES[0];
  document.documentElement.classList.toggle("wwk-light", theme.mode === "light");
  if (theme.id === "atelier") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme.id);
  }
  try { localStorage.setItem("wwk-theme", theme.id); } catch { /* Native settings still persist the theme. */ }
}

export function getStoredTheme(): string {
  try {
    const cached = localStorage.getItem("wwk-theme");
    return THEMES.find(theme => theme.id === cached)?.id ?? "atelier";
  } catch {
    return "atelier";
  }
}
