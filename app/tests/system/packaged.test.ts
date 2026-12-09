// Each packaged built-in's manifest.json, registered by a workspace, matches its built-in tables (decision 0058).
import { describe, expect, it } from "vitest";
import { resolveDeclared } from "../../src/system/declared";
import { packagedRegistrationProblem, packagedTables } from "../../src/system/packaged";
import type { ClientPlugin, PluginManifest } from "../../src/plugins/types";
import design from "../../src/plugins/builtin/design/manifest.json";
import diagram from "../../src/plugins/builtin/diagram/manifest.json";
import docs from "../../src/plugins/builtin/docs/manifest.json";
import sheets from "../../src/plugins/builtin/sheets/manifest.json";
import tasks from "../../src/plugins/builtin/tasks/manifest.json";

const manifests = { docs, design, diagram, sheets, tasks } as Record<string, unknown>;

describe("packaged built-ins", () => {
  for (const [name, manifest] of Object.entries(manifests))
    it(`registers ${name} as its built-in tables`, () => {
      const declared = resolveDeclared({ manifest: manifest as PluginManifest } as ClientPlugin);
      expect(declared.name).toBe(name);
      expect(packagedRegistrationProblem(name, declared)).toBeNull();
      expect(packagedTables(declared)).toBeNull();
    });
});
