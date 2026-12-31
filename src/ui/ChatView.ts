import { Component, ItemView, MarkdownRenderer, MarkdownView, Notice, Platform, TFolder, WorkspaceLeaf, setIcon } from "obsidian";
import type StoryBuddyPlugin from "../main";
import { Lang, Message, StarterPreset, STARTER_PRESETS, StorySession, MODELS, newId } from "../storage/schema";
import { t, StringKey } from "../i18n/strings";
import { buildPayload, chat, Reply, StoryError } from "../api/deepseek";
import { createUnique, safeFileName } from "../storage/SessionStore";
import { LoreSuggestModal, StorySuggestModal, PersonaModal, ConfirmModal } from "./SuggestModal";
import { ExportModal } from "./ExportModal";
import { parseChoices } from "./choices";

export const VIEW_TYPE = "deepseek-storybuddy-view";

/** Upper bound on waiting for the vault index in onOpen(); after this the view renders anyway. */
const READY_TIMEOUT_MS = 1500;

interface Live {
  controller: AbortController;
  reply: Reply;
  el?: HTMLElement;
  component?: Component;
  lastPaint: number;
}

export class ChatView extends ItemView {
  private activeId = "";
  private live = new Map<string, Live>();
  private drafts = new Map<string, string>();
  private messagesEl!: HTMLElement;
  private inputEl: HTMLTextAreaElement | null = null;
  private renderScope: Component | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: StoryBuddyPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return t(this.lang, "appName");
  }

  getIcon(): string {
    return "book-open";
  }

  private get session(): StorySession | undefined {
    return this.plugin.store.get(this.activeId);
  }

  get lang(): Lang {
    return this.session?.languageMode ?? this.plugin.settings.language;
  }

  /**
   * Puts the view's container into its leaf when Obsidian did not.
   * Obsidian can build a view and never insert it into the live leaf, which shows as a tab that
   * stays blank with no console error. The timing varies: sometimes the leaf is not attached yet
   * when onOpen runs, so this is retried and also checked before every render.
   */
  private ensureMounted(): void {
    if ((this.leaf as unknown as { view?: unknown }).view !== this) return;
    if (this.containerEl.isConnected) return;
    // leaf.containerEl is not in the public typings, so read it through a narrow cast.
    const leafEl = (this.leaf as unknown as { containerEl?: HTMLElement }).containerEl;
    if (!leafEl || !leafEl.isConnected) return;
    leafEl.appendChild(this.containerEl);
    console.warn("StoryBuddy: the view had not been attached to its leaf, so it was re-attached.");
  }

  async onOpen(): Promise<void> {
    this.ensureMounted();
    // The leaf may only become part of the document a moment after onOpen starts.
    for (const delay of [0, 60, 250, 800]) window.setTimeout(() => this.ensureMounted(), delay);

    // Mount a visible placeholder before any await: if a dependency stalls, the tab still shows a view.
    const root = this.contentEl;
    root.empty();
    root.addClass("sbd-root");
    root.createEl("h2", { text: "StoryBuddy Loading..." });
    this.watchKeyboard();

    let timedOut = false;
    await Promise.race([
      this.plugin.ready,
      new Promise<void>((resolve) =>
        window.setTimeout(() => {
          timedOut = true;
          resolve();
        }, READY_TIMEOUT_MS)
      ),
    ]);
    if (timedOut) console.warn(`StoryBuddy: the vault index was not ready after ${READY_TIMEOUT_MS}ms, rendering anyway.`);

    this.activeId = this.plugin.store.get(this.plugin.settings.activeSessionId)?.id ?? "";
    this.render();
  }

  async onClose(): Promise<void> {
    for (const live of Array.from(this.live.values())) live.controller.abort();
  }

  /** Lifts the input dock above the on-screen keyboard when the keyboard overlaps the view. */
  private watchKeyboard(): void {
    const viewport = window.visualViewport;
    if (!viewport || !Platform.isMobile) return;
    const update = () => {
      const overlap = this.contentEl.getBoundingClientRect().bottom - (viewport.offsetTop + viewport.height);
      this.contentEl.style.setProperty("--sbd-keyboard", `${Math.max(0, Math.round(overlap))}px`);
    };
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    this.register(() => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    });
  }

  // ---------- session management ----------

  private remember(): void {
    const s = this.plugin.settings;
    s.activeSessionId = this.activeId;
    if (this.activeId && !s.openSessionIds.includes(this.activeId)) s.openSessionIds.push(this.activeId);
    s.openSessionIds = s.openSessionIds.filter((id) => this.plugin.store.get(id));
    void this.plugin.saveSettings();
  }

  open(id: string): void {
    this.activeId = id;
    this.remember();
    this.render();
  }

  showWelcome(): void {
    this.open("");
  }

  private startStory(preset?: StarterPreset): void {
    const lang = this.plugin.settings.language;
    const session = this.plugin.store.create({
      languageMode: lang,
      ...(preset ? { title: preset.title[lang], systemPersona: preset.persona[lang], presetId: preset.id } : {}),
    });
    this.persist(session);
    this.open(session.id);
    if (preset) void this.submit(preset.opening[lang]);
  }

  private persist(session: StorySession): void {
    this.plugin.store.save(session).catch(() => new Notice(t(session.languageMode, "errStorage")));
  }

  setLanguage(lang: Lang): void {
    const session = this.session;
    if (session) {
      // An unedited starter persona follows the language switch.
      const preset = STARTER_PRESETS.find((p) => p.id === session.presetId);
      if (preset && session.systemPersona === preset.persona[session.languageMode]) session.systemPersona = preset.persona[lang];
      session.languageMode = lang;
      this.persist(session);
    }
    this.plugin.setLanguage(lang);
    this.render();
  }

  // ---------- rendering ----------

  /** Any render failure is caught and shown in the view, so a blank tab can never go unexplained. */
  render(): void {
    try {
      this.ensureMounted();
      this.draw();
    } catch (err) {
      this.renderError(err);
    }
  }

  private renderError(err: unknown): void {
    console.error("StoryBuddy: render failed", err);
    const root = this.contentEl;
    root.empty();
    root.addClass("sbd-root");
    root.createEl("h2", { text: "StoryBuddy: this view failed to render" });
    root.createEl("p", { text: "The error below is also in the developer console. Your stories were not modified.", cls: "sbd-muted" });
    const detail = err instanceof Error ? `${err.name}: ${err.message}\n\n${err.stack ?? ""}` : String(err);
    root.createEl("pre", { text: detail, cls: "sbd-error" });
  }

  private draw(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("sbd-root");
    if (this.renderScope) this.removeChild(this.renderScope);
    this.renderScope = this.addChild(new Component());
    this.inputEl = null;
    this.renderHeader(root);
    this.messagesEl = root.createDiv({ cls: "sbd-messages" });
    const session = this.session;
    if (!session) {
      this.renderWelcome(this.messagesEl);
      return;
    }
    if (session.messages.length === 0) this.renderEmptyState(this.messagesEl, session.languageMode);
    session.messages.forEach((m, i) => this.renderMessage(session, m, i === session.messages.length - 1));
    const live = this.live.get(session.id);
    if (live) {
      live.el = this.messagesEl.createDiv({ cls: "sbd-msg sbd-assistant" });
      this.paint(live, session.languageMode);
    }
    this.renderDock(root, session);
    this.scrollDown();
  }

  private renderEmptyState(parent: HTMLElement, lang: Lang): void {
    const box = parent.createDiv({ cls: "sbd-empty" });
    box.createEl("strong", { text: lang === "en" ? "Nothing yet" : "这里还什么都没有" });
    box.createEl("span", {
      text: lang === "en" ? "Write the first line and the story begins." : "写下第一句，故事就开始了。",
      cls: "sbd-muted",
    });
  }

  private button(parent: HTMLElement, icon: string, label: string, onClick: () => void, cls = ""): HTMLButtonElement {
    const el = parent.createEl("button", { cls: `sbd-icon ${cls}`, attr: { "aria-label": label, title: label, type: "button" } });
    setIcon(el, icon);
    el.onclick = onClick;
    return el;
  }

  private renderHeader(root: HTMLElement): void {
    const lang = this.lang;
    const header = root.createDiv({ cls: "sbd-header" });
    const open = this.plugin.settings.openSessionIds.map((id) => this.plugin.store.get(id)).filter((s): s is StorySession => !!s);

    header.createDiv({ cls: "sbd-brand", text: "StoryBuddy" });
    const tabs = header.createDiv({ cls: "sbd-tabs" });
    for (const s of open) {
      const tab = tabs.createEl("button", { text: s.title, cls: "sbd-tab", attr: { type: "button" } });
      tab.toggleClass("is-active", s.id === this.activeId);
      tab.onclick = () => this.open(s.id);
    }
    const select = header.createEl("select", { cls: "sbd-select dropdown" });
    select.createEl("option", { text: t(lang, "newStory"), value: "" });
    for (const s of open) select.createEl("option", { text: s.title, value: s.id });
    select.value = this.activeId;
    select.onchange = () => this.open(select.value);

    const tools = header.createDiv({ cls: "sbd-tools" });
    this.button(tools, "plus", t(lang, "newStory"), () => this.showWelcome());
    this.button(tools, "library", t(lang, "stories"), () => this.pickStory());
    if (this.session) {
      this.button(tools, "x", t(lang, "closeTab"), () => this.closeTab());
      this.button(tools, "trash-2", t(lang, "deleteStory"), () => this.confirmDelete());
    }
    this.button(tools, "share", t(lang, "exportSync"), () => this.openExport());
    const toggle = tools.createEl("button", { cls: "sbd-lang", attr: { type: "button" } });
    toggle.createSpan({ text: "中", cls: lang === "zh" ? "is-active" : "" });
    toggle.createSpan({ text: "/" });
    toggle.createSpan({ text: "EN", cls: lang === "en" ? "is-active" : "" });
    toggle.onclick = () => this.setLanguage(lang === "en" ? "zh" : "en");
  }

  openExport(): void {
    new ExportModal(this.plugin, this.session, () => this.render()).open();
  }

  private pickStory(): void {
    new StorySuggestModal(this.app, this.lang, this.plugin.store.list(), (s) => this.open(s.id)).open();
  }

  private closeTab(): void {
    const s = this.plugin.settings;
    s.openSessionIds = s.openSessionIds.filter((id) => id !== this.activeId);
    this.open(s.openSessionIds[s.openSessionIds.length - 1] ?? "");
  }

  private confirmDelete(): void {
    const id = this.activeId;
    new ConfirmModal(this.app, this.lang, t(this.lang, "confirmDelete"), () => {
      void this.deleteStory(id);
    }).open();
  }

  private async deleteStory(id: string): Promise<void> {
    this.live.get(id)?.controller.abort();
    await this.plugin.store.delete(id);
    this.showWelcome();
  }

  private renderWelcome(parent: HTMLElement): void {
    const lang = this.lang;
    const box = parent.createDiv({ cls: "sbd-welcome" });
    box.createEl("h2", { text: t(lang, "welcomeTitle") });
    box.createEl("p", { text: t(lang, "welcomeSub"), cls: "sbd-muted" });
    const modes = box.createDiv({ cls: "sbd-grid" });
    // The two mode cards name each language in its own script, as requested.
    const cards: [Lang, string, StringKey][] = [["en", "English Mode", "modeEnDesc"], ["zh", "中文模式 (Chinese Mode)", "modeZhDesc"]];
    for (const [value, title, desc] of cards) {
      const card = modes.createEl("button", { cls: "sbd-card", attr: { type: "button" } });
      card.toggleClass("is-active", lang === value);
      card.createEl("strong", { text: title });
      card.createSpan({ text: t(lang, desc), cls: "sbd-muted" });
      card.onclick = () => this.setLanguage(value);
    }
    const presets = box.createDiv({ cls: "sbd-grid" });
    for (const preset of STARTER_PRESETS) {
      const card = presets.createEl("button", { cls: "sbd-card", attr: { type: "button" } });
      card.createEl("strong", { text: `${preset.icon} ${preset.title[lang]}` });
      card.onclick = () => this.startStory(preset);
    }
    box.createEl("button", { text: t(lang, "blank"), cls: "mod-cta" }).onclick = () => this.startStory();
    if (this.plugin.store.list().length) box.createEl("button", { text: t(lang, "openSaved") }).onclick = () => this.pickStory();
  }

  private markdown(parent: HTMLElement, text: string, scope: Component): void {
    void MarkdownRenderer.render(this.app, text, parent.createDiv({ cls: "sbd-md" }), "", scope);
  }

  private reasoningBlock(parent: HTMLElement, lang: Lang, text: string, scope: Component): void {
    if (!text) return;
    const details = parent.createEl("details", { cls: "sbd-reasoning" });
    details.createEl("summary", { text: t(lang, "reasoning") });
    this.markdown(details, text, scope);
  }

  private renderMessage(session: StorySession, message: Message, isLast: boolean): void {
    const lang = session.languageMode;
    const el = this.messagesEl.createDiv({ cls: `sbd-msg sbd-${message.role}` });
    const scope = this.renderScope!;
    if (message.role === "user") {
      el.createDiv({ text: message.content, cls: "sbd-plain" });
      if (isLast && !this.live.has(session.id)) {
        this.button(el, "refresh-cw", t(lang, "regenerate"), () => void this.generate(session));
      }
      return;
    }
    this.reasoningBlock(el, lang, message.reasoning ?? "", scope);
    const parsed = isLast ? parseChoices(message.content) : { body: message.content, choices: [] };
    this.markdown(el, parsed.body, scope);

    if (parsed.choices.length) {
      const list = el.createDiv({ cls: "sbd-choices" });
      parsed.choices.forEach((choice, i) => {
        const card = list.createEl("button", { text: `${i + 1}. ${choice}`, cls: "sbd-choice", attr: { type: "button" } });
        card.onclick = () => {
          if (this.plugin.settings.oneTapSend) void this.submit(choice);
          else this.fill(choice);
        };
      });
    }

    const actions = el.createDiv({ cls: "sbd-actions" });
    this.button(actions, "copy", t(lang, "copy"), () => void this.plugin.copy(message.content, lang));
    this.button(actions, "text-cursor-input", t(lang, "insert"), () => this.insert(message.content, lang));
    this.button(actions, "file-plus", t(lang, "saveChapter"), () => void this.saveChapter(session, message));
    this.button(actions, "star", t(lang, message.starred ? "unstar" : "star"), () => {
      message.starred = !message.starred;
      this.persist(session);
      this.render();
    }, message.starred ? "is-starred" : "");
    if (isLast && !this.live.has(session.id)) {
      this.button(actions, "refresh-cw", t(lang, "regenerate"), () => {
        session.messages.pop();
        session.deletedMessageIds.push(message.id);
        void this.generate(session, message);
      });
    }
  }

  private insert(text: string, lang: Lang): void {
    const view = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit)?.view;
    if (view instanceof MarkdownView) {
      view.editor.replaceSelection(text);
      new Notice(t(lang, "inserted"));
    } else {
      new Notice(t(lang, "noEditor"));
    }
  }

  private async saveChapter(session: StorySession, message: Message): Promise<void> {
    const lang = session.languageMode;
    const number = session.messages.filter((m) => m.role === "assistant").indexOf(message) + 1;
    try {
      const path = await createUnique(this.app, this.plugin.settings.exportFolder, `${safeFileName(session.title)} - ${t(lang, "chapter")} ${number}`, "md", message.content + "\n");
      new Notice(t(lang, "saved", { path }));
    } catch {
      new Notice(t(lang, "errStorage"));
    }
  }

  private renderDock(root: HTMLElement, session: StorySession): void {
    const lang = session.languageMode;
    const dock = root.createDiv({ cls: "sbd-dock" });

    const quick = dock.createDiv({ cls: "sbd-quick" });
    const prompts = lang === "en" ? this.plugin.settings.quickPromptsEn : this.plugin.settings.quickPromptsZh;
    for (const q of prompts) {
      quick.createEl("button", { text: q.label, cls: "sbd-chip", attr: { type: "button" } }).onclick = () => void this.submit(q.prompt);
    }

    if (session.attachedLorePaths.length) {
      const pills = dock.createDiv({ cls: "sbd-pills" });
      for (const path of session.attachedLorePaths) {
        const folder = this.app.vault.getAbstractFileByPath(path) instanceof TFolder;
        const pill = pills.createEl("button", { text: `${folder ? "📁" : "📄"} ${path.split("/").pop()} ✕`, cls: "sbd-chip", attr: { type: "button", "aria-label": `${t(lang, "remove")} ${path}` } });
        pill.onclick = () => {
          session.attachedLorePaths = session.attachedLorePaths.filter((p) => p !== path);
          this.persist(session);
          this.render();
        };
      }
    }

    const options = dock.createDiv({ cls: "sbd-options" });
    this.button(options, "at-sign", t(lang, "attach"), () => this.attach(session));
    this.button(options, "hash", t(lang, "persona"), () => this.editPersona(session), session.systemPersona ? "is-on" : "");
    const model = options.createEl("select", { cls: "dropdown sbd-model" });
    for (const id of MODELS.includes(session.model) ? MODELS : [...MODELS, session.model]) model.createEl("option", { text: id, value: id });
    model.value = session.model;
    model.onchange = () => {
      session.model = model.value;
      this.persist(session);
    };
    const think = options.createEl("label", { cls: "sbd-think" });
    const box = think.createEl("input", { type: "checkbox" });
    box.checked = session.thinking;
    box.onchange = () => {
      session.thinking = box.checked;
      this.persist(session);
    };
    think.createSpan({ text: t(lang, "thinking") });

    const row = dock.createDiv({ cls: "sbd-inputrow" });
    const input = row.createEl("textarea", { cls: "sbd-input", attr: { placeholder: t(lang, "placeholder"), rows: "2" } });
    input.value = this.drafts.get(session.id) ?? "";
    this.inputEl = input;
    input.oninput = (event) => {
      this.drafts.set(session.id, input.value);
      // An IME that is still composing must not trigger the @ and # shortcuts.
      if (!(event instanceof InputEvent) || event.isComposing) return;
      const at = input.selectionStart - 1;
      if (at < 0) return;
      const typed = input.value[at];
      const atWordStart = at === 0 || /\s/.test(input.value[at - 1]);
      const strip = () => {
        input.value = input.value.slice(0, at) + input.value.slice(at + 1);
        this.drafts.set(session.id, input.value);
      };
      if ((typed === "@" || typed === "＠") && atWordStart) this.attach(session, strip);
      else if ((typed === "#" || typed === "＃") && input.value.length === 1) {
        strip();
        this.editPersona(session);
      }
    };
    input.onkeydown = (e) => {
      // isComposing keeps Enter from sending while a Chinese IME is choosing characters.
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !Platform.isMobile) {
        e.preventDefault();
        void this.submit(input.value);
      }
    };
    const live = this.live.get(session.id);
    if (live) this.button(row, "square", t(lang, "stop"), () => live.controller.abort(), "sbd-send");
    else this.button(row, "send", t(lang, "send"), () => void this.submit(input.value), "sbd-send mod-cta");
  }

  private attach(session: StorySession, onPicked?: () => void): void {
    const s = this.plugin.settings;
    new LoreSuggestModal(this.app, session.languageMode, [s.dataFolder, s.exportFolder], (item) => {
      onPicked?.();
      if (!session.attachedLorePaths.includes(item.path)) session.attachedLorePaths.push(item.path);
      this.persist(session);
      this.render();
    }).open();
  }

  private editPersona(session: StorySession): void {
    new PersonaModal(this.app, session.languageMode, session.systemPersona, (value) => {
      session.systemPersona = value;
      this.persist(session);
      this.render();
    }).open();
  }

  private scrollDown(): void {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  /** Puts text in the input box, creating a story first if none is open. */
  fill(text: string): void {
    if (!this.session) this.startStory();
    this.drafts.set(this.activeId, text);
    if (this.inputEl) {
      this.inputEl.value = text;
      this.inputEl.focus();
    }
  }

  // ---------- generation ----------

  private async submit(raw: string): Promise<void> {
    const session = this.session;
    const text = raw.trim();
    if (!session || !text || this.live.has(session.id)) return;
    if (!this.plugin.settings.apiKey) {
      new Notice(t(session.languageMode, "noKey"));
      this.fill(text);
      return;
    }
    if (!session.messages.length && !session.presetId) session.title = text.replace(/\s+/g, " ").slice(0, 28);
    session.messages.push({ id: newId(), role: "user", content: text, timestamp: Date.now(), starred: false });
    // Keep an unsent draft when a chip or card sends something else.
    if (this.drafts.get(session.id)?.trim() === text) this.drafts.delete(session.id);
    await this.generate(session);
  }

  private paint(live: Live, lang: Lang): void {
    if (!live.el) return;
    if (live.component) this.removeChild(live.component);
    live.component = this.addChild(new Component());
    live.el.empty();
    this.reasoningBlock(live.el, lang, live.reply.reasoning, live.component);
    if (live.reply.content) this.markdown(live.el, live.reply.content, live.component);
    else live.el.createDiv({ text: t(lang, "writing"), cls: "sbd-muted" });
  }

  private async generate(session: StorySession, replaced?: Message): Promise<void> {
    if (this.live.has(session.id)) return;
    const settings = this.plugin.settings;
    const live: Live = { controller: new AbortController(), reply: { content: "", reasoning: "" }, lastPaint: 0 };
    this.live.set(session.id, live);
    this.persist(session);
    this.render();
    let completed = false;
    let keep: Reply | null = null;
    try {
      const lore = await this.plugin.store.readLore(session);
      if (lore.truncated) new Notice(t(session.languageMode, "loreTruncated"));
      keep = await chat(buildPayload(session, lore.text), {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        streaming: settings.streaming,
        signal: live.controller.signal,
        onUpdate: (reply) => {
          live.reply = { ...reply };
          if (Date.now() - live.lastPaint < 120 || this.activeId !== session.id) return;
          live.lastPaint = Date.now();
          const nearBottom = this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 80;
          this.paint(live, session.languageMode);
          if (nearBottom) this.scrollDown();
        },
      });
      completed = true;
    } catch (e) {
      if (live.reply.content) keep = live.reply;
      if ((e as Error).name !== "AbortError") {
        const error = e instanceof StoryError ? e : new StoryError("errNetwork");
        console.error("StoryBuddy:", e);
        new Notice(t(session.languageMode, error.key, { status: error.status }), 8000);
      }
    }
    if (live.component) this.removeChild(live.component);
    this.live.delete(session.id);
    if (!this.plugin.store.get(session.id)) return; // deleted while generating
    if (keep) {
      session.messages.push({ id: newId(), role: "assistant", content: keep.content, reasoning: keep.reasoning || undefined, timestamp: Date.now(), starred: false });
      this.persist(session);
    } else if (replaced) {
      // Regeneration produced nothing, so put the previous reply back.
      session.messages.push(replaced);
      session.deletedMessageIds = session.deletedMessageIds.filter((id) => id !== replaced.id);
      this.persist(session);
    }
    if (this.activeId === session.id) this.render();
    if (completed && settings.webhookEnabled) void this.plugin.push(session, false);
  }

  isBusy(id: string): boolean {
    return this.live.has(id);
  }
}
