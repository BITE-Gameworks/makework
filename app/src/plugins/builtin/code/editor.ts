// Monaco is deliberately isolated here, so the code plugin and its workers load only after a code channel opens.
import * as Y from "yjs";
import { colorVariable } from "../../../theme/apply";
import { defaultSyntaxColors, syntaxKeys } from "../../../theme/schema";
import { cFamily, registerArrow, swapped } from "./cppArrow";
import { constructorCall, constructorText, isClass, signatureDocs, signatureFirst, usefulSignatures, type LspSignature } from "./cppHover";
import { keepHoverBox } from "./hoverBox";
import { registerFixes, type FixTarget } from "./fixMenu";
import { serverFixes } from "./fixes";
import type { LspCommand, LspDiagnostic, LspRange, LspWorkspaceEdit, SemanticLegend } from "./lsp";
import { createShown } from "./shown";
import { languageWords } from "./snippets";
import { cppFixes } from "./stubs/cpp";
import { pythonFixes } from "./stubs/python";
import { bracketColors, roleRules, semanticKinds, semanticTokensFor, type SyntaxColors } from "./syntax";
import type { SyntaxHighlighter } from "./syntaxHighlighter";
import { undoOf } from "./textUndo";

type Loaded = { monaco: any; MonacoBinding: new (...args: any[]) => { destroy(): void } };
let loaded: Promise<Loaded> | undefined;

async function load(): Promise<Loaded> {
  loaded ??= Promise.all([
    // editor.main, not editor.api: the API alone has none of the editor's features (suggestions, hover, find).
    import("monaco-editor/editor/editor.main"),
    import("y-monaco"),
    import("monaco-editor/editor/editor.worker?worker"),
    import("./typescript/client"),
    import("monaco-editor/language/json/json.worker?worker"),
    import("monaco-editor/language/css/css.worker?worker"),
    import("monaco-editor/language/html/html.worker?worker"),
  ]).then(([monaco, binding, EditorWorker, typescript, JsonWorker, CssWorker, HtmlWorker]) => {
    self.MonacoEnvironment = {
      getWorker(_id, label) {
        if (label === "typescript" || label === "javascript") return typescript.createTypeScriptWorker(label);
        if (label === "json") return new JsonWorker.default();
        if (label === "css" || label === "scss" || label === "less") return new CssWorker.default();
        if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker.default();
        return new EditorWorker.default();
      },
    };
    registerProviders(monaco);
    typescript.setUpTypeScript(monaco);
    registerFixes(monaco, [...lspLanguages, "typescript", "javascript"], [serverFixes, typescript.typeScriptFixes, cppFixes, pythonFixes], {
      server: (uri) => servers.get(uri), target: (uri) => fixTargets.get(uri), reported: (uri) => reported.get(uri) ?? [], undoStep: (editor) => undoSteps.get(editor)?.(),
    });
    if (!checks) applyChecks(monaco);
    return { monaco, MonacoBinding: binding.MonacoBinding as Loaded["MonacoBinding"] };
  });
  return loaded!;
}

// JSON and CSS errors, off while language features are (TypeScript's stop with its worker: typescript/client.ts).
let checks = true;
function applyChecks(monaco: any) {
  monaco.json.jsonDefaults.setDiagnosticsOptions({ ...monaco.json.jsonDefaults.diagnosticsOptions, validate: checks });
  for (const defaults of [monaco.css.cssDefaults, monaco.css.scssDefaults, monaco.css.lessDefaults]) defaults.setOptions({ ...defaults.options, validate: checks });
}
export function setBuiltInChecks(on: boolean) {
  if (checks === on) return;
  checks = on;
  void loaded?.then(({ monaco }) => checks === on && applyChecks(monaco));
}

// VS Code's grammars and colors (syntaxHighlighter.ts), loaded after Monaco; null if they can't load, and Monaco's
// own grammars color the code then.
let syntax: Promise<SyntaxHighlighter | null> | undefined;
let syntaxReady: SyntaxHighlighter | null | undefined;
const syntaxOf = (monaco: any) => (syntax ??= import("./syntaxHighlighter").then((module) => module.createSyntaxHighlighter(monaco)).catch((e) => {
  console.warn("Code colors: VS Code's grammars didn't load:", e);
  return null;
}).then((highlighter) => (syntaxReady = highlighter)));
const useGrammar = (monaco: any, language: string) => void syntaxOf(monaco).then((highlighter) => highlighter?.use(language))
  .catch((e) => console.warn(`Code colors: no grammar for ${language}:`, e));

// What the open models get help from: a language server per model address, the AI source, and where to open
// another file (go to definition). Providers are registered once and look these up.
export interface LanguageServer {
  request<T>(method: string, params: unknown): Promise<T>;
  running(): boolean;
  // Characters it suggests completions after, from its capabilities.
  triggers: string[];
  // Those it tells about a call's signatures after; null when it doesn't.
  signatureTriggers: string[] | null;
  // How to read its semantic tokens; null when it sends none.
  semanticLegend: SemanticLegend | null;
  // It offers fixes; and the edits one of its commands asks for.
  fixes: boolean;
  command(command: LspCommand): Promise<LspWorkspaceEdit[]>;
  // Opens another file in the server while `ask` runs.
  borrow<T>(uri: string, text: string, ask: () => Promise<T>): Promise<T>;
}
const servers = new Map<string, LanguageServer>();
// Fired when a file's server comes or goes, so the editor asks for its semantic tokens again.
let serversChanged: { fire(): void; event(listener: () => void): { dispose(): void } } | undefined;
export const attachServer = (uri: string, server: LanguageServer | null) => {
  if (server) servers.set(uri, server);
  else servers.delete(uri);
  serversChanged?.fire();
};
// How a fix reaches the files around each open one. Without it, a fix changes the open file only.
const fixTargets = new Map<string, FixTarget>();
export const attachFixes = (uri: string, target: FixTarget | null) => void (target ? fixTargets.set(uri, target) : fixTargets.delete(uri));
// What the language servers said about the open files, as they said it: they get it back when their fixes are asked for.
const reported = new Map<string, LspDiagnostic[]>();
// Makes what comes next a step of its own in an editor's undo.
const undoSteps = new WeakMap<object, () => void>();
interface AroundCaret { language: string; before: string; after: string }
type InlineSource = (fileName: string, around: AroundCaret, signal: AbortSignal) => Promise<string>;
export const inlineSource = createShown<InlineSource>();
function aroundCaret(model: any, position: any): AroundCaret {
  const offset = model.getOffsetAt(position), text = model.getValue();
  return { language: model.getLanguageId(), before: text.slice(0, offset), after: text.slice(offset) };
}
// How long typing rests before a suggestion is asked for.
const restMs = 350;
type Opener = (uri: string, line: number, column: number) => boolean;
export const fileOpener = createShown<Opener>();

const lspLanguages = ["python", "rust", "go", "c", "cpp", "java", "csharp", "shell", "gdscript"];
const completionKinds = ["", "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property", "Unit", "Value",
  "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter"];
const markdownOf = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(markdownOf).join("\n\n");
  if (value && typeof value === "object") {
    const v = value as { language?: string; value?: string; kind?: string };
    return v.language ? `\`\`\`${v.language}\n${v.value ?? ""}\n\`\`\`` : String(v.value ?? "");
  }
  return "";
};

// Servers may send every name in scope unfiltered (csharp-ls: hundreds of types). Only items that can match the
// typed word are kept, those starting with it first, so the cut never drops a match.
function matching(items: any[], word: string): any[] {
  const typed = word.toLowerCase();
  const fits = (text: string) => {
    let at = 0;
    for (const ch of text.toLowerCase()) if (ch === typed[at]) at++;
    return at === typed.length;
  };
  const kept = typed ? items.filter((item) => fits(String(item.filterText ?? item.label))) : items;
  const starts = (item: any) => String(item.filterText ?? item.label).toLowerCase().startsWith(typed);
  return (typed ? [...kept.filter(starts), ...kept.filter((item) => !starts(item))] : kept).slice(0, 1000);
}

const at = (model: any, position: any) => ({ textDocument: { uri: model.uri.toString() }, position: { line: position.lineNumber - 1, character: position.column - 1 } });
const serverOf = (model: any) => {
  const server = servers.get(model.uri.toString());
  return server?.running() ? server : undefined;
};

const placeOf = (model: any, position: any) => `${model.uri} ${model.getVersionId()} ${position.lineNumber}:${position.column}`;
// Where suggestions were last asked for while the file had no server; they are asked for again there once it has one.
let unanswered = "";

// What the server suggests at a place. The list and the "->" of C++ ask at the same key, and share one answer.
let asking: { server: LanguageServer; place: string; answer: Promise<any> } | undefined;
function completionsAt(server: LanguageServer, model: any, position: any, context: { triggerKind: number; triggerCharacter?: string }): Promise<any> {
  const place = placeOf(model, position);
  if (asking?.server === server && asking.place === place) return asking.answer;
  const answer = server.request<any>("textDocument/completion", { ...at(model, position), context }).catch(() => null).finally(() => {
    if (asking?.answer === answer) asking = undefined;
  });
  asking = { server, place, answer };
  return answer;
}
const itemsOf = (result: any): any[] => (Array.isArray(result) ? result : result?.items ?? []);

// The constructor that is called where clangd only tells about the class: "" when the name isn't called.
async function calledConstructor(server: LanguageServer, model: any, end: { lineNumber: number; column: number }): Promise<string> {
  const from = model.getOffsetAt(end);
  const call = constructorCall(model.getValue().slice(from, from + longestCall));
  if (!call) return "";
  const result = await server.request<{ signatures?: LspSignature[] } | null>("textDocument/signatureHelp", at(model, model.getPositionAt(from + call.close))).catch(() => null);
  return constructorText(result?.signatures ?? [], call.count, markdownOf);
}
// Characters of a call that are read to find its end.
const longestCall = 20_000;

// Godot's languages, which Monaco doesn't know.
const godotLanguages: Record<string, object> = {
  gdscript: {
    comments: { lineComment: "#" },
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    onEnterRules: [{ beforeText: /^\s*[^#]*:\s*(#.*)?$/, action: { indentAction: 1 } }],
  },
  gdshader: { comments: { lineComment: "//", blockComment: ["/*", "*/"] }, brackets: [["{", "}"], ["[", "]"], ["(", ")"]] },
  gdresource: { comments: { lineComment: ";" }, brackets: [["[", "]"], ["(", ")"], ["{", "}"]] },
};
const pairs = ["{}", "[]", "()", '""'].map(([open, close]) => ({ open, close }));

function registerProviders(monaco: any) {
  for (const [id, configuration] of Object.entries(godotLanguages)) {
    monaco.languages.register({ id });
    monaco.languages.setLanguageConfiguration(id, { ...configuration, autoClosingPairs: pairs, surroundingPairs: pairs });
  }
  const range = (r: LspRange) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
  const changed = new monaco.Emitter();
  serversChanged = changed;
  // Language servers' semantic tokens color classes, functions, parameters and the like as VS Code does.
  const semanticLegend = { tokenTypes: semanticKinds, tokenModifiers: [] };
  for (const language of lspLanguages) {
    monaco.languages.registerDocumentSemanticTokensProvider(language, {
      onDidChange: changed.event,
      getLegend: () => semanticLegend,
      async provideDocumentSemanticTokens(model: any) {
        const server = serverOf(model);
        if (!server?.semanticLegend) return null;
        const result = await server.request<{ data?: number[] } | null>("textDocument/semanticTokens/full", { textDocument: { uri: model.uri.toString() } }).catch(() => null);
        return result?.data ? { data: semanticTokensFor(result.data, server.semanticLegend) } : null;
      },
      releaseDocumentSemanticTokens() {},
    });
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: [".", ":", ">", "/", "\"", "'", "<", "@", "#"],
      async provideCompletionItems(model: any, position: any, context: { triggerKind: number; triggerCharacter?: string }) {
        const server = serverOf(model);
        if (!server) {
          unanswered = placeOf(model, position);
          // Incomplete: typing on asks again.
          return { suggestions: [], incomplete: true };
        }
        // As in VS Code, a server is asked after its own trigger characters only.
        const byCharacter = context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter;
        if (byCharacter && !server.triggers.includes(context.triggerCharacter ?? "")) return { suggestions: [] };
        // LSP counts trigger kinds from 1, Monaco from 0.
        const lspContext = { triggerKind: context.triggerKind + 1, ...(byCharacter ? { triggerCharacter: context.triggerCharacter } : {}) };
        const line = model.getLineContent(position.lineNumber);
        const word = model.getWordUntilPosition(position);
        const result = await completionsAt(server, model, position, lspContext);
        const items = matching(itemsOf(result), word.word);
        const fallback = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        return {
          incomplete: !!result?.isIncomplete,
          suggestions: items.map((item) => {
            const edit = item.textEdit;
            const insertText = edit?.newText ?? item.insertText ?? item.label;
            // Monaco compares with all the text a suggestion replaces.
            const operator = swapped(item, line);
            return {
              label: item.label, detail: item.detail,
              documentation: item.documentation ? { value: markdownOf(item.documentation) } : undefined,
              kind: monaco.languages.CompletionItemKind[completionKinds[item.kind] ?? "Text"] ?? monaco.languages.CompletionItemKind.Text,
              insertText,
              insertTextRules: item.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range: edit?.range ? range(edit.range) : edit?.insert ? range(edit.insert) : fallback,
              sortText: item.sortText, filterText: operator ? `${operator}${item.filterText ?? item.label}` : item.filterText,
              // A picked function comes with its brackets, so the "(" that shows its parameters is never typed.
              command: item.insertTextFormat === 2 && /\(\$(\d|\{)/.test(insertText) ? { id: "editor.action.triggerParameterHints", title: "" } : undefined,
            };
          }),
        };
      },
    });
    monaco.languages.registerHoverProvider(language, {
      async provideHover(model: any, position: any) {
        const server = serverOf(model);
        const result = await server?.request<any>("textDocument/hover", at(model, position)).catch(() => null);
        const text = result ? markdownOf(result.contents) : "";
        if (!server || !text) return null;
        const place = result.range ? range(result.range) : undefined;
        if (!cFamily.has(language)) return { contents: [{ value: text }], range: place };
        const constructor = place && isClass(text) ? await calledConstructor(server, model, place.getEndPosition()) : "";
        return { contents: [{ value: [constructor, signatureFirst(text)].filter(Boolean).join("\n\n---\n\n") }], range: place };
      },
    });
    monaco.languages.registerSignatureHelpProvider(language, {
      signatureHelpTriggerCharacters: ["(", ",", "<", "{"], signatureHelpRetriggerCharacters: [")", ">", "}"],
      async provideSignatureHelp(model: any, position: any, _token: unknown, context: { triggerKind: number; triggerCharacter?: string; isRetrigger: boolean; activeSignatureHelp?: { signatures: { label: string }[]; activeSignature: number } }) {
        const server = serverOf(model);
        if (!server?.signatureTriggers) return null;
        const byCharacter = context.triggerKind === monaco.languages.SignatureHelpTriggerKind.TriggerCharacter;
        if (byCharacter && !context.isRetrigger && !server.signatureTriggers.includes(context.triggerCharacter ?? "")) return null;
        const { triggerKind, triggerCharacter, isRetrigger, activeSignatureHelp } = context;
        const result = await server.request<{ signatures?: (LspSignature & { activeParameter?: number })[]; activeSignature?: number; activeParameter?: number } | null>("textDocument/signatureHelp", {
          ...at(model, position), context: { triggerKind, isRetrigger, ...(byCharacter ? { triggerCharacter } : {}) },
        }).catch(() => null);
        const all = result?.signatures ?? [];
        const signatures = cFamily.has(language) ? usefulSignatures(all) : all;
        if (!signatures.length) return null;
        const documented = (value: string) => (value ? { value } : undefined);
        // The overload someone went to stays while they type its arguments.
        const chosen = activeSignatureHelp?.signatures[activeSignatureHelp.activeSignature]?.label;
        const kept = signatures.findIndex((signature) => signature.label === chosen);
        return {
          value: {
            signatures: signatures.map((signature) => {
              const own = cFamily.has(language) ? signatureDocs(signature, markdownOf(signature.documentation)) : null;
              return {
                label: signature.label, documentation: documented(own?.docs ?? markdownOf(signature.documentation)), activeParameter: signature.activeParameter,
                parameters: (signature.parameters ?? []).map((parameter, index) => ({ label: parameter.label, documentation: documented(own?.parameters[index] || markdownOf(parameter.documentation)) })),
              };
            }),
            activeSignature: kept >= 0 ? kept : Math.max(0, signatures.indexOf(all[result?.activeSignature ?? 0])), activeParameter: result?.activeParameter ?? 0,
          },
          dispose() {},
        };
      },
    });
    monaco.languages.registerDefinitionProvider(language, {
      async provideDefinition(model: any, position: any) {
        const result = await serverOf(model)?.request<any>("textDocument/definition", at(model, position)).catch(() => null);
        const list: any[] = !result ? [] : Array.isArray(result) ? result : [result];
        return list.map((l) => ({ uri: monaco.Uri.parse(l.targetUri ?? l.uri), range: range(l.targetSelectionRange ?? l.range) }));
      },
    });
    monaco.languages.registerDocumentSymbolProvider(language, {
      async provideDocumentSymbols(model: any) {
        const uri = model.uri.toString();
        const result = await serverOf(model)?.request<any[] | null>("textDocument/documentSymbol", { textDocument: { uri } }).catch(() => null);
        return Array.isArray(result) ? result.filter((symbol) => !symbol.location || symbol.location.uri === uri).map((symbol) => symbolOf(monaco, symbol)) : [];
      },
    });
  }
  // Snippets where Monaco has no worker, and keywords while no language server serves the file (servers suggest
  // their own). As in VS Code, after a trigger character only those starting with it.
  for (const [language, words] of Object.entries(languageWords)) {
    monaco.languages.registerCompletionItemProvider(language, {
      provideCompletionItems(model: any, position: any, context: { triggerKind: number; triggerCharacter?: string }) {
        if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter) return { suggestions: [] };
        const served = !!serverOf(model);
        const word = model.getWordUntilPosition(position);
        // Only members follow these; asked for without a trigger character once a "." became "->".
        if (cFamily.has(language) && /(?:\.|->)$/.test(model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1))) return { suggestions: [] };
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const { Keyword, Snippet } = monaco.languages.CompletionItemKind;
        return {
          suggestions: [
            ...(served ? [] : words.keywords.map((keyword) => ({ label: keyword, kind: Keyword, insertText: keyword, range }))),
            ...words.snippets.map((snippet) => ({
              label: snippet.label, kind: Snippet, detail: snippet.detail, documentation: { value: `\`\`\`${language}\n${snippet.body.replace(/\$\{\d+(?::([^}]*)|([^}\d:][^}]*))?\}|\$\d+/g, "$1$2")}\n\`\`\`` },
              insertText: snippet.body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range,
            })),
          ],
        };
      },
    });
  }
  monaco.languages.registerInlineCompletionsProvider({ pattern: "**" }, {
    async provideInlineCompletions(model: any, position: any, context: { triggerKind: number }, token: any) {
      const source = inlineSource.current();
      if (!source) return { items: [] };
      if (context.triggerKind !== monaco.languages.InlineCompletionTriggerKind.Explicit) await new Promise((resolve) => setTimeout(resolve, restMs));
      if (token.isCancellationRequested) return { items: [] };
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      try {
        const insert = await source(decodeURIComponent(model.uri.toString().split("/").pop() ?? ""), aroundCaret(model, position), abort.signal);
        return { items: insert ? [{ insertText: insert, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] : [] };
      } catch {
        return { items: [] };
      }
    },
    disposeInlineCompletions() {},
  });
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source: unknown, resource: any, selection?: any) {
      const line = selection?.startLineNumber ?? selection?.lineNumber ?? 1;
      const column = selection?.startColumn ?? selection?.column ?? 1;
      return fileOpener.current()?.(resource.toString(), line, column) ?? false;
    },
  });
}

// An outline entry from a language server: a DocumentSymbol with its children, or a flat SymbolInformation. LSP counts
// symbol kinds from 1, Monaco from 0.
function symbolOf(monaco: any, symbol: any): any {
  const range = (r: LspRange) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
  const whole = range(symbol.range ?? symbol.location.range);
  return {
    name: String(symbol.name ?? ""), detail: String(symbol.detail ?? symbol.containerName ?? ""), kind: Math.max(0, Number(symbol.kind) - 1), tags: symbol.tags ?? [],
    range: whole, selectionRange: symbol.selectionRange ? range(symbol.selectionRange) : whole,
    children: Array.isArray(symbol.children) ? symbol.children.map((child: any) => symbolOf(monaco, child)) : [],
  };
}

// An error or warning in the open file, from any source (built-in TypeScript checks, a language server).
export interface Problem { uri: string; line: number; column: number; message: string; severity: "error" | "warning" | "info"; source: string }
const severityOf = (lsp?: number): Problem["severity"] => (lsp === 1 || lsp === undefined ? "error" : lsp === 2 ? "warning" : "info");
export const problemsOf = (uri: string, diagnostics: LspDiagnostic[]): Problem[] => diagnostics.map((d) => ({
  uri, line: d.range.start.line + 1, column: d.range.start.character + 1, message: d.message, severity: severityOf(d.severity), source: d.source ?? "",
}));

export const languages = [
  ["plaintext", "Plain text"], ["typescript", "TypeScript"], ["javascript", "JavaScript"], ["json", "JSON"], ["css", "CSS"],
  ["html", "HTML"], ["markdown", "Markdown"], ["python", "Python"], ["rust", "Rust"], ["go", "Go"], ["java", "Java"],
  ["c", "C"], ["cpp", "C++"], ["csharp", "C#"], ["yaml", "YAML"], ["shell", "Shell"], ["sql", "SQL"], ["xml", "XML"],
  ["gdscript", "GDScript"], ["gdshader", "Godot shader"], ["gdresource", "Godot scene"],
] as const;

const byExtension: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", json: "json",
  css: "css", html: "html", htm: "html", md: "markdown", py: "python", rs: "rust", go: "go", java: "java", c: "c",
  cpp: "cpp", cc: "cpp", h: "cpp", hpp: "cpp", cs: "csharp", yml: "yaml", yaml: "yaml", sh: "shell", sql: "sql", xml: "xml", svg: "xml",
  gd: "gdscript", gdshader: "gdshader", gdshaderinc: "gdshader", tscn: "gdresource", tres: "gdresource", godot: "gdresource",
};
export const languageOf = (name: string, override?: string | null) =>
  override || byExtension[name.split(".").pop()?.toLowerCase() ?? ""] || "plaintext";
let converter: CanvasRenderingContext2D | null | undefined;
// Monaco only takes hex colors; the canvas turns any CSS color (even a color-mix) into one.
function hex(value: string, fallback: string): string {
  converter ??= document.createElement("canvas").getContext("2d");
  if (!converter) return fallback;
  converter.fillStyle = "#000";
  converter.fillStyle = value || fallback;
  const result = converter.fillStyle;
  return result.startsWith("#") ? result : fallback;
}
const channel = (color: string, at: number) => Number.parseInt(color.slice(1 + at * 2, 3 + at * 2), 16);

export function themeColors() {
  const style = getComputedStyle(document.documentElement);
  const get = (name: string, fallback: string) => hex(style.getPropertyValue(name).trim(), fallback);
  const background = get("--mw-dark", "#1e1e1e");
  const light = channel(background, 0) * 0.3 + channel(background, 1) * 0.59 + channel(background, 2) * 0.11 > 140;
  const text = get("--mw-text", "#dddddd");
  const muted = get("--mw-text-muted", "#888888");
  const defaults = defaultSyntaxColors[light ? "light" : "dark"];
  const syntax = {
    ...Object.fromEntries(syntaxKeys.map((key) => [key, get(colorVariable(key), defaults[key])])),
    text, muted, danger: get("--mw-danger", "#f44747"),
  } as SyntaxColors;
  return {
    background, text, muted, disabled: get("--mw-text-disabled", "#666666"),
    accent: get("--mw-accent", "#4c8dff"), link: get("--mw-link", "#4c8dff"), success: get("--mw-success", "#3ba55d"),
    warning: get("--mw-warning", "#d9a400"), border: get("--mw-border", "#444444"), darker: get("--mw-darker", "#181818"),
    light, syntax,
  };
}

export interface RemoteSelection {
  id: number;
  name: string;
  color: string;
  anchor: number;
  head: number;
}

// Monaco's own record of it (ICodeEditorViewState).
export type EditorPlace = object;

export interface CodeEditor {
  // `uri`: where the file is in the run folder (file://...), so language servers know it; else an in-memory address.
  openModel(file: { id: number; name: string; language: string | null }, text: Y.Text, readOnly: boolean, uri?: string): void;
  // The open model's address in its canonical form, or null.
  uri(): string | null;
  // Language server diagnostics for a file; shown when it is the open one.
  setDiagnostics(uri: string, diagnostics: LspDiagnostic[]): void;
  // Problems in the open file from every source except language servers (they are kept by the caller).
  ownProblems(): Problem[];
  onProblems(listener: () => void): () => void;
  revealLine(line: number, column: number): void;
  // Opens the menu of fixes at the caret.
  quickFix(): void;
  setInline(on: boolean): void;
  // Asks for an AI suggestion at the caret at once, closing the completion list, which would hide it.
  suggestNow(): void;
  // A file edited alone (no live text): Monaco keeps the text and its own undo. `uri`: where it is, so language
  // features treat it as part of its project (a package's types read from the run folder).
  openPlain(name: string, text: string, readOnly: boolean, uri?: string): void;
  value(): string;
  onChange(listener: () => void): () => void;
  onSave(listener: () => void): void;
  // The text keeps what can be undone in it, for when it is opened again.
  closeModel(): void;
  // Whether something typed here in the open text can be undone or redone.
  hasSteps(): boolean;
  // Where the caret is and what is scrolled into view, for `restore` once the same file is open again.
  place(): EditorPlace | null;
  restore(place: EditorPlace): void;
  setLanguage(language: string): void;
  setTheme(): void;
  // Offsets in the open text; null when no file is open.
  selection(): { anchor: number; head: number } | null;
  position(): { line: number; column: number };
  // The text before and after the caret; null when no file is open.
  around(): AroundCaret | null;
  onSelection(listener: () => void): () => void;
  setRemote(selections: RemoteSelection[]): void;
  reveal(offset: number, length?: number): void;
  openFind(): void;
  focus(): void;
  layout(): void;
  dispose(): void;
}

export async function createEditor(element: HTMLElement): Promise<CodeEditor> {
  const { monaco, MonacoBinding } = await load();
  // The theme's code colors on VS Code's grammars once they have loaded; until then, and for languages without one,
  // on Monaco's own.
  let shown = "";
  const setTheme = () => {
    const c = themeColors();
    const key = JSON.stringify(c);
    if (key === shown) return;
    shown = key;
    const alpha = (color: string, value: string) => `${color}${value}`;
    const colors = {
      "editor.background": c.background, "editor.foreground": c.text, "editorLineNumber.foreground": c.disabled,
      "editorLineNumber.activeForeground": c.muted, "editorCursor.foreground": c.accent,
      "editor.selectionBackground": alpha(c.accent, "55"), "editor.inactiveSelectionBackground": alpha(c.accent, "33"),
      "editor.lineHighlightBackground": alpha(c.accent, "14"), "editorWidget.background": c.darker, "editorWidget.border": c.border,
      "editorGutter.background": c.background, "minimap.background": c.background, "editorIndentGuide.background1": alpha(c.border, "88"),
      "scrollbarSlider.background": alpha(c.muted, "33"), "scrollbarSlider.hoverBackground": alpha(c.muted, "55"),
      ...bracketColors(c.syntax),
    };
    const define = (grammarRules: { token: string; foreground: string; fontStyle?: string }[]) => {
      monaco.editor.defineTheme("makework", { base: c.light ? "vs" : "vs-dark", inherit: true, colors, rules: [...roleRules(c.syntax), ...grammarRules] });
      monaco.editor.setTheme("makework");
    };
    if (syntaxReady !== undefined) return define(syntaxReady?.theme(c.light, c.syntax, colors) ?? []);
    define([]);
    void syntaxOf(monaco).then((highlighter) => highlighter && key === shown && define(highlighter.theme(c.light, c.syntax, colors)));
  };
  setTheme();
  const root = document.documentElement;
  const themeWatch = new MutationObserver(setTheme);
  themeWatch.observe(root, { attributes: true, attributeFilter: ["style", "data-theme", "class"] });
  const quiet = () => getComputedStyle(root).getPropertyValue("--mw-duration").trim().startsWith("0");
  // Suggestions, hovers and other popups go into the page itself: under the view's slide-in transform their fixed
  // positions would be offset.
  const overflow = document.createElement("div");
  overflow.className = "monaco-editor code-overflow";
  document.body.append(overflow);
  // With fixed overflow widgets the context menu goes into the editor's container, which needs the theme's colors.
  element.classList.add("monaco-component");
  const editor = monaco.editor.create(element, {
    overflowWidgetsDomNode: overflow,
    automaticLayout: true, theme: "makework", minimap: { enabled: true }, scrollBeyondLastLine: false, padding: { top: 8 },
    fontFamily: getComputedStyle(root).getPropertyValue("--mw-font-code"), smoothScrolling: !quiet(), cursorSmoothCaretAnimation: quiet() ? "off" : "on",
    fixedOverflowWidgets: true, fontLigatures: true, inlineSuggest: { enabled: false },
    "semanticHighlighting.enabled": true, bracketPairColorization: { enabled: true },
  });
  keepHoverBox(editor, overflow);
  let model: any;
  let binding: { destroy(): void } | undefined;
  let undo: Y.UndoManager | undefined;
  let text: Y.Text | undefined;
  let remote: string[] = [];
  const styles = document.createElement("style");
  document.head.append(styles);
  const css = (value: string) => value.replace(/["\\\n]/g, "");
  const colorOf = (value: string) => value || "var(--mw-text-muted)";

  editor.addAction({ id: "makework-yjs-undo", label: "Undo", keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ], run: () => (undo ? undo.undo() : editor.trigger("makework", "undo", null)) });
  editor.addAction({
    id: "makework-yjs-redo", label: "Redo",
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ],
    run: () => (undo ? undo.redo() : editor.trigger("makework", "redo", null)),
  });

  // Monaco hides a suggestion behind the open completion list and stops asking for it when the list closes, until the
  // next key. So it is asked for again then, unless typing goes on or the caret was moved away.
  let inline = false, moved = false;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const askInline = () => editor.trigger("makework", "editor.action.inlineSuggest.trigger", {});
  editor.onDidChangeModelContent(() => {
    moved = false;
    clearTimeout(rest);
  });
  editor.onDidChangeCursorPosition((event: any) => {
    if (event.reason === monaco.editor.CursorChangeReason.Explicit) moved = true;
  });
  // Not in Monaco's typings: its completion list, made when it first opens.
  const lists = editor.getContribution("editor.contrib.suggestController") as any;
  const listOpened = lists?.model?.onDidTrigger?.(() => {
    listOpened.dispose();
    lists.widget.value.onDidHide(() => {
      clearTimeout(rest);
      if (inline) rest = setTimeout(() => !moved && editor.hasTextFocus() && askInline(), restMs);
    });
  });

  const serverCame = serversChanged?.event(() => {
    if (!model || !serverOf(model) || !editor.hasTextFocus() || unanswered !== placeOf(model, editor.getPosition())) return;
    unanswered = "";
    editor.trigger("makework", "editor.action.triggerSuggest", { auto: true });
  });

  undoSteps.set(editor, () => undo?.stopCapturing());
  registerArrow(monaco, editor, async (on, position) => {
    const server = serverOf(on);
    return server ? itemsOf(await completionsAt(server, on, position, { triggerKind: 2, triggerCharacter: "." })) : [];
  }, () => undo?.stopCapturing());
  const closeModel = () => {
    clearTimeout(rest);
    if (model) reported.delete(model.uri.toString());
    // What is typed when the text is open again is a step of its own.
    undo?.stopCapturing(); undo = undefined;
    binding?.destroy(); binding = undefined;
    remote = editor.deltaDecorations(remote, []);
    editor.setModel(null);
    model?.dispose(); model = undefined;
    text = undefined;
  };
  const openModel: CodeEditor["openModel"] = (file, ytext, readOnly, uri) => {
    closeModel();
    text = ytext;
    const address = uri ? monaco.Uri.parse(uri) : monaco.Uri.parse(`inmemory://makework/${file.id}/${encodeURIComponent(file.name)}`);
    monaco.editor.getModel(address)?.dispose();
    model = monaco.editor.createModel(ytext.toString(), languageOf(file.name, file.language), address);
    useGrammar(monaco, model.getLanguageId());
    editor.setModel(model);
    editor.updateOptions({ readOnly });
    binding = new MonacoBinding(ytext, model, new Set([editor]), null);
    undo = undoOf(ytext, MonacoBinding);
  };
  const openPlain: CodeEditor["openPlain"] = (name, value, readOnly, uri) => {
    closeModel();
    const address = uri ? monaco.Uri.parse(uri) : monaco.Uri.parse(`inmemory://makework/plain/${Date.now()}/${encodeURIComponent(name)}`);
    if (uri) monaco.editor.getModel(address)?.dispose();
    model = monaco.editor.createModel(value, languageOf(name), address);
    useGrammar(monaco, model.getLanguageId());
    editor.setModel(model);
    editor.updateOptions({ readOnly });
  };
  const offsetOf = (point: any) => model.getOffsetAt(point);
  const markerSeverity = (severity: number): Problem["severity"] =>
    severity === monaco.MarkerSeverity.Error ? "error" : severity === monaco.MarkerSeverity.Warning ? "warning" : "info";
  return {
    openModel, openPlain, closeModel, setTheme,
    hasSteps: () => !!undo && (undo.canUndo() || undo.canRedo()),
    place: () => (model ? editor.saveViewState() : null),
    restore: (place) => editor.restoreViewState(place),
    uri: () => model?.uri.toString() ?? null,
    setDiagnostics(uri, diagnostics) {
      const target = monaco.editor.getModel(monaco.Uri.parse(uri));
      if (!target) return;
      reported.set(target.uri.toString(), diagnostics);
      monaco.editor.setModelMarkers(target, "lsp", diagnostics.map((d) => ({
        startLineNumber: d.range.start.line + 1, startColumn: d.range.start.character + 1,
        endLineNumber: d.range.end.line + 1, endColumn: d.range.end.character + 1, message: d.message, source: d.source,
        severity: d.severity === 2 ? monaco.MarkerSeverity.Warning : d.severity === 3 ? monaco.MarkerSeverity.Info
          : d.severity === 4 ? monaco.MarkerSeverity.Hint : monaco.MarkerSeverity.Error,
        relatedInformation: d.relatedInformation?.map(({ location, message }) => ({
          resource: monaco.Uri.parse(location.uri), message, startLineNumber: location.range.start.line + 1, startColumn: location.range.start.character + 1,
          endLineNumber: location.range.end.line + 1, endColumn: location.range.end.character + 1,
        })),
      })));
    },
    ownProblems() {
      if (!model) return [];
      return monaco.editor.getModelMarkers({ resource: model.uri }).filter((m: any) => m.owner !== "lsp" && m.severity !== monaco.MarkerSeverity.Hint)
        .map((m: any) => ({ uri: model.uri.toString(), line: m.startLineNumber, column: m.startColumn, message: m.message, severity: markerSeverity(m.severity), source: m.source ?? m.owner }));
    },
    onProblems(listener) {
      const subscription = monaco.editor.onDidChangeMarkers(listener);
      return () => subscription.dispose();
    },
    revealLine(line, column) {
      if (!model) return;
      editor.setPosition({ lineNumber: line, column });
      editor.revealPositionInCenter({ lineNumber: line, column });
      editor.focus();
    },
    quickFix() {
      editor.focus();
      editor.trigger("makework", "editor.action.quickFix", null);
    },
    setInline(on) {
      inline = on;
      editor.updateOptions({ inlineSuggest: { enabled: on } });
    },
    suggestNow() {
      editor.focus();
      editor.trigger("makework", "hideSuggestWidget", {});
      clearTimeout(rest);
      askInline();
    },
    value: () => model?.getValue() ?? "",
    onChange(listener) {
      const subscription = editor.onDidChangeModelContent(listener);
      return () => subscription.dispose();
    },
    onSave(listener) {
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, listener);
    },
    setLanguage(language) {
      if (!model) return;
      monaco.editor.setModelLanguage(model, language);
      useGrammar(monaco, language);
    },
    selection() {
      const selection = editor.getSelection();
      if (!model || !selection) return null;
      return { anchor: model.getOffsetAt({ lineNumber: selection.selectionStartLineNumber, column: selection.selectionStartColumn }), head: offsetOf(selection.getPosition()) };
    },
    position() {
      const point = editor.getPosition();
      return { line: point?.lineNumber ?? 1, column: point?.column ?? 1 };
    },
    around() {
      const at = editor.getPosition();
      return model && at ? aroundCaret(model, at) : null;
    },
    onSelection(listener) {
      const subscription = editor.onDidChangeCursorSelection(listener);
      return () => subscription.dispose();
    },
    setRemote(selections) {
      if (!model || !text) return;
      const rules: string[] = [];
      const decorations = selections.flatMap((who) => {
        const last = model.getValueLength();
        const anchor = Math.min(who.anchor, last), head = Math.min(who.head, last);
        const from = model.getPositionAt(Math.min(anchor, head)), to = model.getPositionAt(Math.max(anchor, head));
        const at = model.getPositionAt(head);
        const color = colorOf(who.color);
        rules.push(
          `.code-remote-${who.id} { background: color-mix(in srgb, ${color} 30%, transparent); }`,
          `.code-caret-${who.id} { border-left: 2px solid ${color}; margin-left: -1px; }`,
          `.code-caret-${who.id}::after { content: "${css(who.name)}"; position: absolute; top: -1.2em; left: -2px; padding: 0 4px; font-size: .75em; line-height: 1.3; white-space: nowrap; pointer-events: none; background: ${color}; color: var(--mw-accent-text, #fff); }`,
        );
        const result: any[] = [{ range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), options: { afterContentClassName: `code-caret-${who.id}`, stickiness: 1 } }];
        if (anchor !== head) result.unshift({ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), options: { className: `code-remote-${who.id}`, stickiness: 1 } });
        return result;
      });
      styles.textContent = rules.join("\n");
      remote = editor.deltaDecorations(remote, decorations);
    },
    reveal(offset, length = 0) {
      if (!model) return;
      const from = model.getPositionAt(offset), to = model.getPositionAt(offset + length);
      const range = new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
      editor.setSelection(range);
      editor.revealRangeInCenter(range);
      editor.focus();
    },
    openFind: () => editor.getAction("actions.find")?.run(),
    focus: () => editor.focus(),
    layout: () => editor.layout(),
    dispose() {
      themeWatch.disconnect();
      serverCame?.dispose();
      closeModel();
      styles.remove();
      editor.dispose();
      overflow.remove();
    },
  };
}
