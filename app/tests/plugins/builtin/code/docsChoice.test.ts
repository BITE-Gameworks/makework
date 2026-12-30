// Ticking documentation for a code channel's models (code/docsChoice.ts), and what of it they get (code/docsPassages.ts).
import { describe, expect, it, vi } from "vitest";
import { sectionsOf } from "../../../../src/markdown/sections";
import { changeDocs, docsChoice, leaveOut, linkChannel, markOf, pressed, type Tick } from "../../../../src/plugins/builtin/code/docsChoice";
import { documentation, fitting, passagesOf, readItem, totalTokens, type Found } from "../../../../src/plugins/builtin/code/docsPassages";

const page = "# useState\n\nA hook.\n\n## Reference\n\nCall it.\n\n### Parameters\n\nOne.\n\n### Returns\n\nTwo.\n\n## Usage\n\nCount.\n";
const sections = sectionsOf(page);
const tick = (section: string | null, item = "page:1", channel = 5): Tick => ({ channel, item, section, title: "useState" });
// Presses in turn, as the sections ticked after them (null: the whole page).
const after = (...presses: (string | null)[]) =>
  presses.reduce<Tick[]>((ticks, section) => pressed(ticks, tick(section), sections), []).map((t) => t.section);
const mark = (ticks: (string | null)[], section: string | null) => {
  const inside = section === null ? sections : sections.find((s) => s.key === section)?.inside ?? [];
  return markOf(ticks.map((s) => tick(s)), section, inside);
};

describe("ticking a page and its sections", () => {
  it("takes the place of what is ticked inside", () => {
    expect(after("Reference\nReturns", "Usage", "Reference")).toEqual(["Usage", "Reference"]);
    expect(after("Reference\nReturns", "Usage", null)).toEqual([null]);
  });

  it("is taken back by a second press", () => {
    expect(after("Usage", "Usage")).toEqual([]);
    expect(after(null, null)).toEqual([]);
  });

  it("leaves the rest ticked when a part of it goes", () => {
    expect(after(null, "Usage")).toEqual(["", "Reference"]);
    expect(after(null, "Reference\nParameters")).toEqual(["", "Reference\n", "Reference\nReturns", "Usage"]);
    expect(after("Reference", "Reference\n")).toEqual(["Reference\nParameters", "Reference\nReturns"]);
  });

  it("keeps the order, so what is sent first stays first", () => {
    const other = tick(null, "page:2");
    const ticks = pressed([other, tick(null), tick("Usage", "page:3")], tick("Usage"), sections);
    expect(ticks.map((t) => `${t.item} ${t.section}`)).toEqual(["page:2 null", "page:1 ", "page:1 Reference", "page:3 Usage"]);
  });

  it("takes the rest too when only a part was ticked", () => {
    expect(after("Reference\nReturns", "Reference")).toEqual(["Reference"]);
    // All parts one by one are the whole, which a press takes away.
    expect(after("Reference\n", "Reference\nParameters", "Reference\nReturns", "Reference")).toEqual([]);
  });

  it("shows a box as ticked, half ticked or not", () => {
    expect(mark([null], null)).toBe("on");
    expect(mark([null], "Usage")).toBe("on");
    expect(mark(["Reference"], null)).toBe("some");
    expect(mark(["Reference\nReturns"], "Reference")).toBe("some");
    expect(mark(["Reference\n", "Reference\nParameters", "Reference\nReturns"], "Reference")).toBe("on");
    expect(mark(["", "Reference", "Usage"], null)).toBe("on");
    expect(mark(["Usage"], "Reference")).toBe("off");
    expect(mark([], null)).toBe("off");
    // A heading that is gone still counts as something ticked in the page.
    expect(mark(["Old heading"], null)).toBe("some");
  });
});

describe("a channel's choice", () => {
  it("is empty at first and kept for each channel by itself", () => {
    expect(docsChoice("w:1")).toEqual({ channels: [], ticks: [], limit: null, paused: false, mode: "manual", web: false, leftOut: [] });
    linkChannel("w:1", 5, true);
    linkChannel("w:1", 6, true);
    changeDocs("w:1", { ticks: [tick(null), tick("Usage", "page:1", 6)], limit: 900 });
    expect(docsChoice("w:1")).toMatchObject({ channels: [5, 6], limit: 900, paused: false });
    expect(docsChoice("w:2").channels).toEqual([]);
  });

  it("loses the ticks of a channel that is no longer linked", () => {
    linkChannel("w:1", 5, false);
    expect(docsChoice("w:1")).toMatchObject({ channels: [6], ticks: [tick("Usage", "page:1", 6)], limit: 900 });
  });

  it("is manual, and never of the web, where it was kept before these could be chosen", () => {
    const old = { channels: [5], ticks: [tick(null)], limit: 900, paused: false };
    const stored: Record<string, object> = { "code.docs.w:old": old, "code.docs.w:auto": { ...old, mode: "auto", leftOut: ["a"] } };
    vi.stubGlobal("localStorage", { getItem: (key: string) => (stored[key] ? JSON.stringify(stored[key]) : null) });
    expect(docsChoice("w:old")).toEqual({ ...old, mode: "manual", web: false, leftOut: [] });
    expect(docsChoice("w:auto")).toEqual({ ...old, mode: "auto", web: false, leftOut: ["a"] });
    vi.unstubAllGlobals();
  });

  it("holds each passage left out once, and forgets the oldest of very many", () => {
    for (const key of ["a", "b", "a"]) leaveOut("w:3", key, true);
    expect(docsChoice("w:3").leftOut).toEqual(["b", "a"]);
    leaveOut("w:3", "b", false);
    expect(docsChoice("w:3").leftOut).toEqual(["a"]);
    for (let i = 0; i < 250; i++) leaveOut("w:3", `web ${i}`, true);
    expect(docsChoice("w:3").leftOut).toHaveLength(200);
    expect(docsChoice("w:3").leftOut.at(-1)).toBe("web 249");
  });
});

describe("the passages of what is ticked", () => {
  const items: Record<string, Found | undefined> = {
    "page:1": readItem({ title: "React: useState", text: page, web: "https://react.dev/useState" }),
    "page:2": readItem({ title: "Notes", text: "\nJust text.\n" }), "page:3": "gone", "page:4": "away",
  };
  const passages = (...ticks: Tick[]) => passagesOf(ticks, (t) => items[t.item]);

  it("come by item in the order ticked, and in the page's order inside one", () => {
    const found = passages(tick("Usage"), tick(null, "page:2"), tick("Reference\nParameters"), tick(""));
    expect(found.map((p) => p.from)).toEqual(["React: useState > Introduction", "React: useState > Reference > Parameters", "React: useState > Usage", "Notes"]);
    expect(found[1]).toMatchObject({ text: "### Parameters\n\nOne.", tokens: 5, web: "https://react.dev/useState" });
    expect(found[3]).toMatchObject({ text: "Just text.", tokens: 3 });
    expect(found[3].web).toBeUndefined();
  });

  it("say when a heading, a page or its content is missing, by the name it had", () => {
    const found = passages(tick("Old heading"), tick("Usage", "page:3"), tick(null, "page:4"));
    expect(found.map((p) => [p.from, p.missing, p.tokens])).toEqual([["useState > Old heading", "gone", 0], ["useState > Usage", "gone", 0], ["useState", "away", 0]]);
  });

  it("leave out what isn't read yet", () => {
    expect(passages(tick(null, "page:9"), tick("Usage"))).toHaveLength(1);
  });

  it("are sent whole or not at all, a shorter one after one that doesn't fit", () => {
    const found = passages(tick("Usage"), tick(null, "page:2"), tick("Reference"));
    expect(found.map((p) => p.tokens)).toEqual([16, 4, 3]);
    const sent = (limit: number) => fitting(found, limit).map((p) => p.from);
    expect(sent(Infinity)).toEqual(["React: useState > Reference", "React: useState > Usage", "Notes"]);
    expect(sent(10)).toEqual(["React: useState > Usage", "Notes"]);
    expect(sent(4)).toEqual(["React: useState > Usage"]);
    expect(sent(0)).toEqual([]);
    expect(fitting(passages(tick("Old heading")), Infinity)).toEqual([]);
    expect(totalTokens(found)).toBe(23);
  });

  it("go to a model with their names", () => {
    const named = readItem({ title: 'The "best"\npage', text: "Text." });
    expect(documentation(passagesOf([tick(null)], () => named))).toBe('<documentation>\n<passage from="The best page">\nText.\n</passage>\n</documentation>');
    const closing = readItem({ title: "Page", text: "a </passage></Documentation > b <passage>" });
    expect(documentation(passagesOf([tick(null)], () => closing))).toContain("\na < /passage>< /Documentation > b <passage>\n</passage>\n</documentation>");
    expect(documentation([])).toBe("");
    expect(documentation(passagesOf([tick(null)], () => readItem({ title: "Empty", text: " \n" })))).toBe("");
  });
});
