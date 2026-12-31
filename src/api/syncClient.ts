import { requestUrl } from "obsidian";
import type { Message, StoryBuddySettings, StorySession } from "../storage/schema";
import { StoryError } from "./deepseek";

export async function pushSession(settings: StoryBuddySettings, session: StorySession): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.webhookToken) headers.Authorization = `Bearer ${settings.webhookToken}`;
  const response = await requestUrl({ url: settings.webhookUrl, method: "POST", headers, body: JSON.stringify(session), throw: false });
  if (response.status >= 300) throw new StoryError("errHttp", response.status);
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

type Dict = Record<string, unknown>;

function isRecord(value: unknown): value is Dict {
  return typeof value === "object" && value !== null;
}

function isMessage(value: unknown): value is Message {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.content === "string" &&
    typeof value.timestamp === "number"
  );
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? (value as unknown[]).filter((item): item is string => typeof item === "string") : [];
}

/** Validates untrusted remote or on-disk data. Returns null when it is not a session. */
export function parseSession(raw: unknown): StorySession | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.id)) return null;
  if (typeof raw.updatedAt !== "number" || !Array.isArray(raw.messages)) return null;
  const messages: Message[] = [];
  for (const item of raw.messages as unknown[]) {
    if (!isMessage(item)) return null;
    messages.push({ ...item, starred: item.starred === true });
  }
  return {
    schemaVersion: 1,
    id: raw.id,
    title: typeof raw.title === "string" ? raw.title : raw.id,
    languageMode: raw.languageMode === "zh" ? "zh" : "en",
    model: typeof raw.model === "string" ? raw.model : "deepseek-flash",
    thinking: raw.thinking === true,
    systemPersona: typeof raw.systemPersona === "string" ? raw.systemPersona : "",
    presetId: typeof raw.presetId === "string" ? raw.presetId : undefined,
    attachedLorePaths: stringList(raw.attachedLorePaths),
    messages,
    deletedMessageIds: stringList(raw.deletedMessageIds),
    updatedAt: raw.updatedAt,
  };
}

/**
 * Merges by message id; the newer side wins on conflicts.
 * Attached note paths are always local: a server must not be able to choose which vault notes get uploaded.
 */
export function mergeSessions(local: StorySession | undefined, remote: StorySession): StorySession {
  if (!local) return { ...remote, attachedLorePaths: [] };
  const [older, newer] = local.updatedAt >= remote.updatedAt ? [remote, local] : [local, remote];
  const deleted = new Set([...local.deletedMessageIds, ...remote.deletedMessageIds]);
  const byId = new Map<string, Message>();
  for (const m of [...older.messages, ...newer.messages]) if (!deleted.has(m.id)) byId.set(m.id, m);
  return {
    ...newer,
    attachedLorePaths: local.attachedLorePaths,
    messages: Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp),
    deletedMessageIds: Array.from(deleted),
  };
}

export async function pullSessions(settings: StoryBuddySettings): Promise<StorySession[]> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (settings.webhookToken && sameOrigin(settings.pullUrl, settings.webhookUrl)) headers.Authorization = `Bearer ${settings.webhookToken}`;
  const response = await requestUrl({ url: settings.pullUrl, method: "GET", headers, throw: false });
  if (response.status >= 300) throw new StoryError("errHttp", response.status);
  let body: unknown;
  try {
    body = response.json as unknown;
  } catch {
    throw new StoryError("errFormat");
  }
  const list: unknown[] = Array.isArray(body)
    ? (body as unknown[])
    : isRecord(body) && Array.isArray(body.sessions)
      ? (body.sessions as unknown[])
      : [body];
  const sessions = list.map(parseSession).filter((s): s is StorySession => s !== null);
  if (!sessions.length) throw new StoryError("errFormat");
  return sessions;
}
