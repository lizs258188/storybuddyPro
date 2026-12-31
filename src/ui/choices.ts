export interface Parsed {
  body: string;
  choices: string[];
}

const CHOICE = /^\s*(?:[-*+]\s+)?(?:\*\*)?\s*(?:\d{1,2}\s*(?:\.(?!\d)|[)、．）])|[A-H]\s*[.)、．）]|\[[^\]\n]{1,20}\](?!\()|【[^】\n]{1,20}】)(?:\*\*)?\s*(.+?)\s*$/;

/** Splits a reply into its story text and the list of choices at its end (at least two). */
export function parseChoices(text: string): Parsed {
  const lines = text.replace(/\s+$/, "").split("\n");
  let end = lines.length;
  // Allow one closing question such as "What do you do?" after the list.
  if (end > 1 && !CHOICE.test(lines[end - 1])) end--;
  const choices: string[] = [];
  let start = end;
  for (let i = end - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    const match = CHOICE.exec(lines[i]);
    if (!match) break;
    choices.unshift(match[1].replace(/\*\*/g, "").trim());
    start = i;
  }
  if (choices.length < 2) return { body: text, choices: [] };
  const body = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  return { body, choices };
}
