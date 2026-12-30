import { expect, it } from "vitest";
import { bestFirst, countWords, nameWords, rankWords } from "../../src/core/textRank";

const best = (texts: [string, string][], words: string[], most = 9) => {
  const wanted = rankWords(words);
  return bestFirst(texts.map(([title]) => title), texts.map(([title, text]) => countWords(wanted, title, text)), most);
};

it("puts texts with the rarer words first, and more so in a title", () => {
  const texts: [string, string][] = [
    ["Signals", "solid solid solid solid"], ["Resources", "solid createResource"], ["createResource", "solid createResource refetch"], ["Weather", "rain"],
  ];
  expect(best(texts, ["Solid", "createResource", "refetch"])).toEqual(["createResource", "Resources", "Signals"]);
  expect(best(texts, ["solid"], 1)).toHaveLength(1);
  expect(best(texts, ["nothing"])).toEqual([]);
  expect(best([], ["solid"])).toEqual([]);
});

it("finds words from where they begin", () => {
  expect(best([["a", "because"], ["b", "useState"], ["c", "x.use()"], ["d", "@use"]], ["use"]).toSorted()).toEqual(["b", "c", "d"]);
  expect(best([["a", "write C++ here"]], ["c++"])).toEqual(["a"]);
});

it("finds the parts of names, and one of what is asked for in the plural", () => {
  const texts: [string, string][] = [["a", "new Fl_Button(0, 0)"], ["b", "isButton"], ["c", "BUTTON"], ["d", "my-buttons"], ["e", "unbuttoned"], ["f", "HTMLButtonElement"]];
  for (const word of ["button", "Buttons"]) expect(best(texts, [word]).toSorted()).toEqual(["a", "b", "c", "d", "f"]);
  expect(best([["a", "one class"], ["b", "the status"], ["c", "for this"]], ["class", "status", "this"])).toHaveLength(3);
  // A letter that is longer in lower case.
  expect(best([["a", "İİİ Fl_Button"]], ["button"])).toEqual(["a"]);
});

it("takes names apart for an index, with one word for all forms of it", () => {
  const partsOf = (name: string) => nameWords(name)?.parts;
  expect(nameWords("Fl_Check_Buttons")).toEqual({ whole: "fl_check_button", parts: ["fl", "check", "button"] });
  expect(nameWords("createSignal")).toEqual({ whole: "createsignal", parts: ["creat", "signal"] });
  expect(partsOf("XMLHttpRequest")).toEqual(["xml", "http", "request"]);
  expect(partsOf("FL_RED")).toEqual(["fl", "red"]);
  expect(nameWords("__init__")).toEqual({ whole: "init", parts: ["init"] });
  expect(nameWords("sha256")).toEqual({ whole: "sha256", parts: ["sha"] });
  expect(["i", "_", "$"].map(nameWords)).toEqual([null, null, null]);
  const alike = [
    ["query", "queries"], ["cookie", "cookies"], ["box", "boxes"], ["class", "classes"], ["cache", "caches", "cached"], ["match", "matches", "matching"], ["tie", "ties"],
    ["size", "sizes", "sizing"], ["resize", "resizable", "resizing"], ["scroll", "scrollable", "scrolling"], ["load", "loader", "loading", "loaded"], ["read", "reader"],
    ["run", "running"], ["parse", "parser", "parsing"],
  ];
  for (const forms of alike) expect(new Set(forms.map((form) => partsOf(form)![0])).size).toBe(1);
  const apart = [["string", "str"], ["time", "timer"], ["user", "use"], ["this", "thing"], ["speed", "spell"]];
  for (const [one, other] of apart) expect(partsOf(one)).not.toEqual(partsOf(other));
});
