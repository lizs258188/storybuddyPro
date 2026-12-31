import { Modal, Notice } from "obsidian";
import type StoryBuddyPlugin from "../main";
import type { StorySession } from "../storage/schema";
import type { ExportFormat } from "../storage/SessionStore";
import { t, StringKey } from "../i18n/strings";

export class ExportModal extends Modal {
  constructor(private plugin: StoryBuddyPlugin, private session: StorySession | undefined, private onPulled: () => void) {
    super(plugin.app);
  }

  onOpen(): void {
    const lang = this.session?.languageMode ?? this.plugin.settings.language;
    this.titleEl.setText(t(lang, "exportTitle"));
    const formats: [ExportFormat, StringKey][] = [["md", "fmtMd"], ["json", "fmtJson"], ["payload", "fmtPayload"]];
    const session = this.session;
    if (session) {
      for (const [format, label] of formats) {
        const box = this.contentEl.createDiv({ cls: "sbd-export" });
        box.createDiv({ text: t(lang, label) });
        const row = box.createDiv({ cls: "sbd-row" });
        row.createEl("button", { text: t(lang, "toClipboard") }).onclick = () => void this.plugin.exportSession(session, format, "clipboard");
        row.createEl("button", { text: t(lang, "toFile") }).onclick = () => void this.plugin.exportSession(session, format, "file");
      }
    } else {
      this.contentEl.createEl("p", { text: t(lang, "noStory") });
    }
    const sync = this.contentEl.createDiv({ cls: "sbd-row" });
    if (session) sync.createEl("button", { text: t(lang, "pushNow") }).onclick = () => void this.plugin.push(session, true);
    sync.createEl("button", { text: t(lang, "pull") }).onclick = async () => {
      if (await this.plugin.pull(lang)) {
        this.onPulled();
        new Notice(t(lang, "saved", { path: this.plugin.settings.dataFolder }));
        this.close();
      }
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
