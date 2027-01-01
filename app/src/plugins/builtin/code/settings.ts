// The code plugin's settings (Settings > Plugins > Code), kept on this device.
import { aiOn, newSourceId, saveOwnSource, setAiEnabled, setSourceKey } from "../../../core/ai";
import { pluginSecret, pluginSetting, setPluginSecret, setPluginSetting } from "../../settings";
import CodeModel from "./CodeModel";
import EditorSetup from "./EditorSetup";
import InstalledServers from "./InstalledServers";
import type { PluginSetting } from "../../types";

const pluginId = "makework.code";
export const codeSetting = (key: string) => pluginSetting(pluginId, key);
export const setCodeSetting = (key: string, value: string | undefined) => setPluginSetting(pluginId, key, value);
export const codeSecret = (key: string) => pluginSecret(pluginId, key);

// Language servers by id (electron/codeTools.js `languageServers`) with the Monaco languages they serve.
// `runsIn`: a program that is the server itself while it runs, reached on this computer's port `command`. `libraries`: the
// person can link libraries for it (electron/codeLibraries.js), with an example's name and what a path may lead to.
export const serverLanguages: Record<string, {
  label: string; command: string; languages: string[]; runsIn?: string; libraries?: { example: string; hint: string }; setting?: { label: string; hint: string };
}> = {
  python: {
    label: "Python", command: "pyright-langserver", languages: ["python"],
    libraries: { example: "mylib", hint: "The folder it is in or was installed in, or a virtual environment." },
  },
  rust: { label: "Rust", command: "rust-analyzer", languages: ["rust"] },
  go: { label: "Go", command: "gopls", languages: ["go"] },
  c: { label: "C and C++", command: "clangd", languages: ["c", "cpp"], libraries: { example: "opencv", hint: "The folder it was built or installed in." } },
  java: {
    label: "Java", command: "jdtls", languages: ["java"],
    libraries: { example: "gson.jar", hint: "A .jar file or a folder with some. Maven and Gradle projects name their libraries themselves." },
  },
  csharp: {
    label: "C#", command: "csharp-ls", languages: ["csharp"],
    libraries: { example: "MyLib", hint: 'A folder with .dll or .nupkg files. A project names what it uses, without the path: <Reference Include="MyLib" />.' },
  },
  shell: { label: "Shell", command: "bash-language-server", languages: ["shell"] },
  gdscript: {
    label: "GDScript", command: "6005", languages: ["gdscript"], runsIn: "Godot",
    setting: { label: "GDScript server port", hint: "Godot itself is GDScript's language server while the project is open in it. Its port is in Editor Settings > Network > Language Server." },
  },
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
    type: "text", key: `lsp.${id}`, label: server.setting?.label ?? `${server.label} server`, desktop: true, when: lspOn,
    placeholder: server.runsIn ? server.command : `${server.command} (found on PATH)`, hint: server.setting?.hint,
  })),
  { type: "heading", key: "editor.heading", label: "Use as another program's editor", desktop: true },
  { type: "custom", key: "editor.setup", label: "Set it up", desktop: true, render: EditorSetup },
  { type: "heading", key: "ai.heading", label: "AI suggestions", when: () => aiOn("text") },
  {
    type: "toggle", key: "ai", label: "Suggest code while typing", default: false, when: () => aiOn("text"),
    hint: "Tab takes a suggestion. The open file is sent to the model, with the documentation of the channel's Docs panel.",
  },
  { type: "custom", key: "ai.model", label: "Model", when: suggestsCode, render: CodeModel },
  { type: "heading", key: "terminal.heading", label: "Terminal", desktop: true },
  { type: "text", key: "terminal.shell", label: "Shell", desktop: true, placeholder: "The system's shell", hint: "The program terminals and Run use, e.g. /bin/zsh or pwsh." },
  {
    type: "toggle", key: "terminal.spareCore", label: "Keep MakeWork smooth", default: true, desktop: true,
    hint: "Programs in terminals leave one processor core to MakeWork, or run at a lower priority on Windows. Builds that use every core take a little longer. For terminals opened from now on.",
  },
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
