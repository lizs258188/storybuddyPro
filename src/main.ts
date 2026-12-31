import { Editor, Menu, Notice, Plugin, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, Lang, StoryBuddySettings, StorySession } from "./storage/schema";
import { ExportFormat, SessionStore } from "./storage/SessionStore";
import { StoryBuddySettingTab } from "./settings";
import { ChatView, VIEW_TYPE } from "./ui/ChatView";
import { t, StringKey } from "./i18n/strings";
import { pullSessions, pushSession } from "./api/syncClient";
import { StoryError } from "./api/deepseek";

export default class StoryBuddyPlugin extends Plugin {
  settings!: StoryBuddySettings;
  store!: SessionStore;
  ready!: Promise<void>;
  private ribbon!: HTMLElement;

  async onload(): Promise<void> {
    // loadData() is untyped, so treat the stored blob as a partial settings object.
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<StoryBuddySettings> | null);
    this.store = new SessionStore(this.app, () => this.settings);
    // The vault file index is only complete once the layout is ready.
    this.ready = new Promise((resolve) => this.app.workspace.onLayoutReady(() => void this.store.load().finally(resolve)));

    this.registerView(VIEW_TYPE, (leaf) => new ChatView(leaf, this));
    this.ribbon = this.addRibbonIcon("book-open", t(this.settings.language, "cmdOpen"), () => void this.activateView());
    this.registerCommands();
    this.addSettingTab(new StoryBuddySettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
        const lang = this.settings.language;
        const add = (title: StringKey, prompt: StringKey, icon: string) =>
          menu.addItem((item) =>
            item.setTitle(t(lang, title)).setIcon(icon).onClick(async () => {
              const text = editor.getSelection() || editor.getLine(editor.getCursor().line);
              if (!text.trim()) return;
              const view = await this.activateView();
              view?.fill(t(view.lang, prompt, { text }));
            })
          );
        add("menuExpand", "promptExpand", "sparkles");
        add("menuContinue", "promptContinue", "languages");
      })
    );

    // obsidian://storybuddy-export?format=md|json|payload&target=clipboard|file&id=<session id>
    this.registerObsidianProtocolHandler("storybuddy-export", async (params) => {
      await this.ready;
      const format: ExportFormat = params.format === "json" || params.format === "payload" ? params.format : "md";
      const session = this.store.get(params.id || this.settings.activeSessionId) ?? this.store.list()[0];
      if (!session) {
        new Notice(t(this.settings.language, "noStory"));
        return;
      }
      await this.exportSession(session, format, params.target === "clipboard" ? "clipboard" : "file");
    });
  }

  private registerCommands(): void {
    const lang = this.settings.language;
    this.addCommand({ id: "open", name: t(lang, "cmdOpen"), callback: () => void this.activateView() });
    this.addCommand({
      id: "new-story",
      name: t(lang, "cmdNew"),
      callback: async () => (await this.activateView())?.showWelcome(),
    });
    this.addCommand({
      id: "export",
      name: t(lang, "cmdExport"),
      callback: async () => (await this.activateView())?.openExport(),
    });
  }

  private views(): ChatView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is ChatView => view instanceof ChatView);
  }

  refreshViews(): void {
    for (const view of this.views()) view.render();
  }

  setLanguage(lang: Lang): void {
    this.settings.language = lang;
    this.ribbon.setAttribute("aria-label", t(lang, "cmdOpen"));
    this.registerCommands();
    void this.saveSettings();
  }

  async activateView(): Promise<ChatView | undefined> {
    const { workspace } = this.app;
    // Only reuse a live leaf in the main area: a leaf whose container was torn down, or one
    // restored into a collapsed drawer, measures 0x0 and would open an invisible view.
    let leaf = workspace.getLeavesOfType(VIEW_TYPE).find((l) => l.view.containerEl.isConnected && l.getRoot() === workspace.rootSplit);
    if (!leaf) {
      leaf = this.createMainLeaf();
      if (!leaf) {
        new Notice("StoryBuddy: could not open a view in the main area. Reopen the vault and try again.");
        return undefined;
      }
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    // Reveal before anything else: waiting on the vault index here left the tab blank when it was slow.
    // ChatView.onOpen() waits for the index itself, with a timeout.
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof ChatView) return leaf.view;
    // A freshly revealed deferred tab can still be initialising, so give it one frame.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    return leaf.view instanceof ChatView ? leaf.view : undefined;
  }

  /**
   * getLeaf("tab") throws "No tab group found" when the main area has no tab group yet, which
   * happens after every tab is closed. Fall back to a split until one of them works.
   */
  private createMainLeaf(): WorkspaceLeaf | undefined {
    const { workspace } = this.app;
    const modes: Array<"tab" | boolean> = ["tab", true, false];
    for (const mode of modes) {
      try {
        return workspace.getLeaf(mode);
      } catch (e) {
        console.warn(`StoryBuddy: could not get a leaf with "${String(mode)}", trying another way.`, e);
      }
    }
    return undefined;
  }

  async copy(text: string, lang: Lang): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      new Notice(t(lang, "copied"));
      return true;
    } catch {
      new Notice(t(lang, "copyFailed"));
      return false;
    }
  }

  async exportSession(session: StorySession, format: ExportFormat, target: "clipboard" | "file"): Promise<void> {
    const lang = session.languageMode;
    try {
      // iOS can refuse clipboard access without a tap (for example from a URI), so fall back to a file.
      if (target === "clipboard" && (await this.copy(await this.store.render(session, format), lang))) return;
      new Notice(t(lang, "saved", { path: await this.store.exportToFile(session, format) }));
    } catch (e) {
      console.error("StoryBuddy: export failed", e);
      new Notice(t(lang, "errStorage"));
    }
  }

  private syncError(lang: Lang, e: unknown): void {
    console.error("StoryBuddy: sync failed", e);
    const error = e instanceof StoryError ? e : new StoryError("errNetwork");
    new Notice(t(lang, "errSync", { reason: t(lang, error.key, { status: error.status }) }), 8000);
  }

  async push(session: StorySession, manual: boolean): Promise<void> {
    const lang = session.languageMode;
    if (!this.settings.webhookEnabled || !this.settings.webhookUrl) {
      if (manual) new Notice(t(lang, "pushOff"));
      return;
    }
    try {
      await pushSession(this.settings, session);
      if (manual) new Notice(t(lang, "pushed"));
    } catch (e) {
      this.syncError(lang, e);
    }
  }

  async pull(lang: Lang): Promise<boolean> {
    if (!this.settings.pullEnabled || !this.settings.pullUrl) {
      new Notice(t(lang, "pullOff"));
      return false;
    }
    try {
      let count = 0;
      for (const remote of await pullSessions(this.settings)) {
        // Never merge into a story while a reply is being written into it.
        if (this.views().some((v) => v.isBusy(remote.id))) continue;
        await this.store.merge(remote);
        count++;
      }
      new Notice(t(lang, "pulled", { count }));
      return true;
    } catch (e) {
      this.syncError(lang, e);
      return false;
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
