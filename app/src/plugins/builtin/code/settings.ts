// The code plugin's settings (Settings > Plugins > Code), kept on this device.
import { createComponent } from "solid-js";
import { aiOn, newSourceId, saveOwnSource, setAiEnabled, setSourceKey } from "../../../core/ai";
import { pluginSecret, pluginSetting, setPluginSecret, setPluginSetting } from "../../settings";
import CodeModel from "./CodeModel";
import InstalledServers from "./InstalledServers";
import ModelReach from "./ModelReach";
import type { PluginSetting } from "../../types";

const pluginId = "makework.code";
export const codeSetting = (key: string) => pluginSetting(pluginId, key);
export const setCodeSetting = (key: string, value: string | undefined) => setPluginSetting(pluginId, key, value);
export const codeSecret = (key: string) => pluginSecret(pluginId, key);

// Language servers by id (electron/codeTools.js `languageServers`) with the Monaco languages they serve.
export const serverLanguages: Record<string, { label: string; command: string; languages: string[] }> = {
  python: { label: "Python", command: "pyright-langserver", languages: ["python"] },
  rust: { label: "Rust", command: "rust-analyzer", languages: ["rust"] },
  go: { label: "Go", command: "gopls", languages: ["go"] },
  c: { label: "C and C++", command: "clangd", languages: ["c", "cpp"] },
  java: { label: "Java", command: "jdtls", languages: ["java"] },
  csharp: { label: "C#", command: "csharp-ls", languages: ["csharp"] },
  shell: { label: "Shell", command: "bash-language-server", languages: ["shell"] },
};
export const serverFor = (language: string) => Object.keys(serverLanguages).find((id) => serverLanguages[id].languages.includes(language));

const lspOn = (value: (key: string) => unknown) => value("lsp") !== false;
const suggestsCode = (value: (key: string) => unknown) => aiOn("text") && value("ai") === true;

export const suggestionsOn = () => suggestsCode(codeSetting);
// Suggestions from a model (an empty one: the Code role's), or none with null, which keeps the model for later.
export function pickSuggestionModel(pick: { model: string; place?: string } | null): void {
  if (pick) {
    setCodeSetting("ai.model", pick.model || undefined);
    setCodeSetting("ai.place", pick.model ? pick.place : undefined);
  }
  setPluginSetting(pluginId, "ai", !!pick);
}

export const codeSettings: PluginSetting[] = [
  { type: "heading", key: "features.heading", label: "Language features" },
  {
    type: "select", key: "idle", label: "Stop when idle for", default: "10",
    options: [
      { value: "5", label: "5 minutes" }, { value: "10", label: "10 minutes" }, { value: "30", label: "30 minutes" },
      { value: "60", label: "1 hour" }, { value: "never", label: "Never" },
    ],
    hint: "A channel's language servers and TypeScript stop after this long without coding in it, also once you have left it, and start again when you come back or type. Each channel can also turn them off from the status bar.",
  },
  { type: "heading", key: "lsp.heading", label: "Language servers", desktop: true },
  {
    type: "toggle", key: "lsp", label: "Use language servers", default: true, desktop: true,
    hint: "Errors, completion, hover and go to definition from servers on this computer or downloaded by the app. TypeScript, JavaScript, JSON, CSS and HTML need none.",
  },
  {
    type: "custom", key: "lsp.installed", label: "Downloaded by the app", desktop: true, when: lspOn, render: InstalledServers,
    hint: "A missing server can also be installed from the Problems panel.",
  },
  ...Object.entries(serverLanguages).map(([id, server]): PluginSetting => ({
    type: "text", key: `lsp.${id}`, label: `${server.label} server`, desktop: true, when: lspOn,
    placeholder: `${server.command} (found on PATH)`,
  })),
  { type: "heading", key: "ai.heading", label: "AI suggestions", when: () => aiOn("text") },
  {
    type: "toggle", key: "ai", label: "Suggest code while typing", default: false, when: () => aiOn("text"),
    hint: "Tab takes a suggestion. The open file is sent to the model.",
  },
  { type: "custom", key: "ai.model", label: "Model", when: suggestsCode, render: CodeModel },
  {
    type: "custom", key: "ai.reach", label: "This model works in", when: (value) => suggestsCode(value) && !!value("ai.model"),
    render: () => createComponent(ModelReach, { get model() { return String(codeSetting("ai.model") ?? ""); } }),
  },
  { type: "heading", key: "terminal.heading", label: "Terminal", desktop: true },
  { type: "text", key: "terminal.shell", label: "Shell", desktop: true, placeholder: "The system's shell", hint: "The program terminals and Run use, e.g. /bin/zsh or pwsh." },
];

// Before core/ai, this plugin had its own server or Claude key: it becomes one of this device's AI sources.
async function moveOldAiSettings(): Promise<void> {
  const provider = codeSetting("ai.provider");
  const url = String(codeSetting("ai.url") ?? "").trim();
  const key = await codeSecret("ai.key");
  if (provider === undefined && !url && !key) return;
  const anthropic = provider === "anthropic";
  if (anthropic || url || key) {
    const id = newSourceId();
    saveOwnSource({ id, label: anthropic ? "Claude" : "Code suggestions", kind: anthropic ? "anthropic" : "openai", url: anthropic ? "" : url || "http://localhost:8080" });
    if (key) await setSourceKey(id, key);
  }
  if (codeSetting("ai") === true) setAiEnabled(true);
  setPluginSetting(pluginId, "ai.provider", undefined);
  setPluginSetting(pluginId, "ai.url", undefined);
  await setPluginSecret(pluginId, "ai.key", null);
}
void moveOldAiSettings().catch((e) => console.warn("Moving the code plugin's AI settings failed", e));
