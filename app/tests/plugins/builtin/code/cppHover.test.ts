import { describe, expect, it } from "vitest";
import { constructorCall, constructorText, isClass, signatureDocs, signatureFirst, usefulSignatures, type LspSignature } from "../../../../src/plugins/builtin/code/cppHover";

// As clangd 23 writes them.
const hover = (kind: string, name: string, body: string, code: string) => `### ${kind} \`${name}\`\n\n---\n${body && `${body}\n\n---\n`}\`\`\`cpp\n${code}\n\`\`\``;
const add = hover("instance-method", "add", "→ `void`\n\nParameters:\n\n- `Fl_Widget * w`\n\nAdds a child.", "// In Fl_Group\npublic: void add(Fl_Widget *w)");
const rename = hover("instance-method", "rename",
  "→ `bool`\n\nParameters:\n\n- `const char * my_long_name`\n- `int * a_b_c = nullptr`\n\nGives it a name.  \n\\\\param[in] my_long_name the \\*name\\*  \nit has  \n\\\\param[out] a_b_c what it was  \n\\\\return true when it worked\n\nMore about it.",
  "public: bool rename(const char *my_long_name, int *a_b_c = nullptr)");
const fenced = (code: string) => `\`\`\`cpp\n${code}\n\`\`\``;

describe("hovering C and C++", () => {
  it("shows a function's signature, then its parameters, what it returns and the documentation", () => {
    expect(signatureFirst(add)).toBe(`${fenced("// In Fl_Group\npublic: void add(Fl_Widget *w)")}\n\n**Parameters**\n\n- \`Fl_Widget * w\`\n\n**Returns** nothing\n\nAdds a child.`);
  });

  it("puts what the documentation says about parameters and the result beside them", () => {
    expect(signatureFirst(rename)).toBe([
      fenced("public: bool rename(const char *my_long_name, int *a_b_c = nullptr)"),
      "**Parameters**", "- `const char * my_long_name`: the \\*name\\* it has\n- `int * a_b_c = nullptr`: what it was",
      "**Returns** `bool`: true when it worked", "Gives it a name.", "More about it.",
    ].join("\n\n"));
    const inline = hover("instance-method", "child", "→ `int *`\n\nParameters:\n\n- `int at`\n\n@brief One. @tparam T kind @param at where @param @param gone unknown @return the thing @note Careful.", "int *child(int at)");
    expect(signatureFirst(inline)).toBe(`${fenced("int *child(int at)")}\n\n**Parameters**\n\n- \`int at\`: where\n\n**Returns** \`int *\`: the thing\n\n@brief One. @tparam T kind @param @param gone unknown @note Careful.`);
  });

  it("says nothing of a result for constructors", () => {
    const text = signatureFirst(hover("constructor", "Fl_Window", "Parameters:\n\n- `int w`\n- `int h`", "public: Fl_Window(int w, int h)"));
    expect(text).toBe(`${fenced("public: Fl_Window(int w, int h)")}\n\n**Parameters**\n\n- \`int w\`\n- \`int h\``);
  });

  it("starts with the declaration of everything else too, and keeps what that doesn't say", () => {
    expect(signatureFirst(hover("class", "Fl_Window", "A window.", "class Fl_Window : public Fl_Group {}"))).toBe(`${fenced("class Fl_Window : public Fl_Group {}")}\n\nA window.`);
    expect(signatureFirst(hover("struct", "Plain", "", "struct Plain {}"))).toBe(fenced("struct Plain {}"));
    const included = "### class `Fl_Box`\n\nprovided by `\"Fl_Box.h\"`\n\n---\nA box.\n\n---\n```cpp\nclass Fl_Box {}\n```";
    expect(signatureFirst(included)).toBe(`${fenced("class Fl_Box {}")}\n\nA box.\n\nprovided by \`"Fl_Box.h"\``);
    expect(signatureFirst(hover("param", "w", "Type: `int`", "// In resize\nint w"))).toBe(`${fenced("// In resize\nint w")}\n\nparam \`w\`\n\nType: \`int\``);
  });

  it("reads how older versions of clangd put it, and leaves what it doesn't know", () => {
    const older = "### function `area`  \n\n---\n→ `int`  \nParameters:  \n- `int width`\n- `int height = 2`\n\n---\n```cpp\nint area(int width, int height = 2)\n```";
    expect(signatureFirst(older)).toBe(`${fenced("int area(int width, int height = 2)")}\n\n**Parameters**\n\n- \`int width\`\n- \`int height = 2\`\n\n**Returns** \`int\``);
    expect(signatureFirst("Some text without a declaration.")).toBe("Some text without a declaration.");
  });

  it("knows a class from the rest", () => {
    expect([hover("class", "A", "", "class A {}"), hover("type-alias", "A", "", "using A = B"), add, "text"].map(isClass)).toEqual([true, true, false, false]);
  });
});

// Labels with the places of their parameters, as clangd gives them.
function signature(name: string, parameters: string[], documentation?: string): LspSignature {
  let at = name.length + 1;
  const places = parameters.map((parameter) => { const from = at; at += parameter.length + 2; return { label: [from, from + parameter.length] as [number, number] }; });
  return { label: `${name}(${parameters.join(", ")})`, parameters: places, ...(documentation && { documentation }) };
}
const sized = signature("Fl_Window", ["int w", "int h", "const char *title = nullptr"], "Creates a window of a size.  \n@param w how wide");
const placed = signature("Fl_Window", ["int x", "int y", "int w", "int h", "const char *title = nullptr"]);
const [moved, copied] = [signature("Fl_Window", ["Fl_Window &&"]), signature("Fl_Window", ["const Fl_Window &other"])];
const constructors = [moved, copied, sized, placed];
const text = (signatures: LspSignature[], count: number) => constructorText(signatures, count, String);

describe("the constructor of a call", () => {
  it("finds where the call ends and counts its arguments", () => {
    const call = (after: string) => { const found = constructorCall(after); return found && [after.slice(0, found.close), found.count]; };
    expect(call("(200, 200, 300, 300);")).toEqual(["(200, 200, 300, 300", 4]);
    expect(call("(1, 2, \")\");")).toEqual(["(1, 2, \")\"", 3]);
    expect(call(" (size(1, 2) /* , */, {3, 4});")).toEqual([" (size(1, 2) /* , */, {3, 4}", 2]);
    expect(call("<std::pair<int, int>>(3);")).toEqual(["<std::pair<int, int>>(3", 1]);
    expect(call("();")).toEqual(["(", 0]);
    for (const after of ["* window;", " window(1, 2);", "{5, 6};", "(1, 2", "<int> other;", "<int", "", "::find(1);"]) expect(constructorCall(after)).toBeNull();
  });

  it("is the one that takes that many arguments, with its parameters and documentation", () => {
    expect(text(constructors, 3)).toBe(`${fenced(sized.label)}\n\n**Parameters**\n\n- \`int w\`: how wide\n- \`int h\`\n- \`const char *title = nullptr\`\n\nCreates a window of a size.`);
    expect(text([placed], 4)).toContain(placed.label);
  });

  it("is a list when several do, and nothing when only copying is left", () => {
    expect(text(constructors, 4)).toBe(fenced(`${sized.label}\n${placed.label}`));
    expect(text([moved, copied], 1)).toBe("");
    expect(text([], 1)).toBe("");
    expect(text([signature("Many", ["A &&all..."])], 0)).toContain("Many(A &&all...)");
  });

  it("leaves copying out of the popup while there are others", () => {
    const holder = signature("Holder", ["const Holder<T> &other"]);
    expect(usefulSignatures(constructors)).toEqual([sized, placed]);
    expect(usefulSignatures([holder])).toEqual([holder]);
    expect(usefulSignatures([holder, signature("Holder", ["HolderOptions &options"])])).toHaveLength(1);
    expect(usefulSignatures([{ label: "same(same &a) -> int", parameters: [{ label: "same &a" }] }, sized])).toHaveLength(2);
  });

  it("gives each parameter its own documentation in the popup", () => {
    expect(signatureDocs(sized, String(sized.documentation))).toEqual({ docs: "Creates a window of a size.", parameters: ["how wide", "", ""] });
    expect(signatureDocs({ label: "find(int id) -> int", parameters: [{ label: "int id" }] }, "Finds one. \\\\param id its number \\\\returns the window")).toEqual({ docs: "Finds one.\n\n**Returns** the window", parameters: ["its number"] });
  });
});
