import { App, TFile, TFolder, normalizePath } from "obsidian";
import type { StoryBuddySettings, StorySession } from "./schema";
import { newId } from "./schema";
import { t } from "../i18n/strings";
import { buildPayload } from "../api/deepseek";
import { mergeSessions, parseSession } from "../api/syncClient";

export type ExportFormat = "md" | "json" | "payload";

export async function ensureFolder(app: App, path: string): Promise<void> {
  let current = "";
  for (const part of normalizePath(path).split("/")) {
    current = current ? `${current}/${part}` : part;
    if (app.vault.getAbstractFileByPath(current) instanceof TFolder) continue;
    try {
      await app.vault.createFolder(current);
    } catch (e) {
      if (!(app.vault.getAbstractFileByPath(current) instanceof TFolder)) throw e;
    }
  }
}

export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 60) || "story";
}

/** Creates a new file, adding a number if the name is taken. */
export async function createUnique(app: App, folder: string, base: string, ext: string, data: string): Promise<string> {
  await ensureFolder(app, folder);
  let path = normalizePath(`${folder}/${base}.${ext}`);
  for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${folder}/${base} ${i}.${ext}`);
  await app.vault.create(path, data);
  return path;
}

export function cleanMarkdown(session: StorySession): string {
  const lang = session.languageMode;
  const out = [`# ${session.title}`];
  let chapter = 0;
  for (const m of session.messages) {
    if (m.role === "user") {
      out.push(`> **${t(lang, "you")}:** ${m.content.replace(/\n/g, "\n> ")}`);
    } else {
      out.push(`## ${t(lang, "chapter")} ${++chapter}${m.starred ? " ★" : ""}`, m.content.trim());
    }
  }
  return out.join("\n\n") + "\n";
}

export class SessionStore {
  private sessions = new Map<string, StorySession>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private app: App, private settings: () => StoryBuddySettings) {}

  async load(): Promise<void> {
    this.sessions.clear();
    const folder = this.app.vault.getAbstractFileByPath(normalizePath(this.settings().dataFolder));
    if (!(folder instanceof TFolder)) return;
    for (const file of folder.children) {
      if (!(file instanceof TFile) || file.extension !== "json") continue;
      try {
        // Files on disk are user-editable, so they get the same validation as remote data.
        const raw = JSON.parse(await this.app.vault.read(file)) as unknown;
        const session = parseSession(raw);
        if (session) this.sessions.set(session.id, session);
      } catch (e) {
        console.warn(`StoryBuddy: could not read ${file.path}`, e);
      }
    }
  }

  list(): StorySession[] {
    return Array.from(this.sessions.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): StorySession | undefined {
    return this.sessions.get(id);
  }

  create(partial: Partial<StorySession>): StorySession {
    const s = this.settings();
    const session: StorySession = {
      schemaVersion: 1,
      id: newId(),
      title: t(partial.languageMode ?? s.language, "newStory"),
      languageMode: s.language,
      model: s.model,
      thinking: s.thinking,
      systemPersona: "",
      attachedLorePaths: [],
      messages: [],
      deletedMessageIds: [],
      updatedAt: Date.now(),
      ...partial,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  private path(id: string): string {
    return normalizePath(`${this.settings().dataFolder}/${id}.json`);
  }

  /** Writes are queued so that two saves can never race each other. */
  save(session: StorySession, touch = true): Promise<void> {
    if (touch) session.updatedAt = Date.now();
    this.sessions.set(session.id, session);
    const run = this.queue.then(async () => {
      if (!this.sessions.has(session.id)) return; // deleted while queued
      await ensureFolder(this.app, this.settings().dataFolder);
      const data = JSON.stringify(session, null, 2);
      const file = this.app.vault.getAbstractFileByPath(this.path(session.id));
      if (file instanceof TFile) await this.app.vault.modify(file, data);
      else await this.app.vault.create(this.path(session.id), data);
    });
    this.queue = run.catch((e) => console.error("StoryBuddy: save failed", e));
    return run;
  }

  async delete(id: string): Promise<void> {
    this.sessions.delete(id);
    await this.queue;
    const file = this.app.vault.getAbstractFileByPath(this.path(id));
    if (file instanceof TFile) await this.app.fileManager.trashFile(file);
  }

  async merge(remote: StorySession): Promise<void> {
    await this.save(mergeSessions(this.sessions.get(remote.id), remote), false);
  }

  /** Reads attached notes and folders, up to the configured size. */
  async readLore(session: StorySession): Promise<{ text: string; truncated: boolean }> {
    const files = new Map<string, TFile>();
    const walk = (folder: TFolder) => {
      for (const child of folder.children) {
        if (child instanceof TFolder) walk(child);
        else if (child instanceof TFile && child.extension === "md") files.set(child.path, child);
      }
    };
    for (const path of session.attachedLorePaths) {
      const item = this.app.vault.getAbstractFileByPath(path);
      if (item instanceof TFolder) walk(item);
      else if (item instanceof TFile) files.set(item.path, item);
    }
    let text = "";
    let remaining = this.settings().maxLoreChars;
    let truncated = false;
    for (const file of Array.from(files.values())) {
      const body = await this.app.vault.cachedRead(file);
      if (body.length > remaining) truncated = true;
      if (remaining <= 0) break;
      text += `### ${file.basename}\n${body.slice(0, remaining)}\n\n`;
      remaining -= body.length;
    }
    return { text: text.trim(), truncated };
  }

  async render(session: StorySession, format: ExportFormat): Promise<string> {
    if (format === "md") return cleanMarkdown(session);
    if (format === "json") return JSON.stringify(session, null, 2);
    const lore = await this.readLore(session);
    return JSON.stringify(buildPayload(session, lore.text, false), null, 2);
  }

  async exportToFile(session: StorySession, format: ExportFormat): Promise<string> {
    const date = new Date().toISOString().slice(0, 10);
    const base = `${safeFileName(session.title)} ${date}${format === "payload" ? " payload" : ""}`;
    return createUnique(this.app, this.settings().exportFolder, base, format === "md" ? "md" : "json", await this.render(session, format));
  }
}
