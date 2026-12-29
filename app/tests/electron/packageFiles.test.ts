// The desktop package holds only the electron files package.json's build.files names: one imported but not named is
// left out, and the packaged app fails to start.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const imports = /(?:from\s+|import\(|require\()["'](\.{1,2}\/[^"']+)["']/g;
const packages = /(?:from\s+|import\(|require\()["']((?:@[\w.-]+\/)?\w[\w.-]*)(?:\/[^"']*)?["']/g;

describe("desktop package files", () => {
  it("names every electron file the app loads", () => {
    const packaged = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const named = new Set<string>(packaged.build.files);
    const seen = new Set<string>();
    const todo = [packaged.main, "electron/preload.cjs", "electron/browserPreload.cjs"];
    while (todo.length) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const [, spec] of readFileSync(path.join(root, file), "utf8").matchAll(imports)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
        if (existsSync(path.join(root, target))) todo.push(target);
      }
    }
    expect([...seen].filter((file) => !named.has(file))).toEqual([]);
  });

  it("ships every package the electron files load", () => {
    const packaged = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const shipped = new Set(["electron", ...Object.keys({ ...packaged.dependencies, ...packaged.optionalDependencies })]);
    const missing = packaged.build.files
      .filter((file: unknown) => typeof file === "string" && /^electron\/.+\.c?js$/.test(file))
      .flatMap((file: string) => [...readFileSync(path.join(root, file), "utf8").matchAll(packages)]
        .map(([, name]) => name)
        .filter((name) => !shipped.has(name))
        .map((name) => `${file}: ${name}`));
    expect(missing).toEqual([]);
  });

  it("ships the recorder the shared browser reads", () => {
    const { build } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const folder = "node_modules/rrweb/dist";
    expect(build.files).toContainEqual({ from: folder, to: folder, filter: ["rrweb.umd.min.cjs"] });
    expect(existsSync(path.join(root, folder, "rrweb.umd.min.cjs"))).toBe(true);
  });
});
