import { Platform, requestUrl } from "obsidian";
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
  stream: boolean;
}

export interface Reply {
  content: string;
  reasoning: string;
}

export class StoryError extends Error {
  constructor(public key: StringKey, public status = 0) {
    super(key);
  }
}

const ENGLISH_LOCK =
  "HIGHEST PRIORITY LANGUAGE RULE: Write every part of your reply strictly in immersive English, including narration, dialogue, status bars and action choices. " +
  "This applies even if the player, the persona, the lore notes or earlier turns use Chinese or another language. Translate any such material into English.";

const FORMAT_HINT = "When you offer action choices, put them at the very end as a numbered list, one per line.";

/** Builds the request body. The language rule is added to the payload only and is never saved in the story. */
export function buildPayload(session: StorySession, lore: string, stream: boolean): ApiPayload {
  const english = session.languageMode === "en";
  const system = [english ? ENGLISH_LOCK : "", session.systemPersona.trim(), FORMAT_HINT, lore ? "Reference lore from the player's notes:\n\n" + lore : ""]
    .filter(Boolean)
    .join("\n\n");
  const messages: ApiMessage[] = [{ role: "system", content: system }];
  for (const m of session.messages) messages.push({ role: m.role, content: m.content });
  const last = messages[messages.length - 1];
  if (english && last.role === "user") last.content += "\n\n(Reply strictly in English.)";
  return { model: session.model, messages, thinking: { type: session.thinking ? "enabled" : "disabled" }, stream };
}

function errorForStatus(status: number): StoryError {
  if (status === 401 || status === 403) return new StoryError("errAuth", status);
  if (status === 402) return new StoryError("errBalance", status);
  if (status === 429) return new StoryError("errRate", status);
  if (status >= 500) return new StoryError("errServer", status);
  return new StoryError("errHttp", status);
}

function abortError(): Error {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
}

export interface ChatOptions {
  baseUrl: string;
  apiKey: string;
  streaming: boolean;
  signal: AbortSignal;
  onUpdate: (reply: Reply) => void;
}

export async function chat(payload: ApiPayload, options: ChatOptions): Promise<Reply> {
  const url = options.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` };

  if (options.streaming && !Platform.isMobile) {
    let response: Response | null = null;
    try {
      response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...payload, stream: true }), signal: options.signal });
    } catch (e) {
      if (options.signal.aborted) throw abortError();
      // fetch was blocked (CORS or network). Fall through to requestUrl.
      console.warn("StoryBuddy: streaming unavailable, using requestUrl.", e);
    }
    if (response) {
      if (!response.ok) throw errorForStatus(response.status);
      if (response.body) return readStream(response.body, options);
    }
  }
  return requestOnce(url, headers, payload, options);
}

/** Parses one server-sent-events line into the accumulating reply. Returns true on the end marker. */
export function applySseLine(line: string, reply: Reply): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return false;
  const data = trimmed.slice(5).trim();
  if (data === "[DONE]") return true;
  try {
    const chunk = JSON.parse(data) as SseChunk;
    const delta = chunk.choices?.[0]?.delta;
    reply.content += delta?.content ?? "";
    reply.reasoning += delta?.reasoning_content ?? "";
  } catch {
    console.warn("StoryBuddy: skipped a malformed stream line.");
  }
  return false;
}

/** The slice of the OpenAI-compatible response shape that this plugin reads. */
interface SseChunk {
  choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
}

interface ChatCompletionBody {
  choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
}

async function readStream(body: ReadableStream<Uint8Array>, options: ChatOptions): Promise<Reply> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const reply: Reply = { content: "", reasoning: "" };
  let buffer = "";
  let done = false;
  while (!done) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) done = applySseLine(line, reply) || done;
    options.onUpdate(reply);
  }
  if (!done && buffer) done = applySseLine(buffer, reply);
  // A stream that ends without [DONE] was cut off; the caller keeps the partial text.
  if (!done) throw new StoryError("interrupted");
  if (!reply.content) throw new StoryError("errEmpty");
  return reply;
}

/** Non-streaming path for iOS/iPadOS/Android, followed by a typewriter reveal. */
async function requestOnce(url: string, headers: Record<string, string>, payload: ApiPayload, options: ChatOptions): Promise<Reply> {
  if (options.signal.aborted) throw abortError();
  let timer = 0;
  let onAbort: () => void = () => undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new StoryError("errTimeout")), 300000);
    onAbort = () => reject(abortError());
    options.signal.addEventListener("abort", onAbort);
  });
  let response: RequestUrlResponse;
  try {
    // requestUrl cannot be cancelled; Stop discards the result.
    response = await Promise.race([
      requestUrl({ url, method: "POST", headers, body: JSON.stringify({ ...payload, stream: false }), throw: false }),
      guard,
    ]);
  } catch (e) {
    if (e instanceof StoryError || (e as Error).name === "AbortError") throw e;
    throw new StoryError("errNetwork");
  } finally {
    window.clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
  }
  if (response.status >= 400) throw errorForStatus(response.status);
  let message: { content?: string; reasoning_content?: string } | undefined;
  try {
    message = (response.json as ChatCompletionBody).choices?.[0]?.message;
  } catch {
    throw new StoryError("errEmpty");
  }
  const full: Reply = { content: message?.content ?? "", reasoning: message?.reasoning_content ?? "" };
  if (!full.content) throw new StoryError("errEmpty");
  await typewrite(full, options);
  return full;
}

async function typewrite(full: Reply, options: ChatOptions): Promise<void> {
  const step = Math.max(12, Math.ceil(full.content.length / 80));
  for (let i = step; i < full.content.length; i += step) {
    if (options.signal.aborted) return; // the reply is already paid for, so keep all of it
    options.onUpdate({ content: full.content.slice(0, i), reasoning: full.reasoning });
    await new Promise((resolve) => window.setTimeout(resolve, 30));
  }
}
