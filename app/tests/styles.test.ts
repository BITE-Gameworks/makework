import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { expect, it } from "vitest";

const src = join(import.meta.dirname, "../src");
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
const importsOf = (file: string) =>
  [...readFileSync(join(src, file), "utf8").matchAll(/^import "(\.[^"?]+\.css)";$/gm)]
    .map(([, path]) => relative(src, join(src, dirname(file), path!)).replaceAll("\\", "/"));

it("lists every stylesheet of the channel views, so none arrives with a view", () => {
  const listed = new Set([...importsOf("styles.ts"), ...importsOf("index.tsx")]);
  const missing = files.filter((f) => f.replaceAll("\\", "/").startsWith("plugins/builtin/"))
    .flatMap((f) => importsOf(f).filter((css) => !listed.has(css)).map((css) => `${f}: ${css}`));
  expect(missing).toEqual([]);
});
