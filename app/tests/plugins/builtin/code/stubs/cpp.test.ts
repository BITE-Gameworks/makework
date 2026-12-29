import { describe, expect, it } from "vitest";
import { cppFixes, declarationOf } from "../../../../../src/plugins/builtin/code/stubs/cpp";
import type { AstNode } from "../../../../../src/plugins/builtin/code/stubs/cppTypes";
import { blanked } from "../../../../../src/plugins/builtin/code/stubs/scan";
import { project, rangeOf, type Asked } from "./project";

// A node of clangd's syntax tree (textDocument/ast) over a piece of the text; `about` is what clang says of it.
type Shape = [kind: string, find: string, about: string, children?: Shape[]];
const treeOf = (text: string, [kind, find, about, children]: Shape): AstNode => ({
  role: /^(Var|ParmVar|Function|CXXMethod)$/.test(kind) ? "declaration" : /^(Compound|Return|If|Decl)$/.test(kind) ? "statement" : /^(Enum|Record|Builtin)$/.test(kind) ? "type" : "expression",
  kind, arcana: about, range: rangeOf(text, find), children: children?.map((child) => treeOf(text, child)),
});

const header = `#pragma once
#include <string>

namespace ui {

struct Point { int x; };

class Panel {
public:
  Panel();
  static int count();

private:
  int width_ = 0;
};

class Widget {
public:
  virtual ~Widget() = default;
  virtual std::string name() const = 0;
  virtual bool hit(const Point &at, int depth = 0) = 0;
};

}
`;
const source = `#include "panel.h"

namespace ui {

Panel::Panel() {}

int Panel::count() {
  return 0;
}

}
`;
const main = `#include "panel.h"

struct Icon : ui::Widget {
  int size = 1;
};

// Starts it.
int main() {
  ui::Panel panel;
  int n = 2;
  double size = computeArea(n, 2.5);
  const char *title = panel.caption(n);
  ui::Panel::reset();
  Icon icon;
  return n;
}
`;
const files = { "main.cpp": main, "panel.h": header, "panel.cpp": source };
const body = main.slice(main.indexOf("int main()"), main.lastIndexOf("}") + 1);
const tree: Shape = ["Function", body, "FunctionDecl <> main 'int ()'", [["Compound", body.slice(body.indexOf("{")), "CompoundStmt", [
  ["Decl", "double size = computeArea(n, 2.5);", "DeclStmt", [["Var", "double size = computeArea(n, 2.5)", "VarDecl <> col:10 size 'double' cinit", [
    ["Recovery", "computeArea(n, 2.5)", "RecoveryExpr <> '<dependent type>' contains-errors lvalue", [
      ["UnresolvedLookup", "computeArea", "UnresolvedLookupExpr <> '<overloaded function type>' lvalue (ADL) = 'computeArea' empty"],
      ["DeclRef", "n, 2.5".slice(0, 1), "DeclRefExpr"], ["FloatingLiteral", "2.5", "FloatingLiteral <> 'double' 2.500000e+00"],
    ]]]]]],
  ["Decl", "const char *title = panel.caption(n);", "DeclStmt", [["Var", "const char *title = panel.caption(n)", "VarDecl <> col:15 title 'const char *' cinit", [
    ["Recovery", "panel.caption(n)", "RecoveryExpr <> '<dependent type>' contains-errors lvalue", [["DeclRef", "panel", "DeclRefExpr <> 'ui::Panel' lvalue Var 'panel' 'ui::Panel'"]]]]]]],
]]]];
const answer = ({ method, params, text }: Asked) => {
  if (method === "textDocument/ast") return treeOf(text, tree);
  if (method === "workspace/symbol") return params.query === "Panel" ? [{ name: "Panel", kind: 5, location: { uri: "file:///run/panel.h", range: rangeOf(header, "Panel {", "Panel") } }] : [];
  if (method === "textDocument/typeDefinition" || method === "textDocument/definition") {
    const line = text.split("\n")[params.position.line];
    return /Panel|panel/.test(line) ? [{ uri: "file:///run/panel.h", range: rangeOf(header, "Panel {", "Panel") }] : [];
  }
  return null;
};
const cpp = (open = "main.cpp", all: Record<string, string> = files) => project(all, open, { language: "cpp", answer });

describe("missing C++ code", () => {
  it("creates a function above the one that calls it, over its comment, with the types of the call", async () => {
    const p = cpp();
    const [fix] = await p.fixes(cppFixes, [p.error("Use of undeclared identifier 'computeArea'", "computeArea")]);
    expect(fix).toMatchObject({ title: "Create function 'computeArea'", kind: "quickfix", preferred: true });
    expect((await p.after(fix))["main.cpp"]).toBe(main.replace("// Starts it.", "static double computeArea(int n, double arg2) {\n  // TODO: implement\n  return {};\n}\n\n// Starts it."));
  });

  it("writes C as C, and guesses from the text when clangd has no tree", async () => {
    const text = "struct point { int x; };\nint main(void) {\n  struct point *p = 0;\n  int n = add(1, p);\n  show();\n  return n;\n}\n";
    const p = project({ "main.c": text }, "main.c", { language: "c" });
    const [add] = await p.fixes(cppFixes, [p.error("Call to undeclared function 'add'; ISO C99 and later do not support implicit function declarations", "add")]);
    expect((await p.after(add))["main.c"]).toContain("\n\nstatic int add(int arg1, struct point *p) {\n  // TODO: implement\n  return 0;\n}\n\nint main(void)");
    const [show] = await p.fixes(cppFixes, [p.error("Call to undeclared function 'show'; ISO C99 and later do not support implicit function declarations", "show")]);
    expect((await p.after(show))["main.c"]).toContain("static void show(void) {\n  // TODO: implement\n}\n\n");
  });

  it("creates a method in its header and its .cpp, or declares it only", async () => {
    const p = cpp();
    const fixes = await p.fixes(cppFixes, [p.error("No member named 'caption' in 'ui::Panel'", "caption")]);
    expect(fixes.map((fix) => fix.title)).toEqual(["Create method 'caption' in Panel (panel.h and panel.cpp)", "Declare 'caption' in Panel (panel.h)"]);
    const declared = header.replace("static int count();\n", "static int count();\n  const char *caption(int n);\n");
    expect(await p.after(fixes[0])).toEqual({
      "panel.h": declared,
      "panel.cpp": source.replace("  return 0;\n}\n", "  return 0;\n}\n\nconst char *Panel::caption(int n) {\n  // TODO: implement\n  return {};\n}\n"),
    });
    expect(await p.after(fixes[1])).toEqual({ "panel.h": declared });
  });

  it("makes a method called on the class static, and writes its body in the class without a .cpp", async () => {
    const p = cpp("main.cpp", { "main.cpp": main, "panel.h": header });
    const [fix] = await p.fixes(cppFixes, [p.error("No member named 'reset' in 'ui::Panel'", "reset")]);
    expect(fix.title).toBe("Create method 'reset' in Panel (panel.h)");
    expect((await p.after(fix))["panel.h"]).toContain("static int count();\n  static void reset() {\n    // TODO: implement\n  }\n\nprivate:");
  });

  it("declares a method that is defined but missing from its class", async () => {
    const text = `${source.trimEnd().slice(0, -1)}std::string Panel::text(int row, const std::string &pad) const {\n  return pad;\n}\n\n}\n`;
    const p = cpp("panel.cpp", { ...files, "panel.cpp": text });
    const [fix] = await p.fixes(cppFixes, [p.error("Out-of-line definition of 'text' does not match any declaration in 'ui::Panel'", "Panel::text", "text")]);
    expect(fix.title).toBe("Declare 'text' in Panel (panel.h)");
    expect((await p.after(fix))["panel.h"]).toContain("static int count();\n  std::string text(int row, const std::string &pad) const;\n\nprivate:");
  });

  it("implements an interface from the line that uses the class, with the interface's types in full", async () => {
    const p = cpp();
    const note = (name: string, line: string) => ({ message: `Unimplemented pure virtual method '${name}' in 'Icon'`, location: p.place("panel.h", line, name) });
    const error = p.error("Variable type 'Icon' is an abstract class", "Icon icon", "icon", {
      relatedInformation: [note("name", "virtual std::string name() const = 0;"), note("hit", "virtual bool hit(const Point &at, int depth = 0) = 0;")],
    });
    const [fix] = await p.fixes(cppFixes, [error]);
    expect(fix.title).toBe("Implement missing methods of 'Icon'");
    expect((await p.after(fix))["main.cpp"]).toContain([
      "  int size = 1;", "  std::string name() const override {", "    // TODO: implement", "    return {};", "  }", "",
      "  bool hit(const ui::Point &at, int depth) override {", "    // TODO: implement", "    return {};", "  }", "};",
    ].join("\n"));
  });

  it("creates the definition of a declaration, unless there is one", async () => {
    const declares = header.replace("static int count();", "static int count();\n  Point at(int index = 0) const;");
    const all = { ...files, "panel.h": declares };
    const only = (text: string, find: string) => project({ ...all, "panel.h": text }, "panel.h", { language: "cpp", answer: ({ method }) => (method === "textDocument/definition" ? [{ uri: "file:///run/panel.h", range: rangeOf(text, find) }] : null) });
    const p = only(declares, "at(int");
    const [fix] = await p.fixes(cppFixes, [], rangeOf(declares, "Point at(int", "at"));
    expect(fix).toMatchObject({ title: "Create definition of 'at' in panel.cpp", kind: "refactor.rewrite" });
    expect((await p.after(fix))["panel.cpp"]).toContain("  return 0;\n}\n\nPoint Panel::at(int index) const {\n  // TODO: implement\n  return {};\n}\n");
    const defined = only(declares, "count()");
    expect(await defined.fixes(cppFixes, [], rangeOf(declares, "count()", "count"))).toEqual([]);
    expect(await p.fixes(cppFixes, [], rangeOf(declares, "virtual std::string name", "name"))).toEqual([]);
  });

  it("offers nothing in classes of files outside the channel, for names that aren't called, or in other languages", async () => {
    const p = cpp("main.cpp", { "main.cpp": main });
    expect(await p.fixes(cppFixes, [p.error("No member named 'caption' in 'ui::Panel'", "caption")])).toEqual([]);
    expect(await p.fixes(cppFixes, [p.error("Use of undeclared identifier 'size'", "double size", "size")])).toEqual([]);
    const other = project(files, "main.cpp", { language: "rust", answer });
    expect(await other.fixes(cppFixes, [other.error("Use of undeclared identifier 'computeArea'", "computeArea")])).toEqual([]);
  });

  it("follows the file's own style", async () => {
    const text = "class Local\n{\n\tint* value;\n\n\tvoid run(int* at)\n\t{\n\t\tstep(at);\n\t}\n};\n";
    const p = project({ "main.cpp": text }, "main.cpp", { language: "cpp" });
    const fixes = await p.fixes(cppFixes, [p.error("Use of undeclared identifier 'step'", "step")]);
    expect(fixes.map((fix) => fix.title)).toEqual(["Create function 'step'", "Create method 'step' in Local", "Declare 'step' in Local"]);
    expect((await p.after(fixes[0]))["main.cpp"]).toBe(`static void step(int* at)\n{\n\t// TODO: implement\n}\n\n${text}`);
    expect((await p.after(fixes[1]))["main.cpp"]).toContain("\t}\n\tvoid step(int* at)\n\t{\n\t\t// TODO: implement\n\t}\n};");
  });

  it("reads past comments, strings and preprocessor lines, each in its place", () => {
    const text = 'int a = 1\'000; // {\n#define X { \\\n  {\nauto s = R"x(\n{)x", c = \'{\', *t = "\\"{"; /* {\n*/ }\n';
    const plain = blanked(text);
    expect(plain).toHaveLength(text.length);
    expect([...plain].flatMap((char, at) => (char === "\n" ? [at] : []))).toEqual([...text].flatMap((char, at) => (char === "\n" ? [at] : [])));
    expect(plain.replace(/[^{}]/g, "")).toBe("}");
  });

  it("reads declarations", () => {
    expect(declarationOf("virtual std::vector<int> all(std::map<int, int> by = {1, 2}, int (*f)(int) = nullptr) const noexcept = 0", "all"))
      .toEqual({ returns: "std::vector<int>", name: "all", params: ["std::map<int, int> by", "int (*f)(int)"], after: "const noexcept" });
    expect(declarationOf("[[nodiscard]] static const char *Panel::title() /* x */", "title")).toEqual({ returns: "const char *", name: "title", params: [], after: "" });
  });
});
