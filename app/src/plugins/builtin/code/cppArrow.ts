// In C and C++ a "." after a pointer becomes "->" as it is typed. clangd knows what is a pointer: asked for members after
// the ".", it answers with edits that put "->" in its place (`editsNearCursor` in lsp.ts).
import type { LspTextEdit } from "./lsp";

export interface MemberItem { textEdit?: Partial<LspTextEdit> }

export const cFamily = new Set(["c", "cpp"]);

// The "." or "->" in the line that a suggestion replaces with the other one; undefined for those that keep it.
export function swapped(item: MemberItem, line: string): "." | "->" | undefined {
  const { range, newText = "" } = item.textEdit ?? {};
  if (!range) return undefined;
  const there = line.slice(range.start.character);
  if (there.startsWith(".") && newText.startsWith("->")) return ".";
  if (there.startsWith("->") && newText.startsWith(".")) return "->";
  return undefined;
}

// A smart pointer has members of its own beside those of what it points to, so there the "." can be meant.
export const onlyArrows = (items: MemberItem[], line: string) => items.length > 0 && items.every((item) => swapped(item, line) === ".");

// `members`: what can follow at a place. `undoStep`: makes what comes next a step of its own in the editor's undo.
export function registerArrow(monaco: any, editor: any, members: (model: any, position: any) => Promise<MemberItem[]>, undoStep: () => void) {
  // The caret, when it is the only one and nothing is selected.
  const caretOf = () => {
    const selections = editor.getSelections() ?? [];
    return selections.length === 1 && selections[0].isEmpty() ? selections[0].getPosition() : null;
  };
  // Not in Monaco's typings: fires for keys only, not for pasted text, undo or what others type.
  editor.onDidType(async (typed: string) => {
    const model = editor.getModel(), typedAt = caretOf();
    if (typed !== "." || !typedAt || !cFamily.has(model?.getLanguageId()) || editor.getOption(monaco.editor.EditorOption.readOnly)) return;
    const { lineNumber, column } = typedAt;
    const before = model.getLineContent(lineNumber).slice(0, column - 1);
    if (!before.endsWith(".") || !onlyArrows(await members(model, typedAt), before)) return;
    // Typing went on meanwhile.
    const caret = editor.getModel() === model ? caretOf() : null;
    if (caret?.lineNumber !== lineNumber || caret.column < column || !model.getLineContent(lineNumber).startsWith(before)) return;
    const since = model.getLineContent(lineNumber).slice(column - 1, caret.column - 1);
    undoStep();
    editor.pushUndoStop();
    editor.executeEdits("arrow", [{ range: new monaco.Range(lineNumber, column - 1, lineNumber, column), text: "->" }],
      () => [new monaco.Selection(lineNumber, caret.column + 1, lineNumber, caret.column + 1)]);
    editor.pushUndoStop();
    undoStep();
    if (/^\w*$/.test(since)) editor.trigger("makework", "editor.action.triggerSuggest", {});
  });
}
