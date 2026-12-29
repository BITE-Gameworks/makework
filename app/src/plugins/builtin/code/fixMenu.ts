// The menu of quick fixes in the editor: asks every source for the errors at a place, and applies the one picked.
import type { LanguageServer } from "./editor";
import { bodyIn, touches, type CodeFix, type FileEdits, type FixSource } from "./fixes";
import { uriKey, type LspDiagnostic } from "./lsp";

// How a fix reaches the files around the open one. Without it, a fix changes the open file only.
export interface FixTarget {
  // Another file's text as the servers read it; null for one that can't be changed.
  read(uri: string): Promise<string | null>;
  // Opens the other files a fix changes, and refuses when one isn't what the fix was made for. The result writes them.
  prepare(title: string, files: FileEdits[]): Promise<() => Promise<void>>;
  // The fix is in these files.
  done(files: FileEdits[]): void;
  failed(message: string): void;
}
// What the editor knows of its open files, by address.
export interface FixState {
  server(uri: string): LanguageServer | undefined;
  target(uri: string): FixTarget | undefined;
  // What the language servers said about a file, as they said it: they get it back when their fixes are asked for.
  reported(uri: string): LspDiagnostic[];
  // Makes what comes next a step of its own in an editor's undo.
  undoStep(editor: object): void;
}

const applyFixCommand = "makework.applyFix";

// Quick fixes, for the light bulb, the hover box's "Quick Fix..." and Ctrl+., in files that can be edited.
export function registerFixes(monaco: any, languages: string[], sources: FixSource[], state: FixState) {
  const editorOf = (model: any) => monaco.editor.getEditors().find((editor: any) => editor.getModel() === model && !editor.getOption(monaco.editor.EditorOption.readOnly));
  // The page's own checks (TypeScript) keep their errors as markers.
  const ownErrors = (model: any): LspDiagnostic[] => monaco.editor.getModelMarkers({ resource: model.uri }).filter((marker: any) => marker.owner !== "lsp").map((marker: any) => ({
    range: { start: { line: marker.startLineNumber - 1, character: marker.startColumn - 1 }, end: { line: marker.endLineNumber - 1, character: marker.endColumn - 1 } },
    message: marker.message, source: marker.source, code: marker.code,
    severity: marker.severity === monaco.MarkerSeverity.Error ? 1 : marker.severity === monaco.MarkerSeverity.Warning ? 2 : marker.severity === monaco.MarkerSeverity.Info ? 3 : 4,
  }));
  const markerOf = (d: LspDiagnostic) => ({
    startLineNumber: d.range.start.line + 1, startColumn: d.range.start.character + 1, endLineNumber: d.range.end.line + 1, endColumn: d.range.end.character + 1,
    message: d.message, severity: monaco.MarkerSeverity.Error,
  });
  monaco.languages.registerCodeActionProvider(languages, {
    async provideCodeActions(model: any, range: any, context: any, token: any) {
      const nothing = { actions: [], dispose() {} };
      const editor = editorOf(model);
      if (!editor) return nothing;
      const uri = model.uri.toString();
      const server = state.server(uri);
      const all = [...state.reported(uri), ...ownErrors(model)];
      const place = { start: { line: range.startLineNumber - 1, character: range.startColumn - 1 }, end: { line: range.endLineNumber - 1, character: range.endColumn - 1 } };
      const { insertSpaces, indentSize } = model.getOptions();
      const version = model.getVersionId();
      // Monaco looks for a light bulb shortly after the caret moved or errors changed, and drops the menu someone still
      // waits for then: it is asked for again.
      let waiting = context.trigger === monaco.languages.CodeActionTriggerType.Invoke && !context.only;
      const caret = editor.getPosition();
      token.onCancellationRequested(() => {
        if (waiting) setTimeout(() => {
          if (editor.getModel() === model && model.getVersionId() === version && caret?.equals(editor.getPosition())) editor.trigger("makework", "editor.action.quickFix", null);
        });
      });
      const request = {
        uri, language: model.getLanguageId(), text: model.getValue(monaco.editor.EndOfLinePreference.TextDefined), range: place, diagnostics: all.filter((each) => touches(each.range, place)), all,
        server: server?.running() ? server : undefined, indent: insertSpaces ? " ".repeat(indentSize) : "\t",
        read: async (other: string) => (await state.target(uri)?.read(other)) ?? null,
      };
      const lists = await Promise.all(sources.map((source) => source(request).catch((e): CodeFix[] => {
        console.warn("Quick fixes:", e);
        return [];
      })));
      waiting = false;
      if (token.isCancellationRequested) return nothing;
      const fixes = lists.flat().filter((fix, index, list) => list.findIndex((each) => each.title === fix.title) === index);
      return {
        actions: fixes.map((fix) => ({
          title: fix.title, kind: fix.kind, isPreferred: fix.preferred, diagnostics: fix.diagnostics.map(markerOf),
          command: { id: applyFixCommand, title: fix.title, arguments: [model, version, fix] },
        })),
        dispose() {},
      };
    },
  });
  monaco.editor.registerCommand(applyFixCommand, async (_accessor: unknown, model: any, version: number, fix: CodeFix) => {
    const uri = model.uri.toString();
    const target = state.target(uri);
    try {
      const unchanged = () => {
        if (model.isDisposed() || model.getVersionId() !== version) throw new Error("The file changed meanwhile. Open its fixes again.");
      };
      unchanged();
      const files = await fix.edit();
      if (!files?.length) throw new Error("This fix can't be made here.");
      const own = files.filter((file) => uriKey(file.uri) === uriKey(uri)).flatMap((file) => file.edits);
      const others = files.filter((file) => uriKey(file.uri) !== uriKey(uri));
      if (others.length && !target) throw new Error("This fix changes other files.");
      const write = others.length ? await target!.prepare(fix.title, others) : undefined;
      unchanged();
      const editor = editorOf(model);
      if (own.length && editor) change(editor, model, own);
      await write?.();
      target?.done(files);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (target) target.failed(message);
      else console.warn(`${fix.title}:`, message);
    }
  });
  // The caret goes to the body a fix left to write; else it stays where it was in the text.
  const change = (editor: any, model: any, edits: FileEdits["edits"]) => {
    state.undoStep(editor);
    editor.pushUndoStop();
    editor.executeEdits("quick fix", edits.map(({ range: r, newText }) => ({
      range: new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1), text: newText, forceMoveMarkers: true,
    })), (undone: { range: any }[]) => {
      const places = undone.map((each) => each.range).sort(monaco.Range.compareRangesUsingStarts);
      for (const place of places) {
        const at = bodyIn(model.getValueInRange(place));
        if (at === null) continue;
        const caret = model.getPositionAt(model.getOffsetAt(place.getStartPosition()) + at);
        return [new monaco.Selection(caret.lineNumber, caret.column, caret.lineNumber, caret.column)];
      }
      return null;
    });
    editor.pushUndoStop();
    state.undoStep(editor);
    editor.revealPositionInCenterIfOutsideViewport(editor.getPosition());
  };
}
