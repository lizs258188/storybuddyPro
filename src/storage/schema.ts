export type Lang = "en" | "zh";
export type Role = "user" | "assistant";

export interface Message {
  id: string;
  role: Role;
  content: string;
  reasoning?: string;
  timestamp: number;
  starred: boolean;
}

export interface StorySession {
  schemaVersion: 1;
  id: string;
  title: string;
  languageMode: Lang;
  model: string;
  thinking: boolean;
  systemPersona: string;
  presetId?: string;
  attachedLorePaths: string[];
  messages: Message[];
  /** Tombstones, so that a sync merge does not bring back regenerated messages. */
  deletedMessageIds: string[];
  updatedAt: number;
}

export interface QuickPrompt {
  label: string;
  prompt: string;
}

export interface StoryBuddySettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  thinking: boolean;
  language: Lang;
  streaming: boolean;
  oneTapSend: boolean;
  dataFolder: string;
  exportFolder: string;
  maxLoreChars: number;
  webhookEnabled: boolean;
  webhookUrl: string;
  webhookToken: string;
  pullEnabled: boolean;
  pullUrl: string;
  quickPromptsEn: QuickPrompt[];
  quickPromptsZh: QuickPrompt[];
  openSessionIds: string[];
  activeSessionId: string;
}

export const MODELS = ["deepseek-flash", "deepseek-v4-pro"];

export const DEFAULT_SETTINGS: StoryBuddySettings = {
  apiKey: "",
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
  thinking: false,
  language: "en",
  streaming: true,
  oneTapSend: false,
  dataFolder: "StoryBuddy_Data",
  exportFolder: "StoryBuddy_Exports",
  maxLoreChars: 60000,
  webhookEnabled: false,
  webhookUrl: "",
  webhookToken: "",
  pullEnabled: false,
  pullUrl: "",
  quickPromptsEn: [
    { label: "Continue story", prompt: "Continue the story." },
    { label: "Give 3 choices", prompt: "Give me 3 distinct choices for what to do next, as a numbered list." },
    { label: "Character stats", prompt: "Show the current character status panel." },
    { label: "Recap so far", prompt: "Recap the story so far in a few short paragraphs." },
  ],
  quickPromptsZh: [
    { label: "继续推进", prompt: "请继续推进剧情。" },
    { label: "生成3个选项", prompt: "请用编号列表给出3个不同的行动选项。" },
    { label: "查看状态栏", prompt: "请显示当前角色的状态栏。" },
    { label: "前情提要", prompt: "请用几段简短的文字做一个前情提要。" },
  ],
  openSessionIds: [],
  activeSessionId: "",
};

export interface StarterPreset {
  id: string;
  icon: string;
  title: Record<Lang, string>;
  persona: Record<Lang, string>;
  opening: Record<Lang, string>;
}

const RULES: Record<Lang, string> = {
  en: "You are the game master of an interactive story. Write in second person. Never decide the player's actions. Keep each turn under 300 words and end with 3 numbered choices.",
  zh: "你是一部互动小说的主持人。使用第二人称叙述，绝不替玩家做决定。每回合控制在500字以内，结尾给出3个编号选项。",
};

export const STARTER_PRESETS: StarterPreset[] = [
  {
    id: "noir",
    icon: "🕵️",
    title: { en: "Noir Mystery", zh: "悬疑推理" },
    persona: {
      en: `${RULES.en} Setting: a rain-soaked 1940s city. The player is a private detective. Plant fair clues and track them in a short "Case notes" line.`,
      zh: `${RULES.zh}背景：1940年代阴雨连绵的都市，玩家是一名私家侦探。公平地埋设线索，并用一行“案件笔记”记录。`,
    },
    opening: {
      en: "Begin the story: a client walks into my office just before midnight.",
      zh: "开始故事：午夜将至，一位委托人走进了我的事务所。",
    },
  },
  {
    id: "fantasy",
    icon: "🐉",
    title: { en: "High Fantasy", zh: "奇幻冒险" },
    persona: {
      en: `${RULES.en} Setting: a high-fantasy realm of old magic. Show a status line with HP, MP and inventory each turn.`,
      zh: `${RULES.zh}背景：古老魔法弥漫的奇幻大陆。每回合显示状态栏：生命、法力、背包。`,
    },
    opening: {
      en: "Begin the story: I wake at the gate of a ruined tower holding a map I do not remember drawing.",
      zh: "开始故事：我在一座废塔门前醒来，手里握着一张不记得何时画下的地图。",
    },
  },
  {
    id: "cyberpunk",
    icon: "🌃",
    title: { en: "Cyberpunk 2099", zh: "赛博朋克" },
    persona: {
      en: `${RULES.en} Setting: a neon megacity in 2099. The player is a freelance netrunner. Show a status line with credits, heat and implants.`,
      zh: `${RULES.zh}背景：2099年的霓虹巨型都市，玩家是自由网络黑客。显示状态栏：信用点、通缉热度、义体。`,
    },
    opening: {
      en: "Begin the story: an anonymous job offer flashes across my retinal display.",
      zh: "开始故事：一条匿名委托突然出现在我的视网膜显示器上。",
    },
  },
  {
    id: "slice",
    icon: "☕",
    title: { en: "Slice-of-Life Sim", zh: "日常模拟" },
    persona: {
      en: `${RULES.en} Setting: a quiet seaside town. The player has just taken over a small café. Show the day, money and relationships.`,
      zh: `${RULES.zh}背景：宁静的海边小镇，玩家刚接手一家小咖啡馆。显示天数、资金与人际关系。`,
    },
    opening: {
      en: "Begin the story: it is my first morning opening the café.",
      zh: "开始故事：今天是我第一天开门营业的早晨。",
    },
  },
];

export function newId(): string {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
