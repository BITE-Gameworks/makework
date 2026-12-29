import { describe, expect, it } from "vitest";
import { blankedPython, pythonFixes, withKnownTypes } from "../../../../../src/plugins/builtin/code/stubs/python";
import { project, type Asked } from "./project";

const main = `from shapes import Shape
import shapes


class Circle(Shape):
    def grow(self, by):
        self.shrink(by, times=2)


# Runs it.
async def main():
    c = Circle()
    data = await fetch(c, 3)
    Circle.make("x")
    shapes.build(data)
`;
const shapes = `from abc import ABC, abstractmethod
from typing import Any


class Shape(ABC):
    @abstractmethod
    def area(self) -> float: ...

    @property
    @abstractmethod
    def name(self) -> str: ...

    @abstractmethod
    async def draw(self, x: int, *, color: str = "red", more: Any = None) -> None:
        pass

    def ready(self) -> bool:
        return True
`;
const files = { "main.py": main, "shapes.py": shapes };
const define = ({ method, text, params }: Asked) => {
  if (method !== "textDocument/definition") return null;
  const line = text.split("\n")[params.position.line];
  return /shapes|Shape/.test(line) ? [{ uri: "file:///run/shapes.py", range: { start: { line: 4, character: 6 }, end: { line: 4, character: 11 } } }] : null;
};
const python = (open: Record<string, string> = files) => project(open, "main.py", { language: "python", answer: define, indent: "    " });

describe("missing Python code", () => {
  it("creates a function above the one that calls it, over its comment, async where it is awaited", async () => {
    const p = python();
    const [fix] = await p.fixes(pythonFixes, [p.error('"fetch" is not defined', "fetch(c, 3)", "fetch")]);
    expect(fix).toMatchObject({ title: "Create function 'fetch'", preferred: true });
    expect((await p.after(fix))["main.py"]).toContain("times=2)\n\n\nasync def fetch(c, arg2):\n    raise NotImplementedError\n\n\n# Runs it.\nasync def main():");
  });

  it("creates a method at the end of the class, and a class method for a call on the class", async () => {
    const p = python();
    const [method] = await p.fixes(pythonFixes, [p.error('Cannot access attribute "shrink" for class "Circle*"\n  Attribute "shrink" is unknown', "self.shrink", "shrink")]);
    expect(method.title).toBe("Create method 'shrink' in Circle");
    expect((await p.after(method))["main.py"]).toContain("times=2)\n\n    def shrink(self, by, times):\n        raise NotImplementedError\n\n\n# Runs it.");
    const [onClass] = await p.fixes(pythonFixes, [p.error('Cannot access attribute "make" for class "type[Circle]"', "Circle.make", "make")]);
    expect((await p.after(onClass))["main.py"]).toContain("    @classmethod\n    def make(cls, arg1):\n        raise NotImplementedError\n");
  });

  it("creates a function missing from another file of the channel", async () => {
    const p = python();
    const [fix] = await p.fixes(pythonFixes, [p.error('"build" is not a known attribute of module "shapes"', "shapes.build", "build")]);
    expect(fix.title).toBe("Create function 'build' in shapes.py");
    expect(await p.after(fix)).toEqual({ "shapes.py": `${shapes}\n\ndef build(data):\n    raise NotImplementedError\n` });
  });

  it("implements the abstract methods of a base class in another file, without types this file doesn't know", async () => {
    const p = python();
    const [fix] = await p.fixes(pythonFixes, [p.error('Cannot instantiate abstract class "Circle"\n    "Shape.area" is not implemented\n    "Shape.name" is not implemented\n    and 1 more...', "= Circle()", "Circle()")]);
    expect(fix.title).toBe("Implement missing methods of 'Circle'");
    const text = (await p.after(fix))["main.py"];
    expect(text).toContain([
      "    def area(self) -> float:", "        raise NotImplementedError", "", "    @property", "    def name(self) -> str:", "        raise NotImplementedError", "",
      '    async def draw(self, x: int, *, color: str = "red", more=None) -> None:', "        raise NotImplementedError", "", "",
    ].join("\n"));
    expect(text).not.toContain("def ready");
  });

  it("puts methods in the place of a body that is only pass", async () => {
    const p = python({ ...files, "main.py": "class Empty:\n    pass\n\n\nEmpty().fill(1)\n" });
    const [fix] = await p.fixes(pythonFixes, [p.error('Cannot access attribute "fill" for class "Empty"', "fill")]);
    expect((await p.after(fix))["main.py"]).toBe("class Empty:\n    def fill(self, arg1):\n        raise NotImplementedError\n\n\nEmpty().fill(1)\n");
  });

  it("offers nothing for a name that isn't called, a class, or a class outside the channel", async () => {
    const p = project({ "main.py": "print(total)\nThing(1)\nimport os\nos.path.nothing(2)\n" }, "main.py", { language: "python", answer: () => [{ uri: "file:///usr/lib/python3/posixpath.py", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } }] });
    for (const error of [p.error('"total" is not defined', "total"), p.error('"Thing" is not defined', "Thing"), p.error('"nothing" is not a known attribute of module "posixpath"', "nothing")]) {
      expect(await p.fixes(pythonFixes, [error])).toEqual([]);
    }
  });

  it("reads past comments and strings", () => {
    expect(blankedPython('a = "x(" # )\nb = """1\n2"""\n')).toBe('a = "  "    \nb = "   \n   "\n');
    const source = { uri: "", text: "import typing\n", code: "import typing\n", unit: "    " };
    expect(withKnownTypes("def f(self, a: typing.Any, b: Other = 1) -> Other", source)).toBe("def f(self, a: typing.Any, b=1)");
  });
});
