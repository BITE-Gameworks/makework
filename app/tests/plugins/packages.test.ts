// Every plugin package builds and carries no second copy of the app's state (vite.packages.ts): the dev server and
// "Update workspace" only build one when it is asked for.
import { readdirSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const folder = "src/plugins/builtin";
const names = readdirSync(folder).filter((name) => existsSync(`${folder}/${name}/package.ts`));
const { builtinPackages } = await import("../../vite.packages.ts" as string) as { builtinPackages(define: Record<string, string>): unknown };
type Hooks = { configResolved(config: { command: string }): void; load(this: unknown, id: string): Promise<string> };

describe("built-in plugin packages", () => {
  it.each(names)("%s builds", async (name) => {
    const plugin = builtinPackages({ __APP_VERSION__: '"0.0.0"' }) as Hooks;
    plugin.configResolved({ command: "serve" });
    expect(await plugin.load.call({ addWatchFile: () => {} }, `\0mwp:${name}`)).toContain("data:application/zip;base64,");
  }, 60_000);
});
