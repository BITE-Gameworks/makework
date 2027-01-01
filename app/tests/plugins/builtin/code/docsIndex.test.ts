// The word lists over linked documentation (code/docsIndex.ts): what they know of the pages, and that neither making them
// nor looking into them holds up the window.
import { expect, it, vi } from "vitest";
import { beginning, createOpener, headingOf, makeShelf, pagesWith, siteNames } from "../../../../src/plugins/builtin/code/docsIndex";
import { longestStall } from "../../../heartbeat";
import { own, pagesOf, readFrom, widgets } from "./fakeDocs";

const shelfOf = (pages = widgets) => makeShelf(pagesOf(pages, 5), readFrom(pages), "site");

it("knows which pages have a word, and whether it is in a title or heading", async () => {
  const shelf = await shelfOf();
  const having = (word: string) => [...pagesWith(shelf, word)].map(({ page, titled, headed }) => `${page.item}${titled ? " title" : ""}${headed ? " heading" : ""}`);
  expect(having("button")).toEqual(["button title heading"]);
  expect(having("shortcut")).toEqual(["button heading"]);
  expect(having("soup")).toEqual([]);
  expect(shelf.words.get("fl")).toMatchObject({ titled: 11 });
});

it("counts the functions a page defines like headings", async () => {
  const shelf = await shelfOf({ json: { title: "json", text: "- `json.dump(obj, fp)`\n\n  Writes it." } });
  expect([...pagesWith(shelf, "dump")]).toMatchObject([{ headed: true }]);
});

it("takes what a site goes by from its address, and out of its titles", () => {
  const names = (address: string) => [...siteNames(address)].filter((name) => name !== "www" && name !== "doc");
  expect(names("https://docs.solidjs.com/concepts/stores")).toEqual(["solidj", "solid", "js"]);
  expect(names("https://zod.dev/api")).toEqual(["zod"]);
  expect(names("https://www.rust-lang.org/")).toEqual(["rustlang", "rust", "lang"]);
  expect(names("not an address")).toEqual([]);
  expect(headingOf("Stores - SolidJS", siteNames("https://docs.solidjs.com/")).words).toEqual(["stor"]);
  expect(headingOf("Type inference", siteNames("https://www.typescriptlang.org/")).words).toEqual(["typ", "inferenc"]);
});

it("finds names by how they begin, as they are written, unless there are many", async () => {
  const shelf = await shelfOf();
  expect(beginning(shelf, "fl_but", 5)).toEqual(["Fl_Button"]);
  expect(beginning(shelf, "fl_d", 5)).toEqual(["Fl_Dial"]);
  expect(beginning(shelf, "fl_", 5)).toEqual([]);
  expect(beginning(shelf, "zz", 5)).toEqual([]);
});

it("leaves out pages that can't be read, and stops when it is told to", async () => {
  const pages = pagesOf({ ...own, gone: own["page:1"], away: own["page:1"] }, 5);
  const shelf = await makeShelf(pages, async (page) => {
    if (page.item === "away") throw new Error("Not on this device.");
    return readFrom(own)(page);
  }, "channel");
  expect(shelf.pages.map(({ title }) => title)).toEqual(["Loading data", "Lunch"]);
  const stop = new AbortController();
  stop.abort();
  await expect(makeShelf(pages, readFrom(own), "channel", stop.signal)).rejects.toThrow();
});

it("opens a page once while it is in use, without what a class does as it goes", async () => {
  const pages = { a: { title: "Fl_Box", text: `# Fl_Box\n\n## Fl_Box()\n\nMakes a box at this place, with its label. ${"Words. ".repeat(300)}\n\n## ~Fl_Box()\n\nThe destructor takes it away again, and all that is in it.` } };
  const read = vi.fn(readFrom(pages));
  const shelf = await makeShelf(pagesOf(pages, 5), read, "site");
  const open = createOpener(read);
  const passages = await open(shelf.pages[0]);
  expect(await open(shelf.pages[0])).toBe(passages);
  expect(read).toHaveBeenCalledTimes(2);
  expect(new Set(passages.map(({ passage }) => passage.at!.section))).toEqual(new Set(["Fl_Box()"]));
  expect(passages[0].words.get("label")).toBe(1);
  expect(passages[0].path).toEqual([headingOf("Fl_Box()")]);
});

it("tries again to open a page that couldn't be read", async () => {
  const read = vi.fn(async () => own["page:2"]).mockRejectedValueOnce(new Error("Not on this device."));
  const open = createOpener(read), page = { channel: 5, item: "page:2", title: "Lunch", site: new Set<string>() };
  expect(await open(page)).toEqual([]);
  expect(await open(page)).toHaveLength(1);
});

it("gives way while it goes through thousands of pages", async () => {
  const words = Array.from({ length: 400 }, (_, i) => `word${String.fromCharCode(97 + (i % 26), 97 + (i % 7))}x`);
  const page = (i: number) => ({ title: `Page ${i} of Class${i}`, text: Array.from({ length: 40 }, (_, line) => `${line % 8 ? "" : `## part${line} of Class${i}\n\n`}${words.slice((i + line) % 300, ((i + line) % 300) + 20).join(" ")}`).join("\n") });
  const read = vi.fn(async ({ item }: { item: string }) => page(Number(item)));
  const places = Array.from({ length: 2000 }, (_, i) => ({ channel: 5, item: String(i) }));
  const stall = await longestStall(async () => expect((await makeShelf(places, read, "site")).pages).toHaveLength(2000));
  expect(stall).toBeLessThan(200);
}, 30_000);
