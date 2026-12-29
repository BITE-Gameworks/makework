// Development runs only: lets scripts/code-compare ask the open file what VS Code's API commands ask an editor
// (vscode.executeDefinitionProvider and the like). The same commands run here through the editor's own command
// service, so the answers are the ones a person gets. scripts/code-compare/probing.cjs describes the shapes.
export interface ProbeTarget {
  state(): {
    folder: string | null; synced: boolean; path: string | null; uri: string | null; loading: boolean; note: string; status: string | null;
    // Where the channel's files are as language features see them: the run folder, or on the web a path of its own.
    root: string;
  };
  // Opens the file at a path of the channel ("src/main.ts"); false when there is none.
  open(path: string): Promise<boolean>;
  // The channel's language features on this device, as its status item switches them.
  setFeatures(on: boolean): void;
}

interface Position {
  line: number;
  character: number;
}

const severities: Record<number, string> = { 8: "error", 4: "warning", 2: "info", 1: "hint" };
type Probes = Map<number, ReturnType<typeof probeOf>>;

function probeOf(target: ProbeTarget) {
  const editorAndModel = async () => {
    const monaco: any = await import("monaco-editor/editor/editor.main");
    const uri = target.state().uri;
    const editor = uri ? monaco.editor.getEditors().find((each: any) => each.getModel()?.uri.toString() === uri) : undefined;
    if (!editor) throw new Error("No file is open.");
    return { monaco, editor, model: editor.getModel() };
  };
  const command = async (id: string, position?: Position, ...rest: unknown[]) => {
    const { editor, model } = await editorAndModel();
    const at = position && { lineNumber: position.line + 1, column: position.character + 1 };
    return editor._commandService.executeCommand(id, model.uri, ...(at ? [at] : []), ...rest);
  };
  const lineOf = (range: any) => (range?.startLineNumber ?? 0) - 1;
  const endOf = (model: any): Position => {
    const line = model.getLineCount();
    return { line: line - 1, character: model.getLineMaxColumn(line) - 1 };
  };
  return {
    state: () => target.state(),
    open: (path: string) => target.open(path),
    failed: () => target.state().note,
    features: (on: boolean) => target.setFeatures(on),
    // Go to definition (F12) from a place, as a person does it: the view opens what it leads to. It runs as a command
    // on the focused editor, as the key does (getAction doesn't find it).
    async goToDefinition(position: Position) {
      const { editor } = await editorAndModel();
      editor.focus();
      editor.setPosition({ lineNumber: position.line + 1, column: position.character + 1 });
      editor.trigger("keyboard", "editor.action.revealDefinition", null);
    },
    // Typing at the end of the file, as keys do (measuring the editor's use); `truncate` takes it out again.
    async end() {
      return endOf((await editorAndModel()).model);
    },
    async append(text: string) {
      const { editor, model } = await editorAndModel();
      const end = endOf(model);
      editor.setPosition({ lineNumber: end.line + 1, column: end.character + 1 });
      editor.trigger("keyboard", "type", { text });
      return endOf(model);
    },
    async truncate(from: Position) {
      const { monaco, editor, model } = await editorAndModel();
      const end = endOf(model);
      editor.executeEdits("probe", [{ range: new monaco.Range(from.line + 1, from.character + 1, end.line + 1, end.character + 1), text: "" }]);
    },
    async diagnostics() {
      const { monaco, model } = await editorAndModel();
      return monaco.editor.getModelMarkers({ resource: model.uri }).map((marker: any) => ({
        line: marker.startLineNumber - 1, character: marker.startColumn - 1, severity: severities[marker.severity] ?? "info",
        message: marker.message, code: String((typeof marker.code === "object" ? marker.code?.value : marker.code) ?? ""), source: marker.source ?? marker.owner,
      }));
    },
    async definition(position: Position) {
      const links: any[] = (await command("_executeDefinitionProvider", position)) ?? [];
      return links.map((link) => ({ uri: link.uri.toString(), line: lineOf(link.targetSelectionRange ?? link.range) }));
    },
    async hover(position: Position) {
      const hovers: any[] = (await command("_executeHoverProvider", position)) ?? [];
      return hovers.flatMap((hover) => hover.contents.map((content: any) => content.value)).join("\n\n");
    },
    async completion(position: Position, trigger?: string) {
      const list = await command("_executeCompletionItemProvider", position, trigger);
      const labels: string[] = (list?.suggestions ?? []).map((item: any) => (typeof item.label === "string" ? item.label : item.label.label));
      return { labels: labels.slice(0, 400), count: labels.length };
    },
    // The quick fixes at a place, in the menu's order.
    async fixes(position: Position) {
      const { monaco, model } = await editorAndModel();
      const at = new monaco.Range(position.line + 1, position.character + 1, position.line + 1, position.character + 1);
      const actions: any[] = (await monaco.editor.getEditors()[0]._commandService.executeCommand("_executeCodeActionProvider", model.uri, at, "quickfix")) ?? [];
      return actions.map((action) => ({ title: action.title, preferred: !!action.isPreferred }));
    },
    async symbols() {
      const { monaco } = await editorAndModel();
      const result: { name: string; kind: string; line: number; depth: number }[] = [];
      const walk = (list: any[] | undefined, depth: number) => {
        for (const symbol of list ?? []) {
          result.push({ name: symbol.name, kind: monaco.languages.SymbolKind[symbol.kind] ?? String(symbol.kind), line: lineOf(symbol.selectionRange ?? symbol.range), depth });
          walk(symbol.children, depth + 1);
        }
      };
      walk(await command("_executeDocumentSymbolProvider"), 0);
      return result;
    },
    // The legend and the tokens' relative encoding; probing.cjs decodes them.
    async tokens() {
      const legend = await command("_provideDocumentSemanticTokensLegend");
      const encoded = await command("_provideDocumentSemanticTokens");
      if (!legend || !encoded) return null;
      const bytes: Uint8Array = encoded.buffer;
      // Monaco's transfer format: id, kind (1 for all tokens), count, then the tokens, as little-endian 32-bit words.
      const words = new Uint32Array(bytes.slice().buffer);
      return { legend: { tokenTypes: legend.tokenTypes, tokenModifiers: legend.tokenModifiers }, data: [...words.slice(3, 3 + words[2])] };
    },
  };
}

// Makes a code view's file answerable as `__makeworkCodeProbe.get(channelId)`; the returned function takes it away.
export function exposeProbe(channelId: number, target: ProbeTarget): () => void {
  const global = window as unknown as { __makeworkCodeProbe?: Probes };
  const probes = (global.__makeworkCodeProbe ??= new Map());
  const probe = probeOf(target);
  probes.set(channelId, probe);
  return () => {
    if (probes.get(channelId) === probe) probes.delete(channelId);
  };
}
