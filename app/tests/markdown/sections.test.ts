// A page cut at its headings (markdown/sections.ts): what each section holds, and names that outlast edits elsewhere.
import { describe, expect, it } from "vitest";
import { findSection, holds, sectionPath, sectionsOf, type Section } from "../../src/markdown/sections";

const page = `# useState

A hook that adds a state variable.

## Reference

Call it at the top level.

### Parameters

- \`initialState\`: the value at first.

### Returns

An array of two.

## Usage

### Example

\`\`\`js
// ## not a heading
const [age, setAge] = useState(28);
\`\`\`

### Example

Another.
`;
const drawn = (sections: Section[], depth = 0): string[] => sections.flatMap((s) => [`${"  ".repeat(depth)}${s.title}`, ...drawn(s.inside, depth + 1)]);
const at = (text: string, key: string) => findSection(sectionsOf(text), key);

describe("a page's sections", () => {
  it("are what is under its title, with what comes before the first heading of each", () => {
    expect(drawn(sectionsOf(page))).toEqual([
      "Introduction", "Reference", "  Introduction", "  Parameters", "  Returns", "Usage", "  Example", "  Example",
    ]);
  });

  it("run to the next heading of their level or above", () => {
    expect(at(page, "Reference")!.text).toMatch(/^## Reference\n\nCall it[\s\S]+### Returns\n\nAn array of two\.$/);
    expect(at(page, "Reference\nParameters")!.text).toBe("### Parameters\n\n- `initialState`: the value at first.");
    expect(at(page, "")!.text).toBe("# useState\n\nA hook that adds a state variable.");
    expect(at(page, "Reference\n")!.text).toBe("## Reference\n\nCall it at the top level.");
  });

  it("hold every part of the page once", () => {
    const leaves = (sections: Section[]): Section[] => sections.flatMap((s) => (s.inside.length ? leaves(s.inside) : [s]));
    const words = (text: string) => text.split(/\s+/).filter(Boolean);
    const parts = leaves(sectionsOf(page)).flatMap((s) => words(s.text));
    // Only the heading of a section without text of its own belongs to none of its parts.
    expect(words(page).filter((word) => word !== "##" && word !== "Usage")).toEqual(parts.filter((word) => word !== "##"));
  });

  it("leave out headings in code, lists and quotes", () => {
    expect(drawn(sectionsOf("## A\n\n```md\n## no\n```\n\n- item\n  ## no\n\n> ## no\n\n## B\n\ntext"))).toEqual(["A", "B"]);
  });

  it("tell headings alike apart by their number", () => {
    expect(at(page, "Usage\nExample")!.text).toContain("useState(28)");
    expect(at(page, "Usage\nExample\t2")!.text).toBe("### Example\n\nAnother.");
    expect(sectionPath("Usage\nExample\t2")).toBe("Usage > Example (2)");
    expect(sectionPath("Reference\n")).toBe("Reference > Introduction");
  });

  it("keep their names while other parts change", () => {
    const edited = page.replace("# useState", "# The useState hook").replace("## Reference", "New first text.\n\n## Before\n\nx\n\n## Reference").replace("Another.", "");
    expect(at(edited, "Reference\nParameters")!.text).toBe(at(page, "Reference\nParameters")!.text);
    expect(at(page.replace("### Parameters", "### Arguments"), "Reference\nParameters")).toBeUndefined();
    // Marks in a heading are no part of its name.
    expect(at(page.replace("### Returns", "### **Returns** ###"), "Reference\nReturns")).toBeDefined();
  });

  it("are none for a page without headings or with only its title", () => {
    expect(sectionsOf("Just text.")).toEqual([]);
    expect(sectionsOf("# Title\n\nJust text.")).toEqual([]);
    expect(sectionsOf("")).toEqual([]);
  });

  it("start at any level, also without a title above them", () => {
    expect(drawn(sectionsOf("Intro.\n\n### Deep\n\na\n\n## Top\n\nb\n\n#### Far down\n\nc"))).toEqual(["Introduction", "Deep", "Top", "  Introduction", "  Far down"]);
    expect(drawn(sectionsOf("# One\r\n\r\na\r\n\r\n# Two\r\n\r\nb"))).toEqual(["One", "Two"]);
    expect(drawn(sectionsOf("## <br>\n\na\n\n## `<Suspense>`\n\nb"))).toEqual(["Untitled", "<Suspense>"]);
  });

  it("stay quick on a long page made to be slow", () => {
    const started = performance.now();
    sectionsOf(`# T\n\n${"## Same\n\ntext\n\n".repeat(20_000)}`);
    sectionsOf(`## ${"![".repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

it("knows what a section holds by their names", () => {
  expect(holds(null, "Usage")).toBe(true);
  expect(holds("Usage", "Usage\nExample")).toBe(true);
  expect(holds("Usage", "Usage more")).toBe(false);
  expect(holds("Usage", null)).toBe(false);
  // An introduction holds nothing else.
  expect(holds("", "Usage")).toBe(false);
  expect(holds("Usage\n", "Usage\nExample")).toBe(false);
});
