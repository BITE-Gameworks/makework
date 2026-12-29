import { describe, expect, it } from "vitest";
import { addressParts } from "../../../../src/core/addresses";
import { letterOf, placeOf } from "../../../../src/plugins/builtin/sear/addresses";
import { cutAt, wordsOf } from "../../../../src/plugins/builtin/sear/hits";

describe("an address in Sear", () => {
  it("sets the site apart from the rest", () => {
    expect(addressParts("https://www.example.org/docs/a?b=c#d")).toEqual({ site: "example.org", rest: "/docs/a?b=c#d" });
    expect(addressParts("https://example.org/")).toEqual({ site: "example.org", rest: "" });
    expect(addressParts("http://example.org:8080/")).toEqual({ site: "example.org:8080", rest: "" });
    expect(addressParts("nowhere")).toEqual({ site: "nowhere", rest: "" });
  });

  it("is in readable letters, but for those that could mislead", () => {
    expect(addressParts("https://pl.wikipedia.org/wiki/%C5%81%C3%B3d%C5%BA").rest).toBe("/wiki/Łódź");
    expect(addressParts("https://example.org/a%20b%2Fc").rest).toBe("/a b%2Fc");
    // Not UTF-8, a line break, a mark that turns the text around, a space that can't be seen.
    for (const kept of ["%E9t%E9", "a%0Ab", "a%E2%80%AEb", "a%E2%80%8Bb"]) expect(addressParts(`https://example.org/${kept}`).rest).toBe(`/${kept}`);
  });

  it("is a place for a result: the site and the folders on the way", () => {
    expect(placeOf("https://en.wikipedia.org/wiki/Electron_(software_framework)")).toBe("en.wikipedia.org › wiki › Electron_(software_framework)");
    expect(placeOf("https://www.example.org/?q=1")).toBe("example.org");
  });

  it("has the first letter of the site's own name", () => {
    expect(["https://en.wikipedia.org/wiki/A", "https://www.bbc.co.uk/news", "https://docs.python.org/3/", "https://github.com/a", "https://stadt.wien/", "http://localhost/"].map(letterOf))
      .toEqual(["W", "B", "P", "G", "S", "L"]);
    expect(letterOf("https://пример.рф/")).toBe("");
  });
});

describe("the words searched for", () => {
  const hits = (query: string, text: string) => cutAt(text, wordsOf(query)).filter((_, i) => i % 2);

  it("are found where a word begins with them", () => {
    expect(hits("electron framework", "Electron is a framework. ElectronJS frameworks, not subframework.")).toEqual(["Electron", "framework", "ElectronJS", "frameworks"]);
    expect(hits("łódź", "Łódź, w Łodzi")).toEqual(["Łódź"]);
  });

  it("are whole when they are short, and never the common ones", () => {
    expect(hits("how to go in c", "Go is not good, nor is it C in the end")).toEqual(["Go", "C"]);
    expect(hits("car", "A car carries cars")).toEqual(["car"]);
    expect(wordsOf("how to")).toBeNull();
  });

  it("aren't operators, and nothing in them is taken for a pattern", () => {
    expect(hits("site:example.com zebra", "example.com has zebras")).toEqual(["zebras"]);
    expect(hits("c++ (.*) [a-z", "b.*d C++")).toEqual(["C"]);
    expect(wordsOf("?!")).toBeNull();
  });

  it("leave the text as it was", () => {
    const text = "One two, two one.";
    expect(cutAt(text, wordsOf("two")).join("")).toBe(text);
    expect(cutAt(text, null)).toEqual([text]);
  });
});
