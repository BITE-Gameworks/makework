import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agent } from "../../../src/plugins/builtin/agents/agent";

const builtin = path.resolve(__dirname, "../../../src/plugins/builtin");

describe("agent permissions", () => {
  it("lets agents read and change every built-in plugin with data", () => {
    const declared = agent.permissions ?? [];
    for (const folder of readdirSync(builtin)) {
      const file = path.join(builtin, folder, "manifest.json");
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!Object.keys(manifest.data?.tables ?? {}).length) continue;
      const name = String(manifest.id).replace(/^makework\./, "");
      expect(declared, `agents can't reach '${name}'`).toEqual(expect.arrayContaining([`read:${name}`, `write:${name}`]));
    }
  });
});
