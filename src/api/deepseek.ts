import { requestUrl } from "obsidian";
import type { RequestUrlResponse } from "obsidian";
import type { StorySession } from "../storage/schema";
import type { StringKey } from "../i18n/strings";

export interface ApiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ApiPayload {
  model: string;
  messages: ApiMessage[];
  thinking: { type: "enabled" | "disabled" };
  /** Always false: the plugin never streams from the network, see chat(). */
  stream: boolean;
}

export interface Reply {
  content: string;
  reasoning: string;
}

export class StoryError extends Error {
  /**
   * @param key Translation key the UI shows.
   * @param status HTTP status, or 0 when the request never got a response.
   * @param detail Human readable cause, used as Error#message for logs and support reports.
   */
  constructor(public key: StringKey, public status = 0, public detail = "") {
    super(detail || key);
    this.name = "StoryError";
  }
}

const ENGLISH_LOCK =
  "HIGHEST PRIORITY LANGUAGE RULE: Write every part of your reply strictly in immersive English, including narration, dialogue, status bars and action choices. " +
  "This applies even if the player, the persona, the lore notes or earlier turns use Chinese or another language. Translate any such material into English.";

const FORMAT_HINT = "When you offer action choices, put them at the very end as a numbered list, one per line.";

/** requestUrl is blocking, so it needs a ceiling; the reasoner can be slow but not five minutes slow. */
const TIMEOUT_MS = 300000;

/** Typewriter pacing: 8–15 characters every 16ms, so a reply reveals like a stream. */
const TYPE_TICK_MS = 16;
const TYPE_MIN_CHARS = 8;
const TYPE_MAX_CHARS = 15;

/**
 * Builds the request body. The language rule is added to the payload only and is never saved in the story.
 * The third language-lock line is the only place the payload differs per mode.
 */
export function buildPayload(session: StorySession, lore: string): ApiPayload {
  const english = session.languageMode === "en";
  const system = [english ? ENGLISH_LOCK : "", session.systemPersona.trim(), FORMAT_HINT, lore ? "Reference lore from the player's notes:\n\n" + lore : ""]
    .filter(Boolean)
    .join("\n\n");
  const messages: ApiMessage[] = [{ role: "system", content: system }];
  for (const m of session.messages) messages.push({ role: m.role, content: m.content });
  const last = messages[messages.length - 1];
  if (english && last.role === "user") last.content += "\n\n(Reply strictly in English.)";
  return { model: session.model, messages, thinking: { type: session.thinking ? "enabled" : "disabled" }, stream: false };
}

function errorKeyForStatus(status: number): StringKey {
  if (status === 401 || status === 403) return "errAuth";
  if (status === 402) return "errBalance";
  if (status === 429) return "errRate";
  if (status >= 500) return "errServer";
  return "errHttp";
}

/** Pulls the API's own error text out of the body so the message says what actually went wrong. */
function apiErrorDetail(response: RequestUrlResponse): string {
  try {
    const body = response.json as { error?: { message?: unknown }; message?: unknown };
    const fromError = body.error?.message;
    if (typeof fromError === "string" && fromError.trim()) return fromError.trim().slice(0, 300);
    if (typeof body.message === "string" && body.message.trim()) return body.message.trim().slice(0, 300);
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return (response.text ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
}

function errorForStatus(status: number, detail: string): StoryError {
  const reason = detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
  return new StoryError(errorKeyForStatus(status), status, reason);
}

function abortError(): Error {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
}

export interface ChatOptions {
  baseUrl: string;
  apiKey: string;
  /** Reveal the finished reply character by character. Off shows it in one go. */
  streaming: boolean;
  signal: AbortSignal;
  onUpdate: (reply: Reply) => void;
}

interface CompletionBody {
  choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
}

/**
 * Asks DeepSeek for a whole reply in one request through Obsidian's requestUrl.
 * fetch and SSE are avoided on purpose: mobile WebViews drop CORS and streaming
 * responses silently, which left the UI hanging with no error at all.
 */
export async function chat(payload: ApiPayload, options: ChatOptions): Promise<Reply> {
  const url = options.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` };

  if (options.signal.aborted) throw abortError();

  let timer = 0;
  let onAbort: () => void = () => undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new StoryError("errTimeout", 0, `No response within ${TIMEOUT_MS / 1000}s`)), TIMEOUT_MS);
    onAbort = () => reject(abortError());
    options.signal.addEventListener("abort", onAbort);
  });

  let response: RequestUrlResponse;
  try {
    // requestUrl cannot be cancelled, so Stop wins the race and the result is discarded.
    response = await Promise.race([
      requestUrl({ url, method: "POST", headers, body: JSON.stringify(payload), throw: false }),
      guard,
    ]);
  } catch (e) {
    if (e instanceof StoryError || (e as Error).name === "AbortError") throw e;
    throw new StoryError("errNetwork", 0, `Network request failed: ${(e as Error).message || String(e)}`);
  } finally {
    window.clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
  }

  if (response.status !== 200) throw errorForStatus(response.status, apiErrorDetail(response));

  const full = readReply(response);
  await revealReply(full, options);
  return full;
}

/** Reads choices[0].message into a reply, and never returns an empty one. */
function readReply(response: RequestUrlResponse): Reply {
  let body: CompletionBody;
  try {
    body = response.json as CompletionBody;
  } catch {
    throw new StoryError("errFormat", response.status, "The response body is not valid JSON");
  }
  const message = body.choices?.[0]?.message;
  const reply: Reply = { content: message?.content ?? "", reasoning: message?.reasoning_content ?? "" };
  if (!reply.content.trim()) throw new StoryError("errEmpty", response.status, "The model returned an empty reply");
  return reply;
}

/** Waits one tick, or returns early when the player hits Stop. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Reveals text gradually; bails out as soon as the signal aborts. */
async function reveal(text: string, signal: AbortSignal, emit: (shown: string) => void): Promise<void> {
  let shown = 0;
  while (shown < text.length) {
    if (signal.aborted) return;
    const size = TYPE_MIN_CHARS + Math.floor(Math.random() * (TYPE_MAX_CHARS - TYPE_MIN_CHARS + 1));
    shown = Math.min(text.length, shown + size);
    emit(text.slice(0, shown));
    if (shown < text.length) await pause(TYPE_TICK_MS, signal);
  }
}

async function revealReply(full: Reply, options: ChatOptions): Promise<void> {
  if (!options.streaming) {
    options.onUpdate({ ...full });
    return;
  }
  const partial: Reply = { content: "", reasoning: "" };
  const emit = (patch: Partial<Reply>) => {
    Object.assign(partial, patch);
    options.onUpdate({ ...partial });
  };
  // Reasoning first, because that is the order deepseek-reasoner produces it in.
  await reveal(full.reasoning, options.signal, (reasoning) => emit({ reasoning }));
  emit({ reasoning: full.reasoning });
  await reveal(full.content, options.signal, (content) => emit({ content }));
  // Stop only ends the animation: the tokens are already paid for, so keep all of them.
  options.onUpdate({ content: full.content, reasoning: full.reasoning });
}
