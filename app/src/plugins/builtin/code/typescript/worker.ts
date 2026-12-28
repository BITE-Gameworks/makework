// The code view's TypeScript worker, in place of Monaco's: the methods Monaco's TypeScript adapters call, answered by
// the TypeScript the app is built with (the one VS Code ships) over the code channels' projects (projects.ts), and
// the ones the page's own providers call (client.ts). The page serves its reads over a BroadcastChannel named after
// the worker. TypeScript itself loads with the first question asked while language features are on.
import type * as TS from "typescript";
import { initialize } from "monaco-editor/internal/common/initialize";
import { Projects, canonical, libRoot, type Loaded, type LoadRequest } from "./projects";
import type { Diagnostic, Fix, FixedFile, MessageChain, NavigationNode, PageMessage, Place, WorkerMessage } from "./protocol";

// TypeScript's own libraries, each loaded when a project first needs it.
const libFiles = import.meta.glob<string>("/node_modules/typescript/lib/lib.*.d.ts", { query: "?raw", import: "default", exhaustive: true });
const libLoaders = new Map(Object.entries(libFiles).map(([path, load]) => [path.slice(path.lastIndexOf("/") + 1), load]));
let typescript: Promise<typeof TS> | undefined;
const loadTypeScript = () => (typescript ??= import("typescript").then((module) => ((module as { default?: typeof TS }).default ?? module) as typeof TS));

interface MirrorModel {
  uri: { toString(): string };
  version: number;
  getValue(): string;
}
interface WorkerContext {
  getMirrorModels(): MirrorModel[];
}

const channel = new BroadcastChannel(self.name);
const waiting = new Map<number, (loaded: Loaded) => void>();
let nextId = 0;
let state: Extract<PageMessage, { type: "state" }> | undefined;
let stated: () => void;
const firstState = new Promise<void>((resolve) => (stated = resolve));
const listeners = new Set<(message: PageMessage) => void>();
channel.onmessage = (event: MessageEvent<PageMessage>) => {
  const message = event.data;
  if (message.type === "loaded") {
    waiting.get(message.id)?.({ lists: message.lists, files: message.files });
    waiting.delete(message.id);
  } else if (message.type === "state") {
    state = message;
    stated();
  }
  for (const listener of listeners) listener(message);
};
const send = (message: WorkerMessage) => channel.postMessage(message);
const load = (request: LoadRequest) => new Promise<Loaded>((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  send({ type: "load", id, ...request });
});
send({ type: "hello" });

// TypeScript's own encoding of a semantic token, as VS Code's TypeScript extension reads it (legend.ts).
const tokenTypeOffset = 8;
const tokenModifierMask = (1 << tokenTypeOffset) - 1;

// As VS Code's TypeScript extension asks for fixes by default.
const fixPreferences: TS.UserPreferences = { quotePreference: "auto", importModuleSpecifierEnding: "auto", includePackageJsonAutoImports: "auto", providePrefixAndSuffixTextForRename: true };

type Ask<T> = (service: TS.LanguageService, fileName: string, ts: typeof TS) => T;

class ProjectWorker {
  private projects: Projects | undefined;
  private unsubscribe: () => void;

  constructor(private ctx: WorkerContext, private createData: { inlayHintsOptions?: TS.UserPreferences }, private language: "typescript" | "javascript") {
    const listener = (message: PageMessage) => {
      if (message.type === "state") {
        if (message.paused) this.projects = undefined;
        else this.projects?.setRoots(message.roots);
      } else if (message.type === "changed") this.projects?.changed(message.fileNames, message.below);
    };
    listeners.add(listener);
    this.unsubscribe = () => listeners.delete(listener);
  }

  private async run<T>(fileName: string, ask: Ask<T>, fallback: T): Promise<T> {
    await firstState;
    if (this.off(fileName)) return fallback;
    const ts = await loadTypeScript();
    if (this.off(fileName)) return fallback;
    if (!this.projects) {
      const caseSensitive = !/Windows|Mac OS/.test(navigator.userAgent);
      this.projects = new Projects(ts, { load, lib: async (name) => (await libLoaders.get(name)?.()) ?? null },
        () => this.ctx.getMirrorModels().map((model) => ({ fileName: model.uri.toString(), version: model.version, text: () => model.getValue() })),
        { caseSensitive, language: this.language });
      this.projects.setRoots(state?.roots ?? []);
    }
    return this.projects.run(fileName, (service, file) => ask(service, file, ts), fallback);
  }

  // Language features are off for the file: everywhere (stopped while idle), or in its channel.
  private off(fileName: string) {
    if (!state || state.paused) return true;
    const name = canonical(fileName);
    return state.off.some((root) => name === root || name.startsWith(`${root}/`));
  }

  // --- Monaco's TypeScriptWorker, for the adapters the page keeps (completion, hover, signatures, rename, formatting)

  getCompletionsAtPosition(fileName: string, position: number) {
    return this.run(fileName, (service, file) => service.getCompletionsAtPosition(file, position, undefined), undefined);
  }
  getCompletionEntryDetails(fileName: string, position: number, entry: string) {
    return this.run(fileName, (service, file) => service.getCompletionEntryDetails(file, position, entry, undefined, undefined, undefined, undefined), undefined);
  }
  getSignatureHelpItems(fileName: string, position: number, options: TS.SignatureHelpItemsOptions | undefined) {
    return this.run(fileName, (service, file) => service.getSignatureHelpItems(file, position, options), undefined);
  }
  getQuickInfoAtPosition(fileName: string, position: number) {
    return this.run(fileName, (service, file) => service.getQuickInfoAtPosition(file, position), undefined);
  }
  getDocumentHighlights(fileName: string, position: number, filesToSearch: string[]) {
    return this.run(fileName, (service, file) => service.getDocumentHighlights(file, position, filesToSearch.map(canonical)), undefined);
  }
  getFormattingEditsForDocument(fileName: string, options: TS.FormatCodeSettings) {
    return this.run(fileName, (service, file) => service.getFormattingEditsForDocument(file, options), []);
  }
  getFormattingEditsForRange(fileName: string, start: number, end: number, options: TS.FormatCodeSettings) {
    return this.run(fileName, (service, file) => service.getFormattingEditsForRange(file, start, end, options), []);
  }
  getFormattingEditsAfterKeystroke(fileName: string, position: number, ch: string, options: TS.FormatCodeSettings) {
    return this.run(fileName, (service, file) => service.getFormattingEditsAfterKeystroke(file, position, ch, options), []);
  }
  findRenameLocations(fileName: string, position: number, findInStrings: boolean, findInComments: boolean, prefixAndSuffix: boolean) {
    return this.run(fileName, (service, file) => service.findRenameLocations(file, position, findInStrings, findInComments, { providePrefixAndSuffixTextForRename: prefixAndSuffix }), undefined);
  }
  getRenameInfo(fileName: string, position: number, options: TS.UserPreferences) {
    return this.run(fileName, (service, file) => service.getRenameInfo(file, position, options), { canRename: false, localizedErrorMessage: "Language features are off." } as TS.RenameInfo);
  }
  provideInlayHints(fileName: string, start: number, end: number) {
    return this.run(fileName, (service, file) => service.provideInlayHints(file, { start, length: end - start }, this.createData.inlayHintsOptions ?? {}), []);
  }
  // Projects read their own files: Monaco's extra and library files aren't used.
  async updateExtraLibs() {}
  async getLibFiles() {
    return {};
  }

  // --- The page's own providers (client.ts)

  // Errors, warnings and suggestions, as VS Code's TypeScript extension asks for them.
  diagnostics(fileName: string) {
    return this.run(fileName, (service, file, ts) => [
      ...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file), ...service.getSuggestionDiagnostics(file),
    ].map((diagnostic) => this.diagnostic(ts, diagnostic)), [] as Diagnostic[]);
  }
  // Go to definition: places in any file, with their lines, so no model is needed for them.
  definitions(fileName: string, position: number) {
    return this.run(fileName, (service, file) => this.places(service, service.getDefinitionAndBoundSpan(file, position)?.definitions ?? []), [] as Place[]);
  }
  references(fileName: string, position: number, includeDeclaration: boolean) {
    return this.run(fileName, (service, file) => this.places(service, (service.getReferencesAtPosition(file, position) ?? [])
      .filter((reference) => includeDeclaration || !(reference as TS.ReferenceEntry & { isDefinition?: boolean }).isDefinition)), [] as Place[]);
  }
  // Fixes for the errors at a place. Those that only make a new file, or install something, are left out.
  codeFixes(fileName: string, start: number, end: number, errorCodes: number[], format: TS.FormatCodeSettings) {
    return this.run(fileName, (service, file, ts) => {
      const settings = { ...ts.getDefaultFormatCodeSettings(), ...format };
      const known = new Set(ts.getSupportedCodeFixes().map(Number));
      return service.getCodeFixesAtPosition(file, start, end, errorCodes.filter((code) => known.has(code)), settings, fixPreferences).flatMap((fix): Fix[] => {
        const files = this.fixed(service, fix.changes);
        return files ? [{ name: fix.fixName, title: fix.description, files, ...(fix.fixId && fix.fixAllDescription ? { all: { id: String(fix.fixId), title: fix.fixAllDescription } } : {}) }] : [];
      });
    }, [] as Fix[]);
  }
  allFixed(fileName: string, fixId: string, format: TS.FormatCodeSettings) {
    return this.run(fileName, (service, file, ts) => this.fixed(service, service.getCombinedCodeFix({ type: "file", fileName: file }, fixId as unknown as {},
      { ...ts.getDefaultFormatCodeSettings(), ...format }, fixPreferences).changes), null as FixedFile[] | null);
  }
  private fixed(service: TS.LanguageService, changes: readonly TS.FileTextChanges[]): FixedFile[] | null {
    const program = service.getProgram();
    const files: FixedFile[] = [];
    for (const change of changes) {
      const source = change.isNewFile ? undefined : program?.getSourceFile(change.fileName);
      if (!source) return null;
      files.push({
        fileName: change.fileName, base: source.text,
        edits: change.textChanges.map(({ span, newText }) => ({ start: source.getLineAndCharacterOfPosition(span.start), end: source.getLineAndCharacterOfPosition(span.start + span.length), newText })),
      });
    }
    return files.length ? files : null;
  }
  navigationTree(fileName: string) {
    return this.run(fileName, (service, file) => {
      const source = service.getProgram()?.getSourceFile(file);
      if (!source) return null;
      const span = (textSpan: TS.TextSpan) => ({ start: source.getLineAndCharacterOfPosition(textSpan.start), end: source.getLineAndCharacterOfPosition(textSpan.start + textSpan.length) });
      const node = (tree: TS.NavigationTree): NavigationNode => ({
        text: tree.text, kind: tree.kind, kindModifiers: tree.kindModifiers, spans: tree.spans.map(span),
        nameSpan: tree.nameSpan ? span(tree.nameSpan) : undefined, childItems: tree.childItems?.map(node),
      });
      return node(service.getNavigationTree(file));
    }, null as NavigationNode | null);
  }
  // Semantic tokens as VS Code's TypeScript extension makes them: LSP's relative encoding with typeScriptLegend.
  semanticTokens(fileName: string) {
    return this.run(fileName, (service, file, ts) => {
      const source = service.getProgram()?.getSourceFile(file);
      if (!source) return null;
      const spans = service.getEncodedSemanticClassifications(file, { start: 0, length: source.text.length }, ts.SemanticClassificationFormat.TwentyTwenty).spans;
      const lineEnd = (line: number) => source.getLineEndOfPosition(source.getPositionOfLineAndCharacter(line, 0)) - source.getPositionOfLineAndCharacter(line, 0);
      const data: number[] = [];
      let lastLine = 0;
      let lastCharacter = 0;
      for (let i = 0; i + 2 < spans.length; i += 3) {
        const classification = spans[i + 2];
        if (classification <= tokenModifierMask) continue;
        const type = (classification >> tokenTypeOffset) - 1;
        const modifiers = classification & tokenModifierMask;
        const start = source.getLineAndCharacterOfPosition(spans[i]);
        const end = source.getLineAndCharacterOfPosition(spans[i] + spans[i + 1]);
        // A token across lines becomes one per line, as VS Code makes them.
        for (let line = start.line; line <= end.line; line++) {
          const from = line === start.line ? start.character : 0;
          const to = line === end.line ? end.character : lineEnd(line);
          if (to <= from) continue;
          data.push(line - lastLine, line === lastLine ? from - lastCharacter : from, to - from, type, modifiers);
          lastLine = line;
          lastCharacter = from;
        }
      }
      return data;
    }, null as number[] | null);
  }
  // One of TypeScript's own libraries (typescript:///lib/...), for showing it.
  async libraryText(fileName: string) {
    const name = canonical(fileName);
    return name.startsWith(`${libRoot}/`) ? (await libLoaders.get(name.slice(libRoot.length + 1))?.()) ?? null : null;
  }
  // Why some of the channel's files weren't read, or "".
  async limited(fileName: string) {
    return this.projects?.limited(fileName) ?? "";
  }

  private places(service: TS.LanguageService, spans: readonly { fileName: string; textSpan: TS.TextSpan }[]): Place[] {
    const program = service.getProgram();
    return spans.flatMap(({ fileName, textSpan }) => {
      const file = program?.getSourceFile(fileName);
      if (!file) return [];
      return [{ fileName, start: file.getLineAndCharacterOfPosition(textSpan.start), end: file.getLineAndCharacterOfPosition(textSpan.start + textSpan.length) }];
    });
  }

  private diagnostic(ts: typeof TS, diagnostic: TS.Diagnostic): Diagnostic {
    const place = (file: TS.SourceFile | undefined, start: number | undefined, length: number | undefined): Place | null => (file && start !== undefined
      ? { fileName: file.fileName, start: ts.getLineAndCharacterOfPosition(file, start), end: ts.getLineAndCharacterOfPosition(file, start + (length ?? 0)) }
      : null);
    return {
      start: diagnostic.start, length: diagnostic.length, code: diagnostic.code, category: diagnostic.category,
      messageText: chainOf(diagnostic.messageText), reportsUnnecessary: diagnostic.reportsUnnecessary, reportsDeprecated: diagnostic.reportsDeprecated,
      related: (diagnostic.relatedInformation ?? []).map((related) => ({ message: chainOf(related.messageText), place: place(related.file, related.start, related.length) })),
    };
  }

  dispose() {
    this.unsubscribe();
  }
}

const chainOf = (text: string | TS.DiagnosticMessageChain): string | MessageChain =>
  typeof text === "string" ? text : { messageText: text.messageText, next: text.next?.map((next) => chainOf(next) as MessageChain) };

// Monaco's worker start: a first message, then the data for create().
self.onmessage = () => {
  initialize((ctx: WorkerContext, createData: { inlayHintsOptions?: TS.UserPreferences }) =>
    new ProjectWorker(ctx, createData, self.name.endsWith(":javascript") ? "javascript" : "typescript"));
};

export type { ProjectWorker };
