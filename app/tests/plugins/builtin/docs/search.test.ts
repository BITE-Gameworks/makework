import { describe, expect, it } from "vitest";
import type { SitePage } from "../../../../src/plugins/builtin/docs/clone/archive";
import { plain } from "../../../../src/plugins/builtin/docs/clone/plain";
import { searchPages } from "../../../../src/plugins/builtin/docs/clone/search";

const page = (title: string): SitePage => ({ title, parent: null, key: `a.dev/${title}`, url: `https://a.dev/${title}`, file: `pages/${title}` });
const pages = [{ title: "Hooks", parent: null }, page("useState"), page("useEffect"), page("Pitfalls")];
const texts = new Map([
  ["pages/useState", "# useState\n\nCall `useState` at the top level to **declare** a [state variable](https://a.dev/state)."],
  ["pages/useEffect", "# useEffect\n\nRuns after rendering. Unlike useState it returns nothing."],
  ["pages/Pitfalls", "Nothing here about it."],
]);
const titles = (query: string) => searchPages(pages, texts, query).map((hit) => hit.page.title);

describe("searching a saved site", () => {
  it("puts a page of that name before those that mention it, and leaves out labels", () => {
    expect(titles("usestate")).toEqual(["useState", "useEffect"]);
    expect(titles("Hooks")).toEqual([]);
  });

  it("wants every word", () => {
    expect(titles("rendering nothing")).toEqual(["useEffect"]);
    expect(titles("rendering state variable")).toEqual([]);
    expect(titles("  ")).toEqual([]);
  });

  it("shows the text around the words without its marks", () => {
    expect(searchPages(pages, texts, "state variable")[0].excerpt).toContain("declare a state variable");
  });
});

it("makes a markdown heading a title", () => {
  expect(plain("[React](https://react.dev/) &middot; [![License](https://a.dev/x.svg)](https://a.dev)")).toBe("React");
  expect(plain("Using `fetch` with **care**")).toBe("Using fetch with care");
});
