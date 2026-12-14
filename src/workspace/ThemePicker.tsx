import { THEMES } from "../themes";
import { Icon } from "./Dashboard";
import { Modal } from "./SessionProvider";

function ThemePreview({ theme }: { theme: typeof THEMES[number] }) {
  const [base, primary, secondary] = theme.swatch;
  return (
    <svg aria-hidden="true" viewBox="0 0 170 48" preserveAspectRatio="none"
      style={{ background: base, color: theme.mode === "light" ? "#18202b" : "#fff" }}>
      <rect width="43" height="48" fill="currentColor" opacity=".065" />
      <rect x="8" y="10" width="27" height="5" rx="2.5" fill={primary} />
      <path d="M10 24h17m-17 9h21" stroke="currentColor" opacity=".3" strokeWidth="3" strokeLinecap="round" />
      <rect x="55" y="10" width="44" height="5" rx="2.5" fill="currentColor" opacity=".7" />
      <rect x="55" y="22" width="62" height="4" rx="2" fill={primary} />
      <rect x="55" y="31" width="39" height="4" rx="2" fill={secondary} />
      <circle cx="139" cy="24" r="11" fill={secondary} />
      <circle cx="149" cy="24" r="11" fill={primary} />
    </svg>
  );
}

export function ThemePicker({ current, onSelect, onClose }: {
  current: string;
  onSelect(id: string): void;
  onClose(): void;
}) {
  return (
    <Modal className="wwk-theme-picker" aria-labelledby="theme-title" onDismiss={onClose}>
      <header>
        <h2 id="theme-title">Choose a theme</h2>
        <button className="wwk-iconbtn" aria-label="Close theme picker" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="wwk-theme-groups">
        {(["dark", "light"] as const).map(mode => (
          <section key={mode} aria-labelledby={`themes-${mode}`}>
            <h3 id={`themes-${mode}`}>{mode === "dark" ? "Dark" : "Light"}</h3>
            <div className="wwk-theme-grid">
              {THEMES.filter(theme => theme.mode === mode).map(theme => (
                <button className="wwk-theme-card" key={theme.id} aria-pressed={current === theme.id}
                  onClick={() => onSelect(theme.id)}>
                  <ThemePreview theme={theme} />
                  <span>{theme.name}</span>
                  {current === theme.id && <b aria-hidden="true">✓</b>}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
