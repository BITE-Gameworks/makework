import { beforeEach, describe, expect, it } from "vitest";
import { onlyArrows, registerArrow, swapped, type MemberItem } from "../../../../src/plugins/builtin/code/cppArrow";

const edit = (newText: string, from: number, to: number): MemberItem => ({ textEdit: { newText, range: { start: { line: 0, character: from }, end: { line: 0, character: to } } } });

describe("suggestions that change the \".\" or \"->\" before them", () => {
  it("are told from those that keep it", () => {
    expect(swapped(edit("->show()", 6, 7), "window.")).toBe(".");
    expect(swapped(edit("->show()", 6, 9), "window.sh")).toBe(".");
    expect(swapped(edit(".get()", 5, 7), "smart->")).toBe("->");
    expect(swapped(edit("show()", 7, 7), "window.")).toBeUndefined();
    expect(swapped(edit("show()", 8, 8), "window->")).toBeUndefined();
    expect(swapped({}, "window.")).toBeUndefined();
  });

  it("mean a pointer only when all of them do", () => {
    const [arrow, own] = [edit("->show()", 5, 6), edit("get()", 6, 6)];
    expect([onlyArrows([arrow, arrow], "smart."), onlyArrows([own, arrow], "smart."), onlyArrows([own], "smart."), onlyArrows([], "smart.")]).toEqual([true, false, false, false]);
  });
});

// Just enough of Monaco for one line of code in one editor; columns count from 1.
let line = "", language = "cpp", readOnly = false, steps: string[] = [], carets: { column: number; lineNumber: number; empty?: boolean }[] = [];
let typed: (text: string) => Promise<void>;
let answer: (items: MemberItem[]) => void, asked = 0;
let model = {};
const newModel = () => ({ getLanguageId: () => language, getLineContent: () => line });
const editor = {
  onDidType: (listener: typeof typed) => (typed = listener), getModel: () => model, getOption: () => readOnly,
  getSelections: () => carets.map((caret) => ({ isEmpty: () => caret.empty ?? true, getPosition: () => caret })),
  pushUndoStop: () => steps.push("stop"), trigger: (_source: string, action: string) => steps.push(action),
  executeEdits(_source: string, edits: { range: { from: number; to: number }; text: string }[], caretsAfter: () => typeof carets) {
    for (const { range, text } of edits) line = line.slice(0, range.from - 1) + text + line.slice(range.to - 1);
    carets = caretsAfter();
    steps.push("edit");
  },
};
const monaco = {
  Range: class { constructor(_line: number, public from: number, _end: number, public to: number) {} },
  Selection: class { constructor(public lineNumber: number, public column: number) {} }, editor: { EditorOption: { readOnly: 1 } },
};
registerArrow(monaco, editor, () => { asked++; return new Promise((resolve) => (answer = resolve)); }, () => steps.push("step"));

// Types a "." after `text`, and more `meanwhile`, before clangd answers with `items`.
async function type(text: string, items: MemberItem[], meanwhile = () => {}) {
  line = `${text}.`;
  carets = [{ lineNumber: 1, column: line.length + 1 }];
  const done = typed(".");
  meanwhile();
  if (asked) answer(items);
  await done;
  return line;
}
const more = (text: string) => () => { line += text; carets = [{ lineNumber: 1, column: line.length + 1 }]; };
const pointer = [edit("->add(${1:Fl_Widget *w})", 6, 7), edit("->show()", 6, 7)];
const suggest = "editor.action.triggerSuggest";

beforeEach(() => {
  [language, readOnly, steps, asked, model] = ["cpp", false, [], 0, newModel()];
});

describe("typing a \".\" in C and C++", () => {
  it("writes \"->\" after a pointer, as an undo step of its own, and opens the list again", async () => {
    expect(await type("window", pointer)).toBe("window->");
    expect(carets).toEqual([{ lineNumber: 1, column: 9 }]);
    expect(steps).toEqual(["step", "stop", "edit", "stop", "step", suggest]);
    language = "c";
    expect(await type("window", pointer)).toBe("window->");
  });

  it("keeps the \".\" of objects, smart pointers and what clangd knows nothing of", async () => {
    expect(await type("window", [edit("show()", 7, 7)])).toBe("window.");
    expect(await type("window", [edit("get()", 7, 7), ...pointer])).toBe("window.");
    expect(await type("window", [])).toBe("window.");
    expect(steps).toEqual([]);
  });

  it("takes what was typed before the answer came along", async () => {
    expect(await type("window", pointer, more("sh"))).toBe("window->sh");
    expect([carets[0].column, steps.at(-1)]).toEqual([11, suggest]);
    // Past the name there is nothing to suggest.
    expect(await type("window", pointer, more("show();"))).toBe("window->show();");
    expect(steps.at(-1)).toBe("step");
  });

  it("changes nothing once the line, the caret or the file is another", async () => {
    expect(await type("window", pointer, () => { line = "other.x"; })).toBe("other.x");
    expect(await type("window", pointer, () => { carets = [{ lineNumber: 2, column: 8 }]; })).toBe("window.");
    expect(await type("window", pointer, () => { carets = [{ lineNumber: 1, column: 7 }]; })).toBe("window.");
    expect(await type("window", pointer, () => { carets = [{ lineNumber: 1, column: 8, empty: false }]; })).toBe("window.");
    expect(await type("window", pointer, () => { model = newModel(); })).toBe("window.");
    expect(steps).toEqual([]);
  });

  it("asks only for a \".\" typed with one caret in a C or C++ file that can be edited", async () => {
    language = "python";
    await type("window", pointer);
    [language, readOnly] = ["cpp", true];
    await type("window", pointer);
    readOnly = false;
    carets = [{ lineNumber: 1, column: 8 }, { lineNumber: 2, column: 8 }];
    await typed(".");
    carets = [{ lineNumber: 1, column: 8 }];
    await typed("w");
    expect(asked).toBe(0);
  });
});
