import { Modal } from "./SessionProvider";
import { Icon } from "./Dashboard";
import { tools, type ToolId } from "./catalog";
import { useWorkspace } from "./session";
import pkg from "../../package.json";

const previousTools = new Set<ToolId>(["converter", "crop", "svg", "video", "vcompress", "renamer", "pdf", "text"]);
const additions = tools.filter(t => !previousTools.has(t.id));

export function WhatsNew({ close, themes, updates }: {
  close(): void;
  themes(): void;
  updates(): void;
}) {
  const { dispatch } = useWorkspace();
  return (
    <Modal className="release-dialog whats-new" aria-labelledby="news-title" onDismiss={close}>
      <div className="wwk-dialog-head">
        <div>
          <div className="release-kicker">CipherLoom · v{pkg.version}</div>
          <h2 id="news-title">What’s new</h2>
        </div>
        <button className="wwk-iconbtn" aria-label="Close what’s new" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="release-body">
        <section>
          <Icon name="zip" size={20} />
          <div><h3>New in 3.2: Zip Editor</h3>
            <p>Replace, add or remove files inside a zip, however deep the folders go. Updating a zip keeps the version from before beside it.</p>
            <button className="release-link" onClick={() => { close(); dispatch({ open: "zip" }); }}>Open Zip Editor</button>
          </div>
        </section>
        <div className="news-feature">
          <Icon name="palette" size={24} />
          <div><h3>Make CipherLoom your own</h3>
            <p>Pick from 20 built-in themes or create a palette with your own colors. Preview changes and check contrast before you save.</p>
            <button className="wwk-btn sm" onClick={() => { close(); themes(); }}>Explore themes <Icon name="next" size={13} /></button>
          </div>
        </div>
        <section>
          <Icon name="All tools" size={20} />
          <div><h3>{additions.length} new tools since 2.5, {tools.length} in all</h3>
            <p>Remove backgrounds, caption videos, compare files, format code and prepare assets for the web. Optional AI models run locally.</p>
            <details>
              <summary>Browse the new tools</summary>
              <div className="news-tools">
                {additions.map(tool => <button key={tool.id} onClick={() => { close(); dispatch({ open: tool.id }); }}>
                  <Icon name={tool.id} size={16} />{tool.name}
                </button>)}
              </div>
            </details>
          </div>
        </section>
        <section>
          <Icon name="Workflow Builder" size={20} />
          <div><h3>Automate repeat jobs</h3>
            <p>Reuse presets and Brand Kits, chain steps with Workflow Builder, and let Watch Folders send new files to the queue.</p>
            <button className="release-link" onClick={() => { close(); dispatch({ page: "Workflow Builder" }); }}>Open Workflow Builder</button>
          </div>
        </section>
        <section>
          <Icon name="search" size={20} />
          <div><h3>Get back to work faster</h3>
            <p>Keep tools open in tabs, pin favorites and reopen recent files. Press <kbd>{/Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd> for search and Quick Actions.</p>
          </div>
        </section>
        <section>
          <Icon name="Queue" size={20} />
          <div><h3>One-step updates</h3>
            <p>Read the release notes, then install and restart in one step. New in 3.2 for Apple Silicon Macs and the Linux AppImage.</p>
            <button className="release-link" onClick={() => { close(); updates(); }}>Check for updates</button>
          </div>
        </section>
      </div>
      <div className="wwk-dialog-foot">
        <button className="wwk-btn" onClick={close}>Done</button>
        <button className="wwk-btn primary" onClick={() => { close(); dispatch({ page: "All tools" }); }}>Explore all tools</button>
      </div>
    </Modal>
  );
}
