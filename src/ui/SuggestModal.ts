import { App, FuzzySuggestModal, Modal, TAbstractFile, TFile, TFolder } from "obsidian";
import type { Lang, StorySession } from "../storage/schema";
import { t } from "../i18n/strings";

export class LoreSuggestModal extends FuzzySuggestModal<TAbstractFile> {
  constructor(app: App, private lang: Lang, private excluded: string[], private onPick: (item: TAbstractFile) => void) {
    super(app);
    this.setPlaceholder(t(lang, "searchNotes"));
  }

  getItems(): TAbstractFile[] {
    return this.app.vault.getAllLoadedFiles().filter((f) => {
      if (this.excluded.some((x) => f.path === x || f.path.startsWith(x + "/"))) return false;
      return (f instanceof TFile && f.extension === "md") || (f instanceof TFolder && f.path !== "/" && f.path !== "");
    });
  }

  getItemText(item: TAbstractFile): string {
    return item instanceof TFolder ? `${t(this.lang, "folder")}: ${item.path}` : item.path;
  }

  onChooseItem(item: TAbstractFile): void {
    this.onPick(item);
  }
}

export class StorySuggestModal extends FuzzySuggestModal<StorySession> {
  constructor(app: App, lang: Lang, private sessions: StorySession[], private onPick: (s: StorySession) => void) {
    super(app);
    this.setPlaceholder(t(lang, "searchStories"));
  }

  getItems(): StorySession[] {
    return this.sessions;
  }

  getItemText(s: StorySession): string {
    return `${s.title} · ${new Date(s.updatedAt).toISOString().slice(0, 10)}`;
  }

  onChooseItem(s: StorySession): void {
    this.onPick(s);
  }
}

export class PersonaModal extends Modal {
  constructor(app: App, private lang: Lang, private value: string, private onSave: (value: string) => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t(this.lang, "persona"));
    this.contentEl.createEl("p", { text: t(this.lang, "personaHint"), cls: "sbd-muted" });
    const area = this.contentEl.createEl("textarea", { cls: "sbd-persona" });
    area.value = this.value;
    const row = this.contentEl.createDiv({ cls: "sbd-row" });
    row.createEl("button", { text: t(this.lang, "cancel") }).onclick = () => this.close();
    const save = row.createEl("button", { text: t(this.lang, "save"), cls: "mod-cta" });
    save.onclick = () => {
      this.onSave(area.value);
      this.close();
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ConfirmModal extends Modal {
  constructor(app: App, private lang: Lang, private question: string, private onConfirm: () => void) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.createEl("p", { text: this.question });
    const row = this.contentEl.createDiv({ cls: "sbd-row" });
    row.createEl("button", { text: t(this.lang, "cancel") }).onclick = () => this.close();
    const ok = row.createEl("button", { text: t(this.lang, "deleteStory"), cls: "mod-warning" });
    ok.onclick = () => {
      this.onConfirm();
      this.close();
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
