import { App, PluginSettingTab, Setting } from "obsidian";
import type StoryBuddyPlugin from "./main";
import { DEFAULT_SETTINGS, Lang, MODELS, QuickPrompt, StoryBuddySettings } from "./storage/schema";
import { t, StringKey } from "./i18n/strings";

type TextKey = "apiKey" | "baseUrl" | "dataFolder" | "exportFolder" | "webhookUrl" | "webhookToken" | "pullUrl";
type ToggleKey = "thinking" | "streaming" | "oneTapSend" | "webhookEnabled" | "pullEnabled";

export function parsePrompts(text: string): QuickPrompt[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const i = line.indexOf("|");
      const label = (i < 0 ? line : line.slice(0, i)).trim();
      const prompt = (i < 0 ? line : line.slice(i + 1)).trim();
      return { label: label || prompt, prompt: prompt || label };
    });
}

export class StoryBuddySettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: StoryBuddyPlugin) {
    super(app, plugin);
  }

  display(): void {
    const s: StoryBuddySettings = this.plugin.settings;
    const lang = s.language;
    const el = this.containerEl;
    el.empty();

    const text = (key: TextKey, label: StringKey, secret = false, desc?: StringKey) => {
      const setting = new Setting(el).setName(t(lang, label));
      if (desc) setting.setDesc(t(lang, desc));
      setting.addText((c) => {
        if (secret) c.inputEl.type = "password";
        c.setValue(s[key]).onChange(async (value) => {
          const clean = value.trim();
          s[key] = key === "dataFolder" || key === "exportFolder" ? clean.replace(/^\/+|\/+$/g, "") || DEFAULT_SETTINGS[key] : clean;
          await this.plugin.saveSettings();
        });
        if (key === "dataFolder") c.inputEl.onblur = () => void this.plugin.store.load();
      });
    };
    const toggle = (key: ToggleKey, label: StringKey) => {
      new Setting(el).setName(t(lang, label)).addToggle((c) =>
        c.setValue(s[key]).onChange(async (value) => {
          s[key] = value;
          await this.plugin.saveSettings();
        })
      );
    };

    text("apiKey", "setApiKey", true, "setApiKeyDesc");
    text("baseUrl", "setBaseUrl");
    new Setting(el).setName(t(lang, "setModel")).addDropdown((c) => {
      for (const m of MODELS) c.addOption(m, m);
      c.setValue(s.model).onChange(async (value) => {
        s.model = value;
        await this.plugin.saveSettings();
      });
    });
    toggle("thinking", "setThinking");
    new Setting(el).setName(t(lang, "setLanguage")).addDropdown((c) => {
      c.addOption("en", t(lang, "english")).addOption("zh", t(lang, "chinese"));
      c.setValue(lang).onChange((value) => {
        this.plugin.setLanguage(value as Lang);
        this.display();
      });
    });
    toggle("streaming", "setStreaming");
    toggle("oneTapSend", "setOneTap");
    text("dataFolder", "setDataFolder");
    text("exportFolder", "setExportFolder");
    new Setting(el).setName(t(lang, "setMaxLore")).addText((c) =>
      c.setValue(String(s.maxLoreChars)).onChange(async (value) => {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0) {
          s.maxLoreChars = Math.floor(n);
          await this.plugin.saveSettings();
        }
      })
    );

    el.createEl("p", { text: t(lang, "setSyncDesc"), cls: "setting-item-description" });
    toggle("webhookEnabled", "setWebhook");
    text("webhookUrl", "setWebhookUrl");
    text("webhookToken", "setWebhookToken", true);
    toggle("pullEnabled", "setPull");
    text("pullUrl", "setPullUrl");

    const key = lang === "en" ? "quickPromptsEn" : "quickPromptsZh";
    new Setting(el).setName(t(lang, "setQuick")).addTextArea((c) => {
      c.inputEl.rows = 6;
      c.inputEl.addClass("sbd-persona");
      c.setValue(s[key].map((q) => `${q.label} | ${q.prompt}`).join("\n")).onChange(async (value) => {
        s[key] = parsePrompts(value);
        await this.plugin.saveSettings();
      });
    });
  }

  hide(): void {
    this.plugin.refreshViews();
  }
}
