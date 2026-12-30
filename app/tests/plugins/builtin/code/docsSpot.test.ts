// What the code at the caret is about (code/docsSpot.ts): names of the line and of what is said above it, before all others.
import { describe, expect, it } from "vitest";
import { spotOf } from "../../../../src/plugins/builtin/code/docsSpot";
import { code, program } from "./fakeDocs";

const spot = (text: string, language = "cpp") => spotOf(code(text, language));
// The names that start a search, the weightiest first.
const about = (text: string, language?: string) => spot(text, language).names.filter(({ direct }) => direct).sort((a, b) => b.weight - a.weight).map(({ written }) => written);
const weight = (text: string, name: string) => spot(text).names.find(({ written }) => written === name)?.weight;

describe("the line", () => {
  it("is about what the comment above it names, not about what is done with it", () => {
    expect(about("box->show();\n\n// create a button\n|")).toEqual(["button"]);
    expect(about("//create a button\n|")).toEqual(["button"]);
    expect(about("# add a slider for the volume\n|", "python")).toEqual(["slider", "volume"]);
    // "check" says which button, but would fit anything by itself.
    expect(about("// add a check button\n|")).toEqual(["button"]);
    expect([...spot("// add a check button\n|").helpers.keys()]).toEqual(["check"]);
  });

  it("is about the call the caret is in most of all", () => {
    expect(about("volume->bounds(|)")[0]).toBe("bounds");
    expect(about("add(new Fl_Slider(10, |));")[0]).toBe("Fl_Slider");
    expect(about("if (|)")).toEqual([]);
  });

  it("goes by where a variable comes from", () => {
    const text = "Fl_Choice* sizes = new Fl_Choice(10, 90, 100, 25);\nint other = 1;\nint more = 2;\nsizes->add(|";
    expect(about(text)).toEqual(["Fl_Choice"]);
    expect([...spot(text).helpers.keys()]).toContain("add");
    // A name that is only begun comes from nowhere yet, though others begin the same.
    expect(about("Fl_Box* box = new Fl_Box(10, 50, 100, 30);\nwindow->add(box);\n\nFl|")).toEqual(["Fl"]);
  });

  it("is about the line before while it is still empty, and about nothing below an empty file", () => {
    expect(about("Fl_Button* ok = new Fl_Button(0, 0, 80, 30);\n|")).toContain("Fl_Button");
    expect(about("|")).toEqual([]);
    expect(about("int total = 1;\n|")).toEqual(["total"]);
  });

  it("says less with each name beside the point", () => {
    expect(weight("// draw a line across the widget\n|", "line")!).toBeGreaterThan(weight("// draw a line across the widget\n|", "widget")!);
    expect(weight("// text editor with a buffer\n|", "buffer")).toBe(weight("// text editor with a buffer\n|", "text"));
  });

  it("knows which name is still being written", () => {
    expect(spot("Fl_But|").begun).toBe("Fl_But");
    expect([spot("Fl_Button |").begun, spot("Fl_But|ton").begun, spot("Fl|").begun]).toEqual([null, null, null]);
  });
});

describe("a docs: comment", () => {
  it("counts like the line where it is close, and a little from further away", () => {
    const lines = (count: number) => "\n".concat("int a = b;\n".repeat(count));
    expect(about(`// docs: solid createResource${lines(3)}|`, "typescript")).toEqual(expect.arrayContaining(["solid", "createResource"]));
    const far = spot(`// docs: solid createResource${lines(40)}|`, "typescript").names;
    expect(far.find(({ written }) => written === "createResource")).toMatchObject({ direct: false, weight: 0.4 });
  });

  it("takes every word as it is", () => expect(about("// docs: create new window\n|")).toEqual(["create", "new", "window"]));
});

describe("the file", () => {
  it("shows what it uses, with how many lines do, but not what strings and comments say", () => {
    const { used } = spotOf(program("// create a button\n|"));
    const lines = Object.fromEntries(used.map((name) => [name.written, name.lines]));
    expect(lines).toMatchObject({ Fl_Window: 2, Fl_Box: 2, box: 2, window: 3 });
    expect(Object.keys(lines)).not.toEqual(expect.arrayContaining(["Hello"]));
    expect(Object.keys(lines)).not.toEqual(expect.arrayContaining(["button"]));
  });

  it("is read in a moment, however long it is, with the imports at its top", () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `  const value${i} = compute(first, second); // of all of them\n`).join("");
    const started = performance.now();
    const { used } = spotOf({ language: "typescript", before: `import { createResource } from "solid-js";\n${lines}`, after: lines });
    expect(performance.now() - started).toBeLessThan(200);
    expect(used.map(({ written }) => written)).toEqual(expect.arrayContaining(["createResource", "value19999"]));
  });

  it("is read by its language, also right after another one", () => {
    const names = (language: string) => spot("# a button\nx = 1\n|", language).used.map(({ written }) => written);
    expect([names("python"), names("cpp")]).toEqual([["python"], ["button", "cpp"]]);
  });
});

it("a text for people is all words", () => expect(about("## Steps\n\nCreate a button\n|", "markdown")).toEqual(["button"]));
