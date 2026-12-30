// Which documentation goes along with a place in the code (code/docsFocus.ts): what fits the line, more of what comes up
// often, and nothing where nothing fits.
import { beforeAll, describe, expect, it } from "vitest";
import { choose, covers, fittingPassages, linesWith, type Choice, type Fitting } from "../../../../src/plugins/builtin/code/docsFocus";
import { createOpener, makeShelf, type Shelf } from "../../../../src/plugins/builtin/code/docsIndex";
import { spotOf, type CodeAround } from "../../../../src/plugins/builtin/code/docsSpot";
import { code, own, pagesOf, program, readFrom, widgets } from "./fakeDocs";

const read = readFrom(widgets, own);
let kit: Shelf, handbook: Shelf;
const open = createOpener(read);
beforeAll(async () => {
  kit = await makeShelf(pagesOf(widgets, 5), read, "site");
  handbook = await makeShelf(pagesOf(own, 5), read, "channel");
});
const fit = (at: CodeAround) => fittingPassages([handbook, kit], open, spotOf(at));
const pick = (found: Fitting[], choice: Partial<Omit<Choice, "used">> & { used?: number } = {}) => {
  const { used = 1, ...rest } = choice;
  return choose(found, { used: () => used, allowed: () => true, favored: () => false, current: [], limit: null, ...rest });
};
const names = (found: readonly Fitting[]) => found.map(({ passage }) => passage.from.replace("Kit 1.4: ", ""));
const picked = async (at: CodeAround, choice?: Parameters<typeof pick>[1]) => names(pick(await fit(at), choice));
const button = "Fl_Button Class Reference";

describe("what fits the line", () => {
  it("is found whatever is written above it", async () => {
    // Below an Fl_Box, and with its page linked too.
    expect(await picked(program("// create a button\n  |"))).toEqual([`${button} > Fl_Button()`]);
    expect(await picked(program("//create a button\n|"))).toEqual([`${button} > Fl_Button()`]);
    expect((await fit(program("// create a button\n  |"))).some(({ passage }) => passage.from.includes("Fl_Box"))).toBe(false);
  });

  it("changes with the line, and with what is said right above it", async () => {
    expect((await picked(program("// a slider from 0 to 10\n  |")))[0]).toContain("Fl_Slider");
    expect((await picked(program("box->|")))[0]).toContain("Fl_Box");
    expect((await picked(program("window->color(|)")))[0]).toMatch(/Colors/);
    expect((await picked(program("Fl_Dia|")))[0]).toContain("Fl_Dial");
  });

  it("is a page's own words for it, not one that only has the word", async () => {
    const [first] = await picked(program("Fl_Button* ok = new Fl_Button(0, 0, 80, 30);\n  ok->shortcut(|)"));
    expect(first).toBe(`${button} > shortcut()`);
  });

  it("is nothing where nothing fits", async () => {
    expect(await picked(program("int total = first + second;\n  |"))).toEqual([]);
    expect(await picked(program("for (int i = 0; i < 10; i++) {\n    |"))).toEqual([]);
    expect(await picked(code("|"))).toEqual([]);
  });

  it("is nothing of a library the file doesn't use, but the channel's own pages need no sign of that", async () => {
    expect(await picked(code("#include <iostream>\n\n// create a button\n|"))).toEqual([]);
    expect(await picked(code('import { render } from "solid-js";\n\n// a button to save\n|', "typescript"))).toEqual([]);
    expect(await picked(code("// load the users\n|", "typescript"))).toEqual(["Loading data"]);
  });

  it("is a short page as a whole, also when only a heading in it is about the line", async () => {
    const pages = { "page:9": { title: "Conventions", text: "# Conventions\n\n## Dates\n\nStored in UTC.\n\n## Loading users\n\nWith `useRemote`.\n\n```sh\n# deploy the app\nmake\n```" } };
    const short = await makeShelf(pagesOf(pages, 5), readFrom(pages), "channel");
    const on = async (line: string) => names(pick(await fittingPassages([short], createOpener(readFrom(pages)), spotOf(code(`${line}\n|`, "typescript")))));
    expect(await on("// load the users")).toEqual(["Conventions"]);
    expect(await on("// draw a circle")).toEqual([]);
    // A comment in its code is no heading.
    expect(await on("// deploy it")).toEqual([]);
  });

  it("is the channel's own page that has a name from the line in its text, when hardly another one has it", async () => {
    const typescript = (line: string) => code(`${line}|`, "typescript");
    const [found] = pick(await fit(typescript("const users = useRemote(")));
    expect(found).toMatchObject({ passage: { from: "Loading data" }, topic: "remot use" });
    const pages = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`page:${i}`, { title: `Day ${i}`, text: `# Day ${i}\n\nWe wrote \`useRemote\` again, and had some tea.` }]));
    const diary = await makeShelf(pagesOf(pages, 5), readFrom(pages), "channel");
    expect(await fittingPassages([diary], createOpener(readFrom(pages)), spotOf(typescript("const users = useRemote(")))).toEqual([]);
    // A saved site names what it documents in its titles and headings.
    const site = await makeShelf(pagesOf(own, 5), read, "site");
    expect(await fittingPassages([{ ...site, meant: true }], open, spotOf(typescript("const users = useRemote(")))).toEqual([]);
  });

  it("is no page for the name its site goes by", async () => {
    const page = (title: string, heading: string) => ({ title: `${title} | Zod`, web: "https://zod.dev/api", text: `# ${title}\n\n## ${heading}\n\nWhat it is for, and what comes back from it.` });
    const pages = { "https://zod.dev/api": page("Defining schemas", "Discriminated unions"), "https://zod.dev/": page("Intro", "What is Zod?") };
    const web = await makeShelf(pagesOf(pages), readFrom(pages), "web");
    const on = async (line: string) => pick(await fittingPassages([web], createOpener(readFrom(pages)), spotOf(code(`import { z } from "zod";\n\n${line}|`, "typescript")))).map(({ passage, topic }) => [passage.from, topic]);
    expect(await on("// docs: zod discriminatedUnion\nconst Event = z.")).toEqual([["Defining schemas | Zod", "discriminat union"]]);
    expect(await on("const Event = z.string(")).toEqual([]);
  });

  it("is no page that only shares a word with it", async () => {
    // "Loading data" says nothing about fonts, though it is named after loading.
    expect(await picked(code("// load the fonts\n|", "typescript"))).toEqual([]);
  });

  it("is what a docs: comment asks for", async () => expect((await picked(program("// docs: Fl_Slider\n  int x = 0;\n  |")))[0]).toContain("Fl_Slider"));
});

describe("what goes along", () => {
  it("is more of what comes up often", async () => {
    const found = await fit(program("// create a button\n  |"));
    const places = [1, 2, 4].map((used) => pick(found, { used }).length);
    expect(places).toEqual([1, 3, 5]);
    const tokens = (used: number) => pick(found, { used }).reduce((sum, { passage }) => sum + passage.tokens, 0);
    expect([tokens(1) <= 400, tokens(2) <= 600, tokens(4) <= 800]).toEqual([true, true, true]);
  });

  it("stays within the member's limit", async () => {
    const found = await fit(program("// create a button\n  |"));
    const small = Math.min(...found.map(({ passage }) => passage.tokens));
    expect(pick(found, { used: 4, limit: small * 2 }).length).toBeLessThanOrEqual(2);
    expect(pick(found, { used: 4, limit: small - 1 })).toEqual([]);
  });

  it("leaves out what may not go, and takes what is ticked before what fits alike", async () => {
    const found = await fit(program("// create a button\n  |"));
    const [best, second] = pick(found, { used: 4 });
    expect(names(pick(found, { allowed: ({ passage }) => passage !== best.passage }))).toEqual(names([second]));
    const close = found.map((one, i) => ({ ...one, score: 2 - i * 0.1 }));
    expect(names(pick(close, { favored: (passage) => passage === close[1].passage }))).toEqual(names([close[1]]));
  });

  it("stays the same while the line goes on, though something else fits a little better", async () => {
    const found = await fit(program("// create a button\n  |"));
    const other = found.map((one, i) => ({ ...one, score: 2 - i * 0.1 }));
    expect(names(pick(other, { current: [other[1].passage] }))).toEqual(names([other[1]]));
    // But not when that fits much better.
    const far = found.map((one, i) => ({ ...one, score: i ? 1 : 2 }));
    expect(names(pick(far, { current: [far[1].passage] }))).toEqual(names([far[0]]));
    const typed = names(pick(await fit(program("// create a button\n  Fl_Button* ok = |")), { current: pick(found).map(({ passage }) => passage) }));
    expect(typed).toEqual(names(pick(found)));
  });
});

describe("a topic", () => {
  const page = (title: string, parts: Record<string, string>) => ({ title, text: [`# ${title}`, ...Object.entries(parts).map(([name, text]) => `## ${name}\n\n${text} ${"And so on. ".repeat(120)}`)].join("\n\n") });
  const topicsAt = async (at: CodeAround, pages = widgets) => {
    const shelf = await makeShelf(pagesOf(pages, 5), readFrom(pages), "channel");
    return new Map((await fittingPassages([shelf], createOpener(readFrom(pages)), spotOf(at))).map(({ topic, name }) => [topic, name]));
  };

  it("goes by the name it has in the code, else by what was written", async () => {
    expect((await topicsAt(program("// create a button\n  |"))).get("button")).toBe("button");
    expect((await topicsAt(program("Fl_Button* ok = new |"))).get("button")).toBe("Fl_Button");
    expect((await topicsAt(program("Fl_Dia|"))).get("dial")).toBe("Fl_Dial");
    // Run together in the documentation.
    const sizes = { widget: page("Fl_Widget", { "labelsize()": "How large it is.", "label()": "What it says.", "size()": "Its place." }) };
    expect([...await topicsAt(program("// the label size\n  |"), sizes)]).toContainEqual(["labelsiz", "label size"]);
  });

  it("is one for all that is about the same name, and has a name of its own", async () => {
    const unions = { zod: page("Defining schemas", { "Discriminated unions": "Told apart by a key.", "getDiscriminatedOption()": "One option of the union.", "Unions": "Either of them." }) };
    const typescript = code("const Event = z.discriminatedUnion(|", "typescript");
    expect([...await topicsAt(typescript, unions)]).toEqual([["discriminat union", "discriminatedUnion"], ["union", "union"]]);
  });

  it("is used as often as lines of the file have it", async () => {
    const spot = spotOf(program("Fl_Button* ok = new Fl_Button(0, 0, 80, 30);\n  Fl_Button* no = new Fl_Button(90, 0, 80, 30);\n  // another button\n  |"));
    expect([linesWith("button", spot), linesWith("box", spot), linesWith("slider", spot)]).toEqual([2, 2, 0]);
  });
});

it("tells whether the channels have documentation of some words", () => {
  expect(covers([kit], ["Fl_Button", "shortcut"])).toBe(true);
  expect(covers([kit], ["solid", "createResource"])).toBe(false);
  // Both together don't count: they are about different things.
  expect(covers([kit, handbook], ["button", "loading", "resource"])).toBe(false);
  expect(covers([], ["button"])).toBe(false);
});
