import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "../App";
import html from "../../index.html?raw";
import config from "../../src-tauri/tauri.conf.json";
import css from "../styles/theme.css?raw";

vi.mock("../invoke", () => ({
  invoke: vi.fn(async (command: string) => command === "load_settings" ? { theme: "forest" } : null),
}));

it("can paint the first screen without waiting for an external stylesheet or font", () => {
  expect(css).not.toMatch(/(?:@import\s+|url\(\s*)["']?(?:https?:)?\/\//i);
  expect(html).not.toMatch(/<link[^>]*href=["'](?:https?:)?\/\//i);
  expect(config.app.windows[0]).toHaveProperty("backgroundColor", "#0e1014");
  expect(html).toContain("#0e1014");
});

it("paints the cached theme first, then honors native preferences", async () => {
  localStorage.setItem("wwk-theme", "bone");
  render(<App />);
  expect(document.documentElement.dataset.theme).toBe("bone");
  expect(localStorage.getItem("wwk-theme")).toBe("bone");
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe("forest"));
  expect(localStorage.getItem("wwk-theme")).toBe("forest");
});
