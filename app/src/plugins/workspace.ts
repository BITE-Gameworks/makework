import { createEffect, createRoot } from "solid-js";
import { prepareUpload } from "../core/files";
import { can } from "../core/roles";
import { workspaceApi, workspaceList } from "../core/workspaces";
import { parseDeclared } from "../system/declared";
import {
  comparePluginVersions, pluginPackage, plugins, sharesWithWorkspace, validateWorkspacePluginUpdate, type PluginRecord,
} from "./registry";
import { resolveDeclared } from "../system/declared";
import type { ClientPlugin } from "./types";

// Gives the workspace a plugin's data side: its declared tables and its package (uploaded as content), which members
// without the plugin install from the workspace. Needs "Manage plugins".
export async function addPluginToWorkspace(workspaceId: string, plugin: ClientPlugin): Promise<void> {
  const { id, version } = plugin.manifest;
  const bytes = await pluginPackage(id);
  if (!bytes) throw new Error("This device doesn't have the plugin's package.");
  const upload = await prepareUpload(new File([bytes as BlobPart], `${id}.mwp`, { type: "application/zip" }));
  await workspaceApi(workspaceId).plugin("channels").call("add-plugin", {
    plugin_id: id, version, manifest: JSON.stringify(resolveDeclared(plugin)), package: upload.url,
  });
}

// Replaces the package a workspace shares for one plugin with a newer version of it (same data schema).
export async function updateWorkspacePlugin(
  workspaceId: string,
  registration: Record<string, unknown>,
  bytes: Uint8Array,
): Promise<void> {
  const id = String(registration.plugin_id);
  const next = validateWorkspacePluginUpdate(bytes, id, String(registration.version), parseDeclared(String(registration.manifest)));
  const upload = await prepareUpload(new File([bytes as BlobPart], `${id}.mwp`, { type: "application/zip" }));
  await workspaceApi(workspaceId).plugin("channels").call("update-plugin", {
    plugin_id: id,
    version: next.version,
    manifest: next.manifest,
    package: upload.url,
  });
}

// This device's copy of a workspace's registered plugin, when it is newer and can be shared with the workspace.
export function newerOnDevice(registration: Record<string, unknown>): PluginRecord | undefined {
  const record = plugins().find((r) => r.plugin.manifest.id === String(registration.plugin_id));
  if (!record || !sharesWithWorkspace(record)) return undefined;
  try {
    return comparePluginVersions(record.plugin.manifest.version, String(registration.version)) > 0 ? record : undefined;
  } catch {
    return undefined;
  }
}

export async function updateWorkspacePluginFromDevice(workspaceId: string, registration: Record<string, unknown>): Promise<void> {
  const bytes = await pluginPackage(String(registration.plugin_id));
  if (!bytes) throw new Error("This device doesn't have the plugin's package.");
  await updateWorkspacePlugin(workspaceId, registration, bytes);
}

// Shares this app's built-in plugins with each workspace whose copies are older, once per workspace and session, when
// the member may manage plugins. An update can only add tables and columns, so it never breaks the workspace's data;
// one the workspace refuses (another member updated first, or the schema changed) is left for the settings page.
export function keepBuiltInsCurrent(): void {
  const checked = new Set<string>();
  createRoot(() => createEffect(() => {
    for (const workspace of workspaceList()) {
      if (workspace.status !== "ready" || checked.has(workspace.id) || !can(workspace.id, "manage_plugins")) continue;
      checked.add(workspace.id);
      void updateBuiltIns(workspace.id);
    }
  }));
}

async function updateBuiltIns(workspaceId: string): Promise<void> {
  try {
    const channels = workspaceApi(workspaceId).plugin("channels");
    const [rows, states] = await Promise.all([channels.read("channels_plugins"), channels.read("channels_plugin_state")]);
    for (const row of rows) {
      if (newerOnDevice(row)?.origin !== "built-in") continue;
      if (states.some((state) => state.plugin_id === row.plugin_id && state.status === "removed")) continue;
      await updateWorkspacePluginFromDevice(workspaceId, row)
        .catch((e) => console.warn(`Built-in plugin ${String(row.plugin_id)} not updated in ${workspaceId}:`, e));
    }
  } catch (e) {
    console.warn(`Built-in plugins not checked in ${workspaceId}:`, e);
  }
}
