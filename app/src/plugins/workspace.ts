import { prepareUpload } from "../core/files";
import { workspaceApi } from "../core/workspaces";
import { parseDeclared } from "../system/declared";
import { pluginPackage, validateWorkspacePluginUpdate } from "./registry";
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
