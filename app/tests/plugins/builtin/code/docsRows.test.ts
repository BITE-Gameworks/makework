// The Docs panel's tree in a code channel (code/docsRows.ts): what shows, what can be ticked and how searching narrows it.
import { describe, expect, it } from "vitest";
import { sectionsOf } from "../../../../src/markdown/sections";
import type { Tick } from "../../../../src/plugins/builtin/code/docsChoice";
import { docsRows, type DocsRow, type DocsTree } from "../../../../src/plugins/builtin/code/docsRows";
import type { ReferenceItem } from "../../../../src/plugins/types";

const page = (id: string, title: string, parentId: string | null = null, size = 40): ReferenceItem => ({ id, parentId, title, icon: "docs-page", text: true, size });
const lists: Record<string, ReferenceItem[] | Error> = {
  5: [page("page:1", "Guide"), page("page:2", "Setup", "page:1"), { id: "site:7", parentId: null, title: "React", icon: "globe", text: false, more: true }],
  "5/site:7": [page("site:7:a", "Quick start"), { id: "site:7:#1", parentId: null, title: "Hooks", icon: "docs-page", text: false }, page("site:7:b", "useState", "site:7:#1")],
  6: [],
};
const texts: Record<string, string> = { "page:1": "# Guide\n\n## First\n\na\n\n### Inner\n\nb\n\n## Second\n\nc", "page:2": "Just text.", "site:7:b": "# useState\n\n## Usage\n\nd" };
const channel = (id: number, name: string) => ({ id, name, category: "", icon: "channel-docs" });
const tick = (item: string, section: string | null = null): Tick => ({ channel: 5, item, section, title: "" });

const tree = (given: Partial<Omit<DocsTree, "unfolded">> & { unfolded?: string[] } = {}): DocsRow[] => docsRows({
  channels: [channel(5, "handbook")], ticks: [], query: "",
  listed: (id, inside) => lists[inside ? `${id}/${inside}` : id],
  sections: (_channel, item) => (texts[item] === undefined ? undefined : sectionsOf(texts[item])),
  ...given, unfolded: (key) => (given.unfolded ?? []).includes(key),
});
const fold = { undefined: " ", true: "v", false: ">" } as Record<string, string>;
const box = { on: "[x]", some: "[-]", off: "[ ]" };
const drawn = (rows: DocsRow[]) => rows.map((r) => `${"  ".repeat(r.depth)}${fold[String(r.open)]} ${r.mark ? `${box[r.mark]} ` : ""}${r.title}`);
const everything = ["5", "5/page:1", "5/page:1\nFirst", "5/page:2", "5/site:7", "5/site:7:#1", "5/site:7:b"];

describe("the Docs panel's tree", () => {
  it("folds out from the channel to its pages and their headings, then the pages below", () => {
    expect(drawn(tree())).toEqual(["> handbook"]);
    expect(drawn(tree({ unfolded: ["5"] }))).toEqual(["v handbook", "  > [ ] Guide", "  > React"]);
    expect(drawn(tree({ unfolded: everything }))).toEqual([
      "v handbook", "  v [ ] Guide", "    v [ ] First", "        [ ] Introduction", "        [ ] Inner", "      [ ] Second", "    v [ ] Setup", "        It has no headings.",
      "  v React", "    > [ ] Quick start", "    v Hooks", "      v [ ] useState", "          [ ] Usage",
    ]);
  });

  it("gives every row a key of its own, and the same one after a change elsewhere", () => {
    const keys = tree({ unfolded: everything }).map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(tree({ unfolded: everything, ticks: [tick("page:1", "Second")] }).map((r) => r.key)).toEqual(keys);
  });

  it("shows what is ticked, also in a folded page", () => {
    const ticks = [tick("page:1", "First"), tick("site:7:b")];
    expect(drawn(tree({ unfolded: ["5"], ticks }))[1]).toBe("  > [-] Guide");
    expect(drawn(tree({ unfolded: everything, ticks }))).toEqual([
      "v handbook", "  v [-] Guide", "    v [x] First", "        [x] Introduction", "        [x] Inner", "      [ ] Second", "    v [ ] Setup", "        It has no headings.",
      "  v React", "    > [ ] Quick start", "    v Hooks", "      v [x] useState", "          [x] Usage",
    ]);
  });

  it("tells how much each part is and what a press ticks", () => {
    const rows = tree({ unfolded: everything });
    expect(rows.find((r) => r.title === "Guide")).toMatchObject({ tokens: 10, tick: { channel: 5, item: "page:1", section: null, title: "Guide" } });
    expect(rows.find((r) => r.title === "Inner")).toMatchObject({ tokens: 3, tick: { item: "page:1", section: "First\nInner", title: "Guide" } });
    expect(rows.find((r) => r.title === "Hooks")!.tick).toBeUndefined();
  });

  it("says when it reads, has nothing or can't be read", () => {
    const channels = [channel(5, "handbook"), channel(6, "empty"), channel(8, "slow")];
    expect(tree({ channels, unfolded: ["6", "8"] }).slice(1).map((r) => [r.title, r.loading ?? false])).toEqual([
      ["empty", false], ["No pages yet.", false], ["slow", false], ["Loading...", true],
    ]);
    const away = new Error("The saved pages of React aren't on this device yet.");
    expect(drawn(tree({ unfolded: ["5", "5/site:7"], listed: (id, inside) => (inside ? away : lists[id]) })).at(-1)).toBe(`      ${away.message}`);
    expect(drawn(tree({ unfolded: ["5", "5/page:1"], sections: () => away }))[2]).toBe(`      ${away.message}`);
    expect(tree({ unfolded: ["5", "5/page:1"], sections: () => undefined })[2]).toMatchObject({ depth: 2, loading: true });
  });

  it("narrows to the pages found and what they are in, folded or not", () => {
    expect(drawn(tree({ query: " SET" }))).toEqual(["v handbook", "  v [ ] Guide", "    > [ ] Setup"]);
    expect(drawn(tree({ query: "usest" }))).toEqual(["v handbook", "  v React", "    v Hooks", "      > [ ] useState"]);
    expect(drawn(tree({ query: "guide" }))).toEqual(["v handbook", "  > [ ] Guide"]);
    expect(drawn(tree({ query: "react" }))).toEqual(["v handbook", "  v React"]);
    expect(drawn(tree({ query: "nothing" }))).toEqual(["v handbook", "    No matches."]);
    // A found page still folds out to its headings.
    expect(drawn(tree({ query: "usestate", unfolded: ["5/site:7:b"] })).slice(-2)).toEqual(["      v [ ] useState", "          [ ] Usage"]);
    // A site that is still being read may have some.
    expect(tree({ query: "x", listed: (id, inside) => (inside ? undefined : lists[id]) }).map((r) => r.title)).toEqual(["handbook", "React", "Loading..."]);
  });
});
