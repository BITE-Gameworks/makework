// A small Language Server Protocol client: the server runs in the desktop process (electron/codeTools.js) in the
// channel's run folder; this side keeps documents in step and asks for completion, hover, signatures, definitions and fixes.
import { desktop } from "../../../core/desktop";
import type { ManualDownload } from "../../../core/desktopTypes";
import type { CompileCommand } from "./clangd";
import { globMatcher } from "./glob";
import { trimEnd } from "../../../core/text";

export interface LspPosition { line: number; character: number }
export interface LspRange { start: LspPosition; end: LspPosition }
export interface LspLocation { uri: string; range: LspRange }
// Sent back as it came when its fixes are asked for: servers find their own (`data`).
export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
  relatedInformation?: { location: LspLocation; message: string }[];
  data?: unknown;
}
export interface LspTextEdit { range: LspRange; newText: string }
export interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: { textDocument: { uri: string; version?: number | null }; edits: LspTextEdit[] }[];
}
export interface LspCommand { title?: string; command: string; arguments?: unknown[] }

export interface SemanticLegend { tokenTypes: string[]; tokenModifiers: string[] }

// The semantic token types and modifiers of LSP 3.17, which servers color code with (as VS Code does).
const semanticTokenTypes = [
  "namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember",
  "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "decorator", "label",
];
const semanticTokenModifiers = ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"];

// The legend a server's semantic tokens use, when it can send a whole file's.
export function semanticLegendOf(capabilities: unknown): SemanticLegend | null {
  const provider = (capabilities as { semanticTokensProvider?: { legend?: Partial<SemanticLegend>; full?: unknown } } | undefined)?.semanticTokensProvider;
  const legend = provider?.legend;
  if (!provider?.full || !Array.isArray(legend?.tokenTypes)) return null;
  return { tokenTypes: legend.tokenTypes.map(String), tokenModifiers: Array.isArray(legend.tokenModifiers) ? legend.tokenModifiers.map(String) : [] };
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
type Listener = (event: { text?: string; exit?: number | null; errors?: string }) => void;

// Whether two folders are the same, or one is inside the other: a project can be a part of the open folder. Windows
// writes a drive's letter either way.
function oneInTheOther(a: string, b: string): boolean {
  const [one, other] = [a, b].map((folder) => `${trimEnd(folder.replaceAll("\\", "/"), "/")}/`.toLowerCase());
  return one.startsWith(other) || other.startsWith(one);
}

const listeners = new Map<number, Listener>();
let unsubscribe: (() => void) | undefined;
function listen(id: number, listener: Listener) {
  unsubscribe ??= desktop?.code?.onServer((serverId, event) => listeners.get(serverId)?.(event));
  listeners.set(id, listener);
  return () => listeners.delete(id);
}

// A file in the run folder that changed, came or went: its path in the folder, in segments.
export interface FileChange { path: string[]; type: "created" | "changed" | "deleted" }

// What the server is busy with (LSP work done progress), as it says it.
export interface LspProgress { title: string; message?: string; percentage?: number }

export interface LspSession {
  open(uri: string, languageId: string, text: string): void;
  change(uri: string, text: string): void;
  close(uri: string): void;
  request<T>(method: string, params: unknown): Promise<T>;
  // False once the server stopped; the editor's own keywords and snippets come back then.
  running(): boolean;
  // The program that runs it.
  program: string;
  // Trigger characters for completion, from the server's capabilities.
  triggers: string[];
  // Those for signatures (textDocument/signatureHelp); null when it has none.
  signatureTriggers: string[] | null;
  // How to read its semantic tokens (textDocument/semanticTokens/full); null when it sends none.
  semanticLegend: SemanticLegend | null;
  // Changes in the run folder, passed on for the files the server watches.
  filesChanged(changes: FileChange[]): void;
  // Its settings changed: it asks for them again (workspace/configuration).
  settingsChanged(): void;
  // It offers fixes (textDocument/codeAction).
  fixes: boolean;
  // Runs a command of the server's and gives the edits it asked for meanwhile. Edits it asks for at any other time are
  // refused: a server changes files only for a fix someone picked.
  command(command: LspCommand): Promise<LspWorkspaceEdit[]>;
  // A file was written to the run folder. Servers check again what they only read from disk (clangd its headers,
  // rust-analyzer what cargo says).
  saved(uri: string): void;
  // clangd's: the system it checks for when that isn't the computer's usual one, what the app can download when the
  // standard library is missing (desktopTypes.ts), and how to compile a file, which it follows at once.
  target?: string;
  library: { from: string; c: boolean; removed?: boolean } | null;
  compileWith(command: CompileCommand): void;
  stop(): void;
}

const changeTypes = { created: 1, changed: 2, deleted: 3 } as const;
// A watcher's `kind`: which of created, changed and deleted it wants, as bits.
const kindBits = { created: 1, changed: 2, deleted: 4 } as const;
type Watcher = { match: (path: string) => boolean; kind: number };

function watcherOf(watcher: { globPattern?: unknown; kind?: number }): Watcher | null {
  const glob = watcher.globPattern as string | { baseUri?: string | { uri?: string }; pattern?: string } | undefined;
  const kind = typeof watcher.kind === "number" ? watcher.kind : 7;
  if (typeof glob === "string") return { match: globMatcher(glob), kind };
  if (!glob?.pattern) return null;
  const base = typeof glob.baseUri === "string" ? glob.baseUri : glob.baseUri?.uri;
  const match = globMatcher(glob.pattern);
  const from = base ? pathOfUri(base) : "";
  return { match: (path) => (!from ? match(path) : path.startsWith(`${from}/`) && match(path.slice(from.length + 1))), kind };
}

// A file:// address as a path with forward slashes.
function pathOfUri(uri: string) {
  const path = decodeURIComponent(uri.replace(/^file:\/\//, ""));
  return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
}

export async function startLsp(options: {
  serverId: string; workspaceId: string; channelId: number; folder: string; override?: string;
  onDiagnostics(uri: string, diagnostics: LspDiagnostic[]): void;
  onExit(message: string): void;
  // Its answer to workspace/configuration for a section (python, rust-analyzer); null keeps the server's defaults.
  settings?(section: string | undefined): unknown;
  // What it is busy with, null once it isn't; and what it last told the user (window/showMessage).
  onProgress?(progress: LspProgress | null): void;
  onMessage?(message: string): void;
}): Promise<LspSession | { missing: string[]; install: string | null; manual: ManualDownload | null }> {
  const bridge = desktop!.code!;
  const started = await bridge.startServer(options.serverId, options.workspaceId, options.channelId, options.override);
  if (!started.ok) return { missing: started.missing, install: started.install, manual: started.manual };
  const id = started.id;
  let next = 1;
  let stopped = false;
  // Stopped on purpose: its exit isn't news.
  let stopping = false;
  const pending = new Map<number, Pending>();
  const versions = new Map<string, number>();
  // The project a running program has open instead of this folder.
  let otherProject = "";
  // The open files' texts, for a server that wants them again when they are saved.
  const texts = new Map<string, string>();
  const watchers = new Map<string, Watcher[]>();
  const progress = new Map<string | number, LspProgress>();
  // The edits of the command that runs, null while none does.
  let asked: LspWorkspaceEdit[] | null = null;
  let commands: Promise<unknown> = Promise.resolve();
  const showProgress = () => options.onProgress?.([...progress.values()].at(-1) ?? null);
  const send = (message: object) => !stopped && bridge.sendServer(id, JSON.stringify({ jsonrpc: "2.0", ...message }));
  const reply = (requestId: unknown, result: unknown) => send({ id: requestId, result });
  const settingsFor = (section: string | undefined) => {
    const [linked, own] = [started.settings?.[section ?? ""], options.settings?.(section) ?? null];
    return linked ? { ...linked, ...(own as object | null) } : own;
  };

  const stopListening = listen(id, (event) => {
    if (event.exit !== undefined) {
      stopped = true;
      stopListening();
      pending.forEach((p) => p.reject(new Error("The language server stopped.")));
      pending.clear();
      if (stopping) return;
      const last = event.errors?.trim().split("\n").at(-1);
      options.onExit(last ? `The language server stopped: ${last}` : "The language server stopped.");
      return;
    }
    let message: { id?: number | string; method?: string; params?: any; result?: unknown; error?: { message: string } };
    try {
      message = JSON.parse(event.text ?? "");
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      // Requests from the server: answer what a plain editor can.
      if (message.method === "workspace/configuration") {
        reply(message.id, (message.params?.items ?? []).map((item: { section?: string }) => settingsFor(item?.section)));
      } else if (message.method === "workspace/workspaceFolders") reply(message.id, [{ uri: fileUri(options.folder), name: "project" }]);
      else if (message.method === "client/registerCapability") {
        for (const registration of message.params?.registrations ?? []) {
          if (registration?.method !== "workspace/didChangeWatchedFiles") continue;
          const list = (registration.registerOptions?.watchers ?? []).map(watcherOf).filter((watcher: Watcher | null): watcher is Watcher => !!watcher);
          watchers.set(String(registration.id), list);
        }
        reply(message.id, null);
      } else if (message.method === "client/unregisterCapability") {
        for (const registration of message.params?.unregisterations ?? message.params?.unregistrations ?? []) watchers.delete(String(registration?.id));
        reply(message.id, null);
      } else if (message.method === "workspace/applyEdit") {
        if (message.params?.edit) asked?.push(message.params.edit);
        reply(message.id, asked ? { applied: true } : { applied: false, failureReason: "Files change only for a fix picked in the editor." });
      } else reply(message.id, null);
    } else if (message.method === "$/progress") {
      const token = message.params?.token;
      const value = message.params?.value ?? {};
      if (value.kind === "begin") progress.set(token, { title: String(value.title ?? ""), message: value.message, percentage: value.percentage });
      else if (value.kind === "report" && progress.has(token)) progress.set(token, { ...progress.get(token)!, message: value.message, percentage: value.percentage });
      else if (value.kind === "end") progress.delete(token);
      showProgress();
    } else if (message.method === "window/showMessage") {
      if (typeof message.params?.message === "string") options.onMessage?.(message.params.message);
    } else if (message.method === "gdscript_client/changeWorkspace") {
      // Godot says so before it answers "initialize", when this isn't its project's folder.
      const project = String(message.params?.path ?? "");
      if (project && !oneInTheOther(project, options.folder)) otherProject = project;
    } else if (message.method === "textDocument/publishDiagnostics") {
      options.onDiagnostics(String(message.params?.uri ?? ""), message.params?.diagnostics ?? []);
    } else if (typeof message.id === "number") {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiting?.reject(new Error(message.error.message));
      else waiting?.resolve(message.result);
    }
  });

  const request = <T>(method: string, params: unknown) => new Promise<T>((resolve, reject) => {
    if (stopped) return reject(new Error("The language server stopped."));
    const requestId = next++;
    pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject });
    send({ id: requestId, method, params });
  });
  const notify = (method: string, params: unknown) => send({ method, params });

  const root = fileUri(options.folder);
  const init = await request<{ capabilities?: { completionProvider?: { triggerCharacters?: string[] }; signatureHelpProvider?: { triggerCharacters?: string[] }; semanticTokensProvider?: unknown; codeActionProvider?: unknown; textDocumentSync?: number | { save?: boolean | { includeText?: boolean } } } }>("initialize", {
    processId: null, rootUri: root, rootPath: options.folder, workspaceFolders: [{ uri: root, name: "project" }],
    clientInfo: { name: "MakeWork" },
    ...(started.target ? { initializationOptions: { fallbackFlags: [`--target=${started.target}`] } } : {}),
    capabilities: {
      textDocument: {
        synchronization: { dynamicRegistration: false, didSave: true },
        completion: {
          completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"] }, contextSupport: true,
          // clangd's own: suggestions may replace the "." before them with "->" (cppArrow.ts).
          editsNearCursor: true,
        },
        signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true } }, contextSupport: true },
        hover: { contentFormat: ["markdown", "plaintext"] },
        definition: {},
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        publishDiagnostics: { relatedInformation: true, dataSupport: true },
        codeAction: {
          codeActionLiteralSupport: { codeActionKind: { valueSet: ["", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source"] } },
          isPreferredSupport: true, disabledSupport: true, dataSupport: true, resolveSupport: { properties: ["edit"] },
        },
        semanticTokens: {
          requests: { full: true }, tokenTypes: semanticTokenTypes, tokenModifiers: semanticTokenModifiers, formats: ["relative"],
          overlappingTokenSupport: false, multilineTokenSupport: false,
        },
      },
      workspace: {
        configuration: true, workspaceFolders: true, didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
        // No resource operations: a fix changes files that are there.
        applyEdit: true, workspaceEdit: { documentChanges: true, resourceOperations: [] },
      },
      window: { workDoneProgress: true, showMessage: {} },
    },
  });
  if (otherProject) {
    stopping = true;
    bridge.stopServer(id);
    throw new Error(`${started.command} has another project open (${otherProject}).`);
  }
  notify("initialized", {});
  // Java's server doesn't ask for settings. It keeps its project between starts and goes through its libraries again only
  // when the setting changes, so it isn't given at the start.
  if (options.serverId === "java" && started.settings) notify("workspace/didChangeConfiguration", { settings: started.settings });
  const sync = init?.capabilities?.textDocumentSync;
  const save = typeof sync === "object" ? sync.save : undefined;
  const wantsText = typeof save === "object" && !!save.includeText;

  return {
    triggers: init?.capabilities?.completionProvider?.triggerCharacters ?? [],
    signatureTriggers: init?.capabilities?.signatureHelpProvider ? init.capabilities.signatureHelpProvider.triggerCharacters ?? [] : null,
    semanticLegend: semanticLegendOf(init?.capabilities),
    program: started.command,
    request,
    running: () => !stopped,
    open(uri, languageId, text) {
      versions.set(uri, 1);
      if (wantsText) texts.set(uri, text);
      notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
    },
    change(uri, text) {
      const version = (versions.get(uri) ?? 1) + 1;
      versions.set(uri, version);
      if (wantsText) texts.set(uri, text);
      notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    },
    close(uri) {
      versions.delete(uri);
      texts.delete(uri);
      notify("textDocument/didClose", { textDocument: { uri } });
    },
    filesChanged(changes) {
      const base = options.folder.replaceAll("\\", "/");
      const all = [...watchers.values()].flat();
      const heard = changes.filter((change) => {
        const path = `${base}/${change.path.join("/")}`;
        return all.some((watcher) => (watcher.kind & kindBits[change.type]) !== 0 && watcher.match(path));
      });
      if (heard.length) notify("workspace/didChangeWatchedFiles", { changes: heard.map((change) => ({ uri: fileUri(`${base}/${change.path.join("/")}`), type: changeTypes[change.type] })) });
    },
    settingsChanged: () => notify("workspace/didChangeConfiguration", { settings: null }),
    fixes: !!init?.capabilities?.codeActionProvider,
    command(command) {
      const run = commands.catch(() => {}).then(async () => {
        const edits: LspWorkspaceEdit[] = [];
        asked = edits;
        try {
          await request("workspace/executeCommand", { command: command.command, arguments: command.arguments ?? [] });
        } finally {
          asked = null;
        }
        return edits;
      });
      commands = run;
      return run;
    },
    saved: (uri) => notify("textDocument/didSave", { textDocument: { uri }, ...(texts.has(uri) && { text: texts.get(uri) }) }),
    target: started.target,
    library: started.library ?? null,
    compileWith: ({ file, ...command }) => notify("workspace/didChangeConfiguration", { settings: { compilationDatabaseChanges: { [file]: command } } }),
    stop() {
      if (stopped || stopping) return;
      stopping = true;
      void request("shutdown", null).catch(() => {}).finally(() => {
        notify("exit", null);
        stopped = true;
        bridge.stopServer(id);
      });
    },
  };
}

// The same file seen from the editor and from a language server: their file:// addresses can differ in encoding and case.
export const uriKey = (uri: string) => decodeURIComponent(uri.replace(/^file:\/+/, "")).replaceAll("\\", "/").toLowerCase();

// file:// address of a local path, the way language servers write them (percent-encoded, forward slashes).
export function fileUri(path: string): string {
  const slashed = path.replaceAll("\\", "/");
  const absolute = slashed.startsWith("/") ? slashed : `/${slashed}`;
  return `file://${absolute.split("/").map((part, i) => (i === 1 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/")}`;
}
