import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerFixes, type FixTarget } from "../../../../src/plugins/builtin/code/fixMenu";
import { edited, insertAt, offsetAt, positionAt, type CodeFix, type FixRequest } from "../../../../src/plugins/builtin/code/fixes";

// Just enough of Monaco for the menu: one model in one editor.
const uri = "file:///run/main.cpp", header = "file:///run/shape.h";
let text = "", version = 1, readOnly = false, caret: unknown = null, steps: string[] = [];
let markers: object[] = [], triggered: string[] = [], place = 0;
class Range {
  constructor(public startLineNumber: number, public startColumn: number, public endLineNumber: number, public endColumn: number) {}
  getStartPosition() { return { lineNumber: this.startLineNumber, column: this.startColumn }; }
  static compareRangesUsingStarts = (a: Range, b: Range) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn;
}
const position = (offset: number) => { const at = positionAt(text, offset); return { lineNumber: at.line + 1, column: at.character + 1 }; };
const offset = (at: { lineNumber: number; column: number }) => offsetAt(text, { line: at.lineNumber - 1, character: at.column - 1 });
const model = {
  uri: { toString: () => uri }, isDisposed: () => false, getVersionId: () => version, getLanguageId: () => "cpp", getOptions: () => ({ insertSpaces: true, indentSize: 2 }),
  getValue: () => text, getValueInRange: (r: Range) => text.slice(offset(r.getStartPosition()), offset({ lineNumber: r.endLineNumber, column: r.endColumn })), getPositionAt: position, getOffsetAt: offset,
};
const editor = {
  getModel: () => model, getOption: () => readOnly, pushUndoStop: () => steps.push("stop"), revealPositionInCenterIfOutsideViewport() {}, trigger: (_source: string, action: string) => triggered.push(action),
  getPosition: () => ({ at: place, equals(other: { at: number }) { return other.at === this.at; } }),
  executeEdits(_source: string, edits: { range: Range; text: string }[], places: (undone: { range: Range }[]) => unknown) {
    const lsp = edits.map(({ range: r, text: newText }) => ({ range: { start: { line: r.startLineNumber - 1, character: r.startColumn - 1 }, end: { line: r.endLineNumber - 1, character: r.endColumn - 1 } }, newText }));
    const from = lsp.map((edit) => offsetAt(text, edit.range.start));
    text = edited(text, lsp);
    version++;
    steps.push("edit");
    caret = places(from.map((start, index) => { const a = position(start), b = position(start + lsp[index].newText.length); return { range: new Range(a.lineNumber, a.column, b.lineNumber, b.column) }; }));
  },
};
let provider: any;
let apply: (accessor: unknown, ...args: unknown[]) => Promise<void>;
const monaco = {
  Range, Selection: class { constructor(public line: number, public column: number) {} }, MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 },
  editor: { getEditors: () => [editor], EditorOption: { readOnly: 1 }, EndOfLinePreference: { TextDefined: 0 }, getModelMarkers: () => markers, registerCommand: (_id: string, run: typeof apply) => (apply = run) },
  languages: { CodeActionTriggerType: { Invoke: 1, Auto: 2 }, registerCodeActionProvider: (_languages: string[], given: object) => (provider = given) },
};

let asked: FixRequest[] = [];
let fixes: CodeFix[] = [];
const messages: string[] = [], written: unknown[] = [], done: unknown[] = [];
let target: FixTarget | undefined;
const error = { range: { start: { line: 2, character: 2 }, end: { line: 2, character: 6 } }, message: "Use of undeclared identifier 'call'", severity: 1, data: { kept: 1 } };
registerFixes(monaco, ["cpp"], [async (request) => { asked.push(request); return fixes; }, async () => { throw new Error("This source is broken."); }, async () => fixes.slice(0, 1)], {
  server: () => undefined, target: () => target, reported: () => [error], undoStep: () => steps.push("step"),
});
const ask = (trigger: number, only?: string) => {
  let cancelled = () => {};
  const token = { isCancellationRequested: false, onCancellationRequested: (listener: () => void) => (cancelled = listener) };
  return { list: provider.provideCodeActions(model, new Range(3, 4, 3, 4), { trigger, only }, token), cancel: () => { token.isCancellationRequested = true; cancelled(); } };
};
const menu = async () => (await ask(1).list).actions as { title: string; isPreferred?: boolean; command: { arguments: unknown[] } }[];
const pick = (action: { command: { arguments: unknown[] } }) => apply(null, ...action.command.arguments);
const fix = (title: string, edit: CodeFix["edit"], preferred = false): CodeFix => ({ title, kind: "quickfix", preferred, diagnostics: [error], edit });
const code = "static void call() {\n  // TODO: implement\n}\n\n";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  text = "// Main.\nint main() {\n  call();\n}\n";
  [version, readOnly, caret, steps, asked, markers, triggered] = [1, false, null, [], [], [], []];
  for (const list of [messages, written, done]) list.length = 0;
  target = {
    read: async () => null, done: (files) => done.push(files.map((file) => file.uri)), failed: (message) => messages.push(message),
    prepare: async (_title, files) => async () => void written.push(...files),
  };
  fixes = [fix("Create function 'call'", async () => [{ uri, edits: [insertAt(text, 9, code)] }], true)];
});

describe("the menu of quick fixes", () => {
  it("lists every source's fixes once, though one source fails, and hands servers their own errors back", async () => {
    markers = [{ owner: "typescript", startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 9, message: "Own", severity: 4 }, { owner: "lsp", startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 9, message: "Shown", severity: 8 }];
    expect((await menu()).map(({ title, isPreferred }) => [title, isPreferred])).toEqual([["Create function 'call'", true]]);
    expect(asked[0].diagnostics).toEqual([error, expect.objectContaining({ message: "Own", severity: 2 })]);
  });

  it("is empty in a file that can't be edited", async () => {
    readOnly = true;
    expect(await menu()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("is asked for again when Monaco drops it while someone waits", async () => {
    const drop = async (trigger: number, only?: string, meanwhile = () => {}) => {
      const { list, cancel } = ask(trigger, only);
      cancel();
      meanwhile();
      await new Promise((done) => setTimeout(done));
      expect((await list).actions).toEqual([]);
      return triggered.splice(0);
    };
    expect(await drop(1)).toEqual(["editor.action.quickFix"]);
    // Not for a light bulb or the hover box, nor once the text or the caret changed.
    expect([await drop(2), await drop(1, "quickfix"), await drop(1, undefined, () => version++), await drop(1, undefined, () => place++)]).toEqual([[], [], [], []]);
    const { list, cancel } = ask(1);
    await list;
    cancel();
    await new Promise((done) => setTimeout(done));
    expect(triggered).toEqual([]);
  });

  it("puts a fix in as one undo step and the caret on its body", async () => {
    await pick((await menu())[0]);
    expect(text).toBe(`// Main.\n${code}int main() {\n  call();\n}\n`);
    expect(steps).toEqual(["step", "stop", "edit", "stop", "step"]);
    expect(caret).toEqual([{ line: 3, column: 3 }]);
    expect(done).toEqual([[uri]]);
  });

  it("changes nothing once the file isn't what the fix was made for", async () => {
    const [action] = await menu();
    version++;
    await pick(action);
    expect(messages).toEqual(["The file changed meanwhile. Open its fixes again."]);
    // The same when it changes while the fix is being made.
    fixes = [fix("Slow", async () => { version++; return [{ uri, edits: [insertAt(text, 0, "x")] }]; })];
    await pick((await menu())[0]);
    expect(messages).toHaveLength(2);
    expect([steps, written]).toEqual([[], []]);
  });

  it("changes this file only when the others can be changed too", async () => {
    fixes = [fix("Both", async () => [{ uri: header, edits: [] }, { uri, edits: [insertAt(text, 0, "x")] }])];
    target!.prepare = async () => { throw new Error("shape.h changed meanwhile."); };
    await pick((await menu())[0]);
    expect([messages, steps]).toEqual([["shape.h changed meanwhile."], []]);
    target!.prepare = async (_title, files) => async () => void written.push(...files.map((file) => file.uri));
    await pick((await menu())[0]);
    expect([written, text[0], done]).toEqual([[header], "x", [[header, uri]]]);
  });
});
