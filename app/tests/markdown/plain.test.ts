// Markdown as a model reads it: without the addresses of its links (markdown/plain.ts).
import { expect, it } from "vitest";
import { withoutAddresses } from "../../src/markdown/plain";

it("keeps the words of links and drops where they lead", () => {
  expect(withoutAddresses("| void | [clear](https://a.dev/x.html#a22) () |")).toBe("| void | clear () |");
  expect(withoutAddresses("See [`createSignal`](/reference/signal) and [the **API**](<a b.md> \"All of it\").")).toBe("See `createSignal` and the **API**.");
  expect(withoutAddresses("[array[0]](x) [Wiki](https://en.wikipedia.org/wiki/C_(language))")).toBe("array[0] Wiki");
  expect(withoutAddresses("![Inheritance graph](../a.png)A picture. [![logo](a.png)](https://a.dev)")).toBe("A picture. ");
});

it("leaves code, marks and what is no link as they are", () => {
  const code = "```js\nhandlers[name](event);\n```\n\nCall `list[0](1)`, [1] or (this).\n\n# Title\n\n- [ ] open (later)";
  expect(withoutAddresses(code)).toBe(code);
  expect(withoutAddresses("```\nrows[0](x) without an end")).toBe("```\nrows[0](x) without an end");
});

it("doesn't slow down on text made to be hard to read", () => {
  const at = performance.now();
  for (const hard of ["[", "[a](", "[[", "`", "![", "[a] "]) withoutAddresses(hard.repeat(60_000));
  expect(performance.now() - at).toBeLessThan(1500);
});
