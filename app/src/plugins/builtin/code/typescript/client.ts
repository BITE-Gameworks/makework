// The page's side of the code view's TypeScript (worker.ts): it starts the workers Monaco asks for, serves their reads
// from the code views' files, and gives Monaco what VS Code's TypeScript extension gives VS Code where Monaco's own
// adapters differ: errors ("ts" errors, kept on screen while they are checked again), definitions and references in
// other files, quick fixes that change other files, VS Code's outline, and semantic tokens.
import { offsetAt, type CodeFix, type FixSource } from "../fixes";
import { semanticKinds, semanticTokensFor } from "../syntax";
import { typeScriptLegend } from "./legend";
import { canonical, dirOf, libRoot, type Entry, type Loaded } from "./projects";
import type { Diagnostic, Fix, FixedFile, MessageChain, NavigationNode, PageMessage, Place, WorkerMessage } from "./protocol";
import ProjectWorker from "./worker?worker";

// How a code view reads its channel's files: paths are segments below its folder, and results come back keyed by
// them joined with "/" (the folder itself is "").
export interface ProjectFiles {
  load(request: { list: string[][]; deep: string[][]; read: string[][] }): Promise<{ lists: Record<string, Entry[] | null>; files: Record<string, string | null> }>;
}

interface Project {
  root: string;
  files: ProjectFiles;
  // Language features turned off for it.
  off: boolean;
  // What the workers read from it, as file names: a change to one of these, or in one of these folders, counts.
  served: Set<string>;
}
const projects = new Map<string, Project>();
const channels = new Set<BroadcastChannel>();
let paused = false;
const refreshers = new Set<() => void>();
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

const state = (): PageMessage => ({
  type: "state", roots: [...projects.keys()], off: [...projects.values()].filter((project) => project.off).map((project) => project.root), paused,
});
// Nothing to answer for: the workers stop (Monaco's worker manager ends them when its defaults change), and the next
// question starts one that loads no TypeScript while nothing is on.
let stopped = false;
function stopWhenUnused() {
  const unused = paused || ![...projects.values()].some((project) => !project.off);
  if (unused === stopped) return;
  stopped = unused;
  if (!unused || !monacoOf) return;
  for (const defaults of [monacoOf.typescript.typescriptDefaults, monacoOf.typescript.javascriptDefaults]) defaults.setDiagnosticsOptions(defaults.getDiagnosticsOptions());
}
const changeState = () => {
  broadcast(state());
  stopWhenUnused();
  refreshSoon();
};
const broadcast = (message: PageMessage) => {
  for (const channel of channels) channel.postMessage(message);
};
const refreshSoon = () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refreshers.forEach((refresh) => refresh()), 300);
};

let monacoOf: any;
// A folder address as the file names of its models have it (Monaco writes a Windows drive in lower case).
const rootName = (root: string) => canonical(monacoOf ? monacoOf.Uri.parse(root).toString() : root);

// A code view's folder, as a model address (`file:///...`): its files are read through `files`. Returns the removal.
export function addProject(root: string, files: ProjectFiles, off = false): () => void {
  const key = rootName(root);
  const project = { root: key, files, off, served: new Set<string>() };
  projects.set(key, project);
  changeState();
  return () => {
    if (projects.get(key) !== project) return;
    projects.delete(key);
    changeState();
  };
}

// Language features turned on or off for a code view's folder.
export function setProjectOff(root: string, off: boolean) {
  const project = projects.get(rootName(root));
  if (!project || project.off === off) return;
  project.off = off;
  changeState();
}

// Files under a code view's folder that changed, came or went (paths in segments).
export function projectFilesChanged(root: string, paths: string[][]) {
  const project = projects.get(rootName(root));
  if (!project) return;
  const names = paths.map((segments) => (segments.length ? `${project.root}/${segments.join("/")}` : project.root));
  const read = names.filter((name) => project.served.has(name) || project.served.has(dirOf(name)));
  if (!read.length) return;
  for (const name of read) project.served.delete(name);
  broadcast({ type: "changed", fileNames: read });
  refreshSoon();
}

// Everything read under a code view's folder is read again (its run folder was written while nobody watched it).
export function reloadProject(root: string) {
  const project = projects.get(rootName(root));
  if (!project) return;
  project.served.clear();
  broadcast({ type: "changed", fileNames: [project.root], below: true });
  refreshSoon();
}

// Language features off, or stopped while idle: workers drop what they read and answer nothing; errors go away.
export function setTypeScriptPaused(on: boolean) {
  if (paused === on) return;
  paused = on;
  changeState();
}

// How long a question waits for Monaco to set its TypeScript up, in ms.
const setUpWait = 10_000;

// The worker for a language's files. Monaco sets each language up once its first file opens, and may ask the providers
// below before it has: until then it refuses with "... not registered!", so this waits.
async function workerFor(language: "typescript" | "javascript", ...uris: unknown[]): Promise<any> {
  const started = Date.now();
  for (;;) {
    try {
      const get = await (language === "javascript" ? monacoOf.typescript.getJavaScriptWorker() : monacoOf.typescript.getTypeScriptWorker());
      return await get(...uris);
    } catch (e) {
      if (!String(e).includes("not registered") || Date.now() - started > setUpWait) throw e instanceof Error ? e : new Error(String(e));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

// The text of one of TypeScript's own libraries (typescript:///lib/...), as the worker reads it.
export async function libraryText(uri: string): Promise<string | null> {
  const name = canonical(uri);
  if (!monacoOf || !name.startsWith(`${libRoot}/`)) return null;
  const worker: { libraryText(fileName: string): Promise<string | null> } = await workerFor("typescript");
  return worker.libraryText(name);
}

export function createTypeScriptWorker(label: string): Worker {
  // Every page of this origin hears a BroadcastChannel, so its name is unique.
  const name = `makework-typescript-${crypto.randomUUID()}:${label}`;
  const channel = new BroadcastChannel(name);
  channels.add(channel);
  channel.onmessage = (event: MessageEvent<WorkerMessage>) => void answer(channel, event.data);
  const worker = new ProjectWorker({ name });
  const terminate = worker.terminate.bind(worker);
  worker.terminate = () => {
    channels.delete(channel);
    channel.close();
    terminate();
  };
  return worker;
}

async function answer(channel: BroadcastChannel, message: WorkerMessage) {
  if (message.type === "hello") return channel.postMessage(state());
  if (message.type !== "load") return;
  const result: Loaded = { lists: {}, files: {} };
  const requests = new Map<Project, { list: string[][]; deep: string[][]; read: string[][] }>();
  const add = (kind: "list" | "deep" | "read", name: string) => {
    const project = [...projects.values()].find((each) => name === each.root || name.startsWith(`${each.root}/`));
    if (!project) {
      if (kind === "read") result.files[name] = null;
      else result.lists[name] = null;
      return;
    }
    const request = requests.get(project) ?? { list: [], deep: [], read: [] };
    requests.set(project, request);
    request[kind].push(name === project.root ? [] : name.slice(project.root.length + 1).split("/"));
    project.served.add(name);
  };
  for (const name of message.list) add("list", name);
  for (const name of message.deep) add("deep", name);
  for (const name of message.read) add("read", name);
  await Promise.all([...requests].map(async ([project, request]) => {
    const loaded = await project.files.load(request).catch((e) => {
      console.warn("TypeScript: files didn't load:", e);
      return { lists: {}, files: {} } as Loaded;
    });
    const nameOf = (key: string) => (key ? `${project.root}/${key}` : project.root);
    for (const [key, entries] of Object.entries(loaded.lists)) {
      result.lists[nameOf(key)] = entries;
      project.served.add(nameOf(key));
    }
    for (const [key, text] of Object.entries(loaded.files)) result.files[nameOf(key)] = text;
  }));
  channel.postMessage({ type: "loaded", id: message.id, ...result } satisfies PageMessage);
}

// --- Monaco

// The page's own calls into a worker (Monaco proxies every method of the worker's object).
interface WorkerCalls {
  diagnostics(fileName: string): Promise<Diagnostic[]>;
  definitions(fileName: string, position: number): Promise<Place[]>;
  references(fileName: string, position: number, includeDeclaration: boolean): Promise<Place[]>;
  codeFixes(fileName: string, start: number, end: number, errorCodes: number[], format: object): Promise<Fix[]>;
  allFixed(fileName: string, fixId: string, format: object): Promise<FixedFile[] | null>;
  navigationTree(fileName: string): Promise<NavigationNode | null>;
  semanticTokens(fileName: string): Promise<number[] | null>;
}

const languages = ["typescript", "javascript"];
// The source VS Code shows with TypeScript's errors.
const source = "ts";
const owner = "makework-typescript";

// TypeScript's ts.DiagnosticCategory: Warning, Error, Suggestion, Message.
const severityOf = (monaco: any, category: number) => [monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Hint, monaco.MarkerSeverity.Info][category] ?? monaco.MarkerSeverity.Error;

function flatten(text: string | MessageChain, indent = 0): string {
  if (typeof text === "string") return text;
  return `${indent ? `\n${"  ".repeat(indent)}` : ""}${text.messageText}${(text.next ?? []).map((next) => flatten(next, indent + 1)).join("")}`;
}

// A file name as a Monaco address; names keep characters an address would read as a query or fragment.
export function uriOf(monaco: any, fileName: string) {
  const match = /^([a-z][\w+.-]*):\/\/([^/]*)(.*)$/i.exec(fileName);
  return match ? monaco.Uri.from({ scheme: match[1], authority: match[2], path: match[3] || "/" }) : monaco.Uri.parse(fileName);
}

// VS Code's outline of a TypeScript file (its documentSymbol.ts): imports left out, kinds as it maps them.
const symbolKinds: Record<string, string> = {
  module: "Module", class: "Class", enum: "Enum", interface: "Interface", method: "Method", property: "Property",
  getter: "Property", setter: "Property", var: "Variable", const: "Variable", let: "Variable", "local var": "Variable",
  function: "Function", "local function": "Function", construct: "Constructor", constructor: "Constructor",
};
const included = (node: NavigationNode) => node.kind !== "alias" && !!node.text && node.text !== "<function>" && node.text !== "<class>";

export function outlineOf(monaco: any, tree: NavigationNode | null): any[] {
  const range = (span: NavigationNode["spans"][number]) => new monaco.Range(span.start.line + 1, span.start.character + 1, span.end.line + 1, span.end.character + 1);
  const convert = (output: any[], node: NavigationNode): boolean => {
    let include = included(node);
    if (!include && !node.childItems?.length) return false;
    const children = new Set(node.childItems ?? []);
    for (const span of node.spans) {
      const whole = range(span);
      const name = node.nameSpan ? range(node.nameSpan) : whole;
      const label = node.kind === "getter" ? `(get) ${node.text}` : node.kind === "setter" ? `(set) ${node.text}` : node.text;
      const symbol = {
        name: label, detail: "", kind: monaco.languages.SymbolKind[symbolKinds[node.kind] ?? "Variable"], range: whole,
        selectionRange: whole.containsRange(name) ? name : whole, tags: node.kindModifiers.split(/,|\s+/).includes("deprecated") ? [1] : [],
        children: [] as any[],
      };
      for (const child of children) {
        if (!child.spans.some((each) => monaco.Range.areIntersectingOrTouching(whole, range(each)))) continue;
        include = convert(symbol.children, child) || include;
        children.delete(child);
      }
      if (include) output.push(symbol);
    }
    return include;
  };
  const result: any[] = [];
  for (const node of tree?.childItems ?? []) convert(result, node);
  return result;
}

// The fixes VS Code's TypeScript extension prefers (its fixNames.ts): the likely repair, when there are several.
const preferredFixes = new Set([
  "annotateWithTypeFromJSDoc", "constructorForDerivedNeedSuperCall", "extendsInterfaceBecomesImplements", "fixAwaitInSyncFunction", "fixClassIncorrectlyImplementsInterface",
  "fixClassDoesntImplementInheritedAbstractMember", "fixUnreachableCode", "unusedIdentifier", "forgottenThisPropertyAccess", "spelling", "addMissingAwait",
  "fixOverrideModifier", "addMissingNewOperator", "import",
]);
const workerOf = (uri: unknown, language: string): Promise<WorkerCalls> => workerFor(language === "javascript" ? "javascript" : "typescript", uri);

export const typeScriptFixes: FixSource = async ({ uri, language, text, diagnostics, all, indent }) => {
  const errors = diagnostics.filter((diagnostic) => diagnostic.source === source && diagnostic.code !== undefined);
  if (!monacoOf || !languages.includes(language) || !errors.length) return [];
  const worker = await workerOf(monacoOf.Uri.parse(uri), language);
  const format = { convertTabsToSpaces: !indent.includes("\t"), indentSize: indent.includes("\t") ? 4 : indent.length || 2, tabSize: indent.includes("\t") ? 4 : indent.length || 2 };
  const editsOf = (files: FixedFile[]) => files.map(({ fileName, base, edits }) => ({
    uri: uriOf(monacoOf, fileName).toString(), base, edits: edits.map(({ start, end, newText }) => ({ range: { start, end }, newText })),
  }));
  const lists = await Promise.all(errors.map(async (error) => {
    // The whole error, wherever in it the caret is.
    const from = offsetAt(text, error.range.start);
    const found = await worker.codeFixes(uri, from, Math.max(from, offsetAt(text, error.range.end)), [Number(error.code)], format);
    return found.flatMap((fix): CodeFix[] => {
      const more = fix.all && all.filter((each) => each.source === source && each.code === error.code).length > 1 ? fix.all : undefined;
      return [
        { title: fix.title, kind: "quickfix", preferred: preferredFixes.has(fix.name), diagnostics: [error], edit: async () => editsOf(fix.files) },
        ...(more ? [{ title: more.title, kind: "quickfix", diagnostics: [error], edit: async () => {
          const files = await worker.allFixed(uri, more.id, format);
          return files && editsOf(files);
        } }] : []),
      ];
    });
  }));
  return lists.flat();
};

export function setUpTypeScript(monaco: any) {
  monacoOf = monaco;
  const typescript = monaco.typescript;
  // The page's own providers below take over these from Monaco's adapters.
  for (const defaults of [typescript.typescriptDefaults, typescript.javascriptDefaults]) {
    defaults.setModeConfiguration({ ...defaults.modeConfiguration, diagnostics: false, definitions: false, references: false, documentSymbols: false, codeActions: false });
  }
  const workerOfModel = (model: any) => workerOf(model.uri, model.getLanguageId());
  const at = (model: any, position: any) => model.getOffsetAt(position);
  const locations = (places: Place[]) => places.map((place) => ({
    uri: uriOf(monaco, place.fileName),
    range: new monaco.Range(place.start.line + 1, place.start.character + 1, place.end.line + 1, place.end.character + 1),
  }));

  // Errors of open TypeScript and JavaScript files, checked again after typing and when files they use change.
  const checks = new Map<string, { model: any; timer?: ReturnType<typeof setTimeout>; seq: number; stop(): void }>();
  // TypeScript's own libraries, shown read only, aren't checked: they are what checks the rest.
  const off = (model: any) => {
    const name = canonical(model.uri.toString());
    return paused || name.startsWith(`${libRoot}/`) || [...projects.values()].some((project) => project.off && (name === project.root || name.startsWith(`${project.root}/`)));
  };
  const check = async (entry: { model: any; seq: number }) => {
    const { model } = entry;
    const seq = ++entry.seq;
    if (off(model)) return monaco.editor.setModelMarkers(model, owner, []);
    const list = await workerOfModel(model).then((worker) => worker.diagnostics(model.uri.toString())).catch(() => null);
    if (!list || model.isDisposed() || seq !== entry.seq) return;
    monaco.editor.setModelMarkers(model, owner, list.map((diagnostic) => {
      const from = model.getPositionAt(diagnostic.start ?? 0);
      const to = model.getPositionAt((diagnostic.start ?? 0) + (diagnostic.length || 1));
      return {
        severity: severityOf(monaco, diagnostic.category), source, code: String(diagnostic.code), message: flatten(diagnostic.messageText),
        startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column,
        tags: [...(diagnostic.reportsUnnecessary ? [monaco.MarkerTag.Unnecessary] : []), ...(diagnostic.reportsDeprecated ? [monaco.MarkerTag.Deprecated] : [])],
        relatedInformation: diagnostic.related.filter((related) => related.place).map((related) => {
          const place = related.place!;
          return {
            resource: uriOf(monaco, place.fileName), message: flatten(related.message),
            startLineNumber: place.start.line + 1, startColumn: place.start.character + 1, endLineNumber: place.end.line + 1, endColumn: place.end.character + 1,
          };
        }),
      };
    }));
  };
  const watch = (model: any) => {
    const key = model.uri.toString();
    checks.get(key)?.stop();
    if (!languages.includes(model.getLanguageId())) return void monaco.editor.setModelMarkers(model, owner, []);
    const entry = {
      model, seq: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined,
      stop() {
        clearTimeout(entry.timer);
        subscription.dispose();
        checks.delete(key);
      },
    };
    const subscription = model.onDidChangeContent(() => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => void check(entry), 500);
    });
    checks.set(key, entry);
    void check(entry);
  };
  monaco.editor.onDidCreateModel(watch);
  monaco.editor.onDidChangeModelLanguage((event: any) => watch(event.model));
  monaco.editor.onWillDisposeModel((model: any) => {
    checks.get(model.uri.toString())?.stop();
    monaco.editor.setModelMarkers(model, owner, []);
  });
  for (const model of monaco.editor.getModels()) watch(model);

  const tokensChanged = new monaco.Emitter();
  refreshers.add(() => {
    for (const entry of checks.values()) void check(entry);
    tokensChanged.fire();
  });
  const legend = { tokenTypes: semanticKinds, tokenModifiers: [] };
  for (const language of languages) {
    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition: async (model: any, position: any) => locations(await (await workerOfModel(model)).definitions(model.uri.toString(), at(model, position))),
    });
    monaco.languages.registerReferenceProvider(language, {
      provideReferences: async (model: any, position: any, context: { includeDeclaration: boolean }) =>
        locations(await (await workerOfModel(model)).references(model.uri.toString(), at(model, position), context.includeDeclaration)),
    });
    monaco.languages.registerDocumentSymbolProvider(language, {
      displayName: "TypeScript",
      provideDocumentSymbols: async (model: any) => outlineOf(monaco, await (await workerOfModel(model)).navigationTree(model.uri.toString())),
    });
    monaco.languages.registerDocumentSemanticTokensProvider(language, {
      onDidChange: tokensChanged.event,
      getLegend: () => legend,
      async provideDocumentSemanticTokens(model: any) {
        const data = await (await workerOfModel(model)).semanticTokens(model.uri.toString());
        return data ? { data: semanticTokensFor(data, typeScriptLegend) } : null;
      },
      releaseDocumentSemanticTokens() {},
    });
  }
}
