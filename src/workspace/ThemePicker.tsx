import { useState } from "react";
import { parseHex, ratio } from "../components/colors";
import { THEMES, colorFields, colorKeys, normalizeColors, themeMode, type Colors, type CustomTheme } from "../themes";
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

function currentColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const colors: Colors = { bg: "#0e1014", text: "#e6e7ea", primary: "#6cdba4", secondary: "#55d8e1", tertiary: "#ffb68d" };
  for (const key of colorKeys) colors[key] = parseHex(style.getPropertyValue("--" + key)) ?? colors[key];
  return colors;
}

function ThemeEditor({ initial, custom, onSave, onCancel, onDelete }: {
  initial: CustomTheme;
  custom: CustomTheme[];
  onSave(theme: CustomTheme): void;
  onCancel(): void;
  onDelete(): void;
}) {
  const [name, setName] = useState(initial.name);
  const [draft, setDraft] = useState(initial.colors);
  const [deleting, setDeleting] = useState(false);
  const editing = !!initial.id;
  const colors = normalizeColors(draft);
  const sample = colors ?? initial.colors;
  const contrast = ratio(sample.bg, sample.text);
  const duplicate = [...THEMES, ...custom].some(t => t.id !== initial.id && t.name.toLowerCase() === name.trim().toLowerCase());
  const error = !colors ? "Enter a 3 or 6 digit hex color." : contrast < 4.5 ? "Text needs at least 4.5∶1 contrast."
    : duplicate ? "Choose a different name." : "";
  const lowAccent = [sample.primary, sample.secondary, sample.tertiary].some(c => ratio(c, sample.bg) < 3);
  return (
    <form className="theme-editor" onSubmit={e => {
      e.preventDefault();
      if (!colors || !name.trim() || error || deleting) return;
      onSave({ id: initial.id || "custom-" + crypto.randomUUID(), name: name.trim(), colors });
    }}>
      <header>
        <h2 id="theme-title">{editing ? "Edit theme" : "Create a theme"}</h2>
        <button type="button" className="wwk-iconbtn" aria-label="Cancel theme editing" onClick={onCancel}><Icon name="close" /></button>
      </header>
      <div className="theme-editor-body">
        <div className="theme-fields">
          <label className="theme-name">Theme name
            <input className="wwk-input" maxLength={40} placeholder="Name your theme" value={name} onChange={e => setName(e.target.value)} />
          </label>
          {colorKeys.map(key => (
            <div key={key} className="theme-field">
              <label htmlFor={"theme-" + key}>{colorFields[key]}</label>
              <input type="color" aria-label={"Pick " + colorFields[key]} value={parseHex(draft[key]) ?? initial.colors[key]}
                onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
              <input id={"theme-" + key} className="wwk-input" spellCheck={false} maxLength={7} value={draft[key]}
                aria-invalid={!parseHex(draft[key])} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
            </div>
          ))}
        </div>
        <div className="theme-preview">
          <h3>Live preview <span>{themeMode(sample)}</span></h3>
          <div className="theme-sample" style={{ background: sample.bg, color: sample.text }}>
            <strong>{name.trim() || "My theme"}</strong>
            <span style={{ color: sample.primary }}><Icon name="Images" /> Image Converter</span>
            <span style={{ color: sample.secondary }}><Icon name="Design" /> Design tools</span>
            <span style={{ color: sample.tertiary }}><Icon name="Favorites" /> Favorites</span>
            <b style={{ background: sample.primary, color: sample.bg }}>Browse files</b>
          </div>
          <div role="status">{colors && <>Text contrast <strong>{contrast.toFixed(2)}∶1</strong></>}
            {error ? <p className="theme-error">{error}</p> : lowAccent && <p>Some accents may be hard to read.</p>}
          </div>
        </div>
      </div>
      <div className="wwk-dialog-foot">
        {deleting ? <>
          <span>Delete this theme?</span>
          <button type="button" className="wwk-btn" onClick={() => setDeleting(false)}>Keep theme</button>
          <button type="button" className="wwk-btn theme-error" onClick={onDelete}>Confirm delete</button>
        </> : <>
          {editing && <button type="button" className="wwk-btn theme-error" onClick={() => setDeleting(true)}>Delete theme</button>}
          <button type="button" className="wwk-btn" onClick={onCancel}>Cancel</button>
          <button className="wwk-btn primary" type="submit" disabled={!name.trim() || !!error}>Save and apply</button>
        </>}
      </div>
    </form>
  );
}

export function ThemePicker({ current, custom, onSelect, onClose }: {
  current: string;
  custom: CustomTheme[];
  onSelect(id: string, themes?: CustomTheme[]): void;
  onClose(): void;
}) {
  const [editor, setEditor] = useState<CustomTheme>();
  const back = () => setEditor(undefined);
  if (editor) return (
    <Modal key="editor" className="wwk-theme-picker editing" aria-labelledby="theme-title" onDismiss={back}>
      <ThemeEditor initial={editor} custom={custom} onCancel={back}
        onSave={theme => onSelect(theme.id, editor.id ? custom.map(t => t.id === theme.id ? theme : t) : [...custom, theme])}
        onDelete={() => onSelect(current === editor.id ? "atelier" : current, custom.filter(t => t.id !== editor.id))} />
    </Modal>
  );

  return (
    <Modal key="picker" className="wwk-theme-picker" aria-labelledby="theme-title" onDismiss={onClose}>
      <header>
        <h2 id="theme-title">Choose a theme</h2>
        <button className="wwk-btn sm primary" onClick={() => setEditor({ id: "", name: "", colors: currentColors() })}>
          <Icon name="palette" size={15} /> Create theme
        </button>
        <button className="wwk-iconbtn" aria-label="Close theme picker" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="wwk-theme-groups">
        {custom.length > 0 && <section aria-labelledby="themes-personal">
          <h3 id="themes-personal">My themes</h3>
          <div className="wwk-theme-grid">
            {custom.map(({ id, name, colors }) => (
              <div key={id} className="theme-personal">
                <button className="wwk-theme-card" aria-pressed={current === id} title={name} onClick={() => onSelect(id)}>
                  <ThemePreview theme={{ id, name, mode: themeMode(colors), swatch: [colors.bg, colors.primary, colors.secondary] }} />
                  <span>{name}</span>
                  {current === id && <b aria-hidden="true">✓</b>}
                </button>
                <button className="wwk-btn sm" aria-label={"Edit " + name} onClick={() => setEditor({ id, name, colors })}>Edit</button>
              </div>
            ))}
          </div>
        </section>}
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
