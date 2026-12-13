import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import App from "../App";

describe("App shell", () => {
  it("renders the brand name in the titlebar", () => {
    render(<App />);
    expect(screen.getByText("CipherLoom")).toBeInTheDocument();
  });

  it("starts on Home with no tool tabs", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "Home" })).toBeVisible();
    expect(screen.getByText("· Home")).toBeVisible();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Minimize" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Maximize" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
  });

  it("shows the active page or tool in the title bar", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    expect(screen.getByText("· Text")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Text Formatter" }));
    expect(screen.getByText("· Text Formatter")).toBeVisible();
    await screen.findByPlaceholderText("Type or paste text here…");
  });

  it("switches the dashboard theme from the menu", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    fireEvent.click(screen.getByText(/Theme/));
    fireEvent.click(screen.getByText("Bone"));
    expect(document.documentElement).toHaveAttribute("data-theme", "bone");
    expect(localStorage.getItem("wwk-theme")).toBe("bone");
  });
  it("opens the hamburger menu when clicked", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    // Menu items have icon prefixes
    expect(screen.getByText(/Theme/)).toBeInTheDocument();
    expect(screen.getByText(/About/)).toBeInTheDocument();
    expect(screen.getByText(/Licenses/)).toBeInTheDocument();
  });

  it("opens the About dialog from menu", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    fireEvent.click(screen.getByText(/ℹ About/));
    expect(screen.getByText(/v\d+\.\d+\.\d+/)).toBeInTheDocument();
    expect(screen.getByText(/workshop of tools/)).toBeInTheDocument();
  });

  it("closes About dialog with Done button", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    fireEvent.click(screen.getByText(/ℹ About/));
    // Find the Done button in the dialog footer
    const doneButtons = screen.getAllByText("Done");
    fireEvent.click(doneButtons[doneButtons.length - 1]);
    expect(screen.queryByText(/workshop of tools/)).not.toBeInTheDocument();
  });

  it("opens Licenses dialog from menu", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    fireEvent.click(screen.getByText(/📋 Licenses/));
    expect(screen.getByText("FFmpeg")).toBeInTheDocument();
    expect(screen.getByText("Tauri")).toBeInTheDocument();
  });

  it("switches license tabs", () => {
    render(<App />);
    fireEvent.click(screen.getByText("☰"));
    fireEvent.click(screen.getByText(/📋 Licenses/));
    fireEvent.click(screen.getByText("Tauri"));
    expect(screen.getByText(/Tauri Programme/)).toBeInTheDocument();
  });
});
