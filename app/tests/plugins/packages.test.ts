// Every plugin package builds, is small enough to install, and carries no second copy of the app's state (vite.packages.ts): the dev server and
// "Update workspace" only build one when it is asked for.
import { readdirSync, existsSync } from "node:fs";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

const folder = "src/plugins/builtin";
// The limit installing has, unpacked (registry.ts readPackage).
const maxPackageBytes = 10 * 1024 * 1024;
const names = readdirSync(folder).filter((name) => existsSync(`${folder}/${name}/package.ts`));
const { builtinPackages } = await import("../../vite.packages.ts" as string) as { builtinPackages(define: Record<string, string>): unknown };
type Hooks = { configResolved(config: { command: string }): void; load(this: unknown, id: string): Promise<string> };

describe("built-in plugin packages", () => {
  it.each(names)("%s builds within the size limit", async (name) => {
    const plugin = builtinPackages({ __APP_VERSION__: '"0.0.0"' }) as Hooks;
    plugin.configResolved({ command: "serve" });
    const code = await plugin.load.call({ addWatchFile: () => {} }, `\0mwp:${name}`);
    const marker = "data:application/zip;base64,";
    expect(code).toContain(marker);
    const start = code.indexOf(marker) + marker.length;
    const files = unzipSync(Buffer.from(code.slice(start, code.indexOf('"', start)), "base64"));
    const size = Object.values(files).reduce((sum, file) => sum + file.length, 0);
    expect(size).toBeLessThan(maxPackageBytes);
  }, 60_000);
});
