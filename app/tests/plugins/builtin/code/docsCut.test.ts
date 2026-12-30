// Pages cut into passages for a small model (code/docsCut.ts): at headings, between paragraphs, and around what they define.
import { describe, expect, it } from "vitest";
import { cutText, markdownPassages, webPassages } from "../../../../src/plugins/builtin/code/docsCut";
import { tokensOf } from "../../../../src/plugins/builtin/code/docsPassages";

const long = "It goes on like this for a while. ".repeat(60);
const cut = (text: string, title = "json") => markdownPassages({ title, text }, 5, "page:1");
const names = (text: string) => cut(text).map(({ from }) => from);

describe("a text", () => {
  it("is cut between paragraphs, and inside one that is too long", () => {
    const paragraph = "word ".repeat(60).trim();
    const parts = cutText([paragraph, paragraph, paragraph, "x".repeat(3000), ""].join("\n\n"), 200);
    expect(parts[0]).toBe(`${paragraph}\n\n${paragraph}`);
    expect(parts.every((part) => tokensOf(part) <= 200)).toBe(true);
    expect(parts.join("").replaceAll(/\s/g, "")).toHaveLength(60 * 4 * 3 + 3000);
    expect(cutText("")).toEqual([]);
    expect(cutText(`## Heading\n\n${"x".repeat(1000)}`, 200)[0]).toMatch(/^## Heading\n\nxxx/);
  });

  it("keeps code in fences whole", () => {
    const code = `\`\`\`ts\n${"const a = 1;\n\n".repeat(50)}\`\`\``;
    expect(cutText(`Before.\n\n${code}\n\nAfter.`, 100)).toEqual(["Before.", code, "After."]);
  });
});

describe("a page", () => {
  it("stays whole when it is short, and is cut at its headings when it isn't", () => {
    expect(cut("# json\n\nReads and writes.")).toMatchObject([{ key: "5/page:1", from: "json", at: { channel: 5, item: "page:1", section: null }, path: [], part: 0 }]);
    const found = cut(`# json\n\n## Reading\n\n${long}\n\n## Writing\n\nIt writes what it is given, and nothing more than that.`);
    expect(found.map(({ from }) => from)).toEqual(["json > Reading (1)", "json > Reading (2)", "json > Writing"]);
    expect(found[1]).toMatchObject({ key: "5/page:1\nReading\t2", part: 1 });
    expect(found[2]).toMatchObject({ at: { section: "Writing" }, path: ["Writing"], part: 0 });
  });

  it("is cut around the functions it lists, each with what is said below it", () => {
    const page = "Some words first, on what it is all about and who it is for.\n\n- `json.dump(obj, fp)`\n\n  Writes *obj* to a file.\n\n- `json.loads(s)`\n\n  Reads *s*.\n\nAnd some more words after it, for those who read on.";
    expect(names(page)).toEqual(["json", "json > json.dump", "json > json.loads", "json"]);
    expect(new Set(cut(page).map(({ key }) => key)).size).toBe(4);
    expect(cut(page)[1]).toMatchObject({ text: "- `json.dump(obj, fp)`\n\n  Writes *obj* to a file.", path: ["json.dump"] });
  });

  it("goes on inside a class that is too long, and leaves lists of other things alone", () => {
    const page = `- \`class pool.Pool(size)\`\n\n  ${long}\n\n  - \`Pool.map(run, items)\`\n\n    Runs it for each item.`;
    expect(names(page)).toContain("json > pool.Pool > Pool.map");
    expect(names("- `size`: how many\n- `name`: what for\n- `map()` runs it\n\nMore about them.")).toEqual(["json"]);
    // A name without a description is no passage of its own.
    expect(names("- `json.dump(obj)`\n\nAbove is one that is only listed, without a word on it.")).not.toContain("json > json.dump");
  });
});

describe("a page of the web", () => {
  it("is cut at its headings, and not at comments in its code", () => {
    const found = webPassages("Kit", "https://kit.dev", `Menu\n\n# Kit\n\n${long}\n\n## Buttons\n\nA button runs its callback once it is clicked.\n\n\`\`\`\n# makes one\nbutton()\n\`\`\`\n\n## Boxes\n\nA box is drawn around what it holds, in the colors of the theme.`);
    expect(found.map(({ from }) => from)).toEqual(["Kit > Kit > Introduction (1)", "Kit > Kit > Introduction (2)", "Kit > Kit > Buttons", "Kit > Kit > Boxes"]);
    expect(found[2]).toMatchObject({ key: "web https://kit.dev\nKit\nButtons", web: "https://kit.dev", path: ["Kit", "Buttons"], text: expect.stringContaining("# makes one") });
    expect(found.every(({ at }) => at === undefined)).toBe(true);
  });

  it("is cut between paragraphs where they aren't known", () => {
    const found = webPassages("Kit", "https://kit.dev", Array.from({ length: 4 }, () => long.slice(0, 700)).join("\n\n"));
    expect(found.map(({ key }) => key)).toEqual(["web https://kit.dev\t1", "web https://kit.dev\t2"]);
    expect(found[0]).toMatchObject({ from: "Kit (1)", web: "https://kit.dev", path: [] });
  });
});
