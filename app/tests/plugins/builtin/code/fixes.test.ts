import { describe, expect, it } from "vitest";
import { bodyIn, edited, fileEditsOf, serverFixes, tidyStubs } from "../../../../src/plugins/builtin/code/fixes";
import { project, uriOf, type Asked } from "./stubs/project";

const at = (line: number, character: number, endLine = line, endCharacter = character) => ({ start: { line, character }, end: { line: endLine, character: endCharacter } });

describe("a fix's edits", () => {
  it("apply together, whatever their order, and in the order given at one place", () => {
    expect(edited("one\ntwo\nthree", [{ range: at(0, 0), newText: "a" }, { range: at(2, 0, 2, 5), newText: "3" }, { range: at(0, 0), newText: "b" }, { range: at(1, 3), newText: "!" }])).toBe("abone\ntwo!\n3");
  });
  it("end lines as the file does", () => {
    expect(edited("a\r\nb\r\n", [{ range: at(1, 0), newText: "x\ny\r\n" }])).toBe("a\r\nx\r\ny\r\nb\r\n");
    expect(edited("a\nb\n", [{ range: at(1, 0), newText: "x\r\n" }])).toBe("a\nx\nb\n");
  });
  it("come from both forms servers send them in", () => {
    const edit = { range: at(0, 0), newText: "x" };
    expect(fileEditsOf({ changes: { "file:///a": [edit], "file:///b": [] } })).toEqual([{ uri: "file:///a", edits: [edit] }]);
    expect(fileEditsOf({ documentChanges: [{ textDocument: { uri: "file:///a", version: 1 }, edits: [edit] }, { textDocument: { uri: "file:///a", version: 1 }, edits: [edit] }], changes: { "file:///c": [edit] } }))
      .toEqual([{ uri: "file:///a", edits: [edit, edit] }]);
  });
  it("say where to go on writing", () => {
    expect(bodyIn("int a() {\n  // TODO: implement\n}")).toBe(12);
    expect(bodyIn("import x")).toBeNull();
  });
  it("lose the line clangd puts in new overrides to stop the build", () => {
    const stub = (type: string, name: string) => `  ${type} ${name}() const override {\n    // TODO: Implement this pure virtual method.\n    static_assert(false, "Method \`${name}\` is not implemented.");\n  }\n`;
    expect(tidyStubs(stub("std::string", "name") + stub("void", "draw") + stub("const int &", "value"))).toBe(
      "  std::string name() const override {\n    // TODO: implement\n    return {};\n  }\n  void draw() const override {\n    // TODO: implement\n  }\n  const int & value() const override {\n    // TODO: implement\n  }\n");
  });
});

describe("a language server's fixes", () => {
  const text = "fn main() {\n    missing(2);\n}\n";
  const edit = { changes: { [uriOf("main.rs")]: [{ range: at(2, 1), newText: "\n\nfn missing() {}" }] } };
  const rust = (actions: unknown[], resolved?: unknown) => project({ "main.rs": text }, "main.rs", {
    language: "rust", answer: ({ method, params }: Asked) => (method === "textDocument/codeAction" ? actions : method === "codeAction/resolve" ? { ...params, edit: resolved } : null),
  });

  it("are its quick fixes, and on an error its unlabelled Generate function; refactorings are left out", async () => {
    const actions = [
      { title: "Import `a::missing`", kind: "quickfix", isPreferred: true, edit }, { title: "Generate missing function", kind: "", edit }, { title: "Extract into function", kind: "refactor.extract", edit },
      { title: "Generate `Default` impl", kind: "", edit }, { title: "Not now", kind: "quickfix", disabled: { reason: "no" }, edit },
    ];
    const p = rust(actions);
    const error = p.error("cannot find function `missing` in this scope", "missing");
    expect((await p.fixes(serverFixes, [error])).map(({ title, preferred }) => [title, preferred])).toEqual([["Import `a::missing`", true], ["Generate missing function", false]]);
    // With the caret somewhere else, generating a function is no repair.
    expect((await p.fixes(serverFixes, [error], at(0, 0))).map((fix) => fix.title)).toEqual(["Import `a::missing`"]);
  });

  it("are what isn't a refactoring, from a server that names no kinds", async () => {
    const p = rust(["Fix typo 'Missing' - Change 'Missing' to 'Mission'.", "Extract method", "Generate method 'Missing'", "Introduce local", "using System.Text;"].map((title) => ({ title, data: {} })));
    const error = p.error("The name 'Missing' does not exist in the current context", "missing");
    expect((await p.fixes(serverFixes, [error])).map((fix) => fix.title)).toEqual(["Generate method 'Missing'", "using System.Text;", "Fix typo 'Missing' - Change 'Missing' to 'Mission'."]);
    expect(await p.fixes(serverFixes, [error], at(0, 0))).toEqual([]);
  });

  it("are asked for with the whole error at a bare caret, else with what is selected", async () => {
    const ranges: unknown[] = [];
    const p = project({ "main.rs": text }, "main.rs", { language: "rust", answer: ({ params }) => { ranges.push(params.range); return []; } });
    const [all, name] = [p.error("Wrong call", "missing(2)"), p.error("Unknown name", "missing(2)", "missing")];
    const { start, end } = name.range;
    await p.fixes(serverFixes, [all, name], { start, end: start });
    await p.fixes(serverFixes, [all, name], { start, end: { ...start, character: start.character + 2 } });
    await p.fixes(serverFixes, [{ ...name, range: { start, end: { line: end.line + 1, character: 0 } } }], { start, end: start });
    expect(ranges).toEqual([name.range, { start, end: { ...start, character: start.character + 2 } }, { start, end: start }]);
  });

  it("are asked for their edit when one is picked, not before", async () => {
    const asked: string[] = [];
    const p = project({ "main.rs": text }, "main.rs", { language: "rust", answer: ({ method, params }) => {
      asked.push(method);
      return method === "textDocument/codeAction" ? [{ title: "Generate missing function", data: { id: 3 } }] : method === "codeAction/resolve" ? { ...params, edit } : null;
    } });
    const [fix] = await p.fixes(serverFixes, [p.error("cannot find function", "missing")]);
    expect(asked).toEqual(["textDocument/codeAction"]);
    expect(await p.after(fix)).toEqual({ "main.rs": `${text.trimEnd()}\n\nfn missing() {}\n` });
    expect(asked).toEqual(["textDocument/codeAction", "codeAction/resolve"]);
  });
});
