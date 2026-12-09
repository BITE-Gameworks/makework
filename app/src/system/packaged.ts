// Built-in channel types that workspaces also keep as a declared plugin with a package (decision 0058), so members
// whose app has an older copy install the newer one from the workspace. Their tables were built in before: each
// keeps them, and the workspace's registration (plugin id = the type) can only add tables and columns to them.
// What a workspace serves comes from these tables and its registration alone, never from the app's version, so every
// member serves the same columns. The tables here are fixed as of log version 13: later columns come from the
// plugin's manifest.json through the workspace.
import type { MockManifest } from "./data";
import type { DeclaredManifest, DeclaredTable } from "./declared";
import { design } from "./design";
import { diagram } from "./diagram";
import { docs } from "./docs";
import { sheets } from "./sheets";
import { tasks } from "./tasks";

// Read when asked, since these modules and declared.ts import each other.
const builtIns = (): Record<string, MockManifest> => ({
  docs: docs.manifest, design: design.manifest, diagram: diagram.manifest, sheets: sheets.manifest, tasks: tasks.manifest,
});

export function packagedBuiltIn(name: string): MockManifest | undefined {
  const all = builtIns();
  return Object.hasOwn(all, name) ? all[name] : undefined;
}

// A manifest's integers are bigint; a built-in int column is served as int either way.
const sameType = (type: string) => (type === "int" ? "bigint" : type);

// Why a registration for a packaged built-in can't be served, or null.
export function packagedRegistrationProblem(pluginId: string, manifest: DeclaredManifest): string | null {
  const builtIn = packagedBuiltIn(manifest.name);
  if (!builtIn) return null;
  if (pluginId !== manifest.name) return `The '${manifest.name}' plugin's package must use the id '${manifest.name}'.`;
  for (const table of manifest.tables) {
    const base = builtIn.tables.find((t) => t.name === table.name);
    if (!base) continue;
    for (const [column, type] of Object.entries(table.columns))
      if (base.columns[column] !== undefined && sameType(base.columns[column]) !== sameType(type))
        return `'${table.name}.${column}' must keep its built-in type ${base.columns[column]}.`;
  }
  return null;
}

// The tables a workspace serves for a packaged built-in: the built-in ones with the registration's additions, or null
// when the registration adds nothing. The registration's table rules (channel, authored, owned) come along.
export function packagedTables(manifest: DeclaredManifest): DeclaredTable[] | null {
  const builtIn = packagedBuiltIn(manifest.name);
  if (!builtIn) return null;
  let adds = false;
  const tables: DeclaredTable[] = builtIn.tables.map((base) => {
    const extra = manifest.tables.find((t) => t.name === base.name);
    const columns = { ...base.columns };
    for (const [column, type] of Object.entries(extra?.columns ?? {}))
      if (columns[column] === undefined) {
        columns[column] = type;
        adds = true;
      }
    return { ...extra, name: base.name, parent: base.parent ?? null, columns };
  });
  for (const table of manifest.tables)
    if (!builtIn.tables.some((t) => t.name === table.name)) {
      tables.push(table);
      adds = true;
    }
  return adds ? tables : null;
}
