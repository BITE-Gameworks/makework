import { createEffect, createRoot } from "solid-js";
import { contentBlob, whenKept } from "../core/content";
import { prepareUpload } from "../core/files";
import { can } from "../core/roles";
import { workspaceApi, workspaceList } from "../core/workspaces";
import { parseDeclared } from "../system/declared";
import { packagedBuiltIn } from "../system/packaged";
import {
  comparePluginVersions, pluginOfType, pluginPackage, plugins, sharesWithWorkspace, updateBuiltIn, validateWorkspacePluginUpdate, type PluginRecord,
} from "./registry";
import { declaredTypeOf, resolveDeclared } from "../system/declared";
import type { BotContext, ClientPlugin } from "./types";

// Gives the workspace a plugin's data side: its declared tables and its package (uploaded as content), which members
// without the plugin install from the workspace. Needs "Manage plugins".
export async function addPluginToWorkspace(workspaceId: string, plugin: ClientPlugin, channels = workspaceApi(workspaceId).plugin("channels")): Promise<void> {
  const { id, version } = plugin.manifest;
  const bytes = await pluginPackage(id);
  if (!bytes) throw new Error("This device doesn't have the plugin's package.");
  const upload = await prepareUpload(new File([bytes as BlobPart], `${id}.mwp`, { type: "application/zip" }));
  await channels.call("add-plugin", {
    plugin_id: id, version, manifest: JSON.stringify(resolveDeclared(plugin)), package: upload.url,
  });
}

// Whether the workspace already keeps a channel type's data side (a channels_plugins row with its data name).
export async function workspaceHas(workspaceId: string, type: string, channels = workspaceApi(workspaceId).plugin("channels")): Promise<boolean> {
  const rows = await channels.read("channels_plugins");
  return rows.some((row) => {
    try {
      return parseDeclared(String(row.manifest)).name === type;
    } catch {
      return false;
    }
  });
}

// Adds the built-in plugin behind a channel type to the workspace when its data needs one and the workspace has none,
// as making the first channel of that type does.
export async function addBuiltInFor(workspaceId: string, type: string, context?: BotContext): Promise<void> {
  const found = pluginOfType(type);
  if (!found || found.origin !== "built-in" || !sharesWithWorkspace(found) || declaredTypeOf(found.plugin.manifest) !== type) return;
  const channels = context?.write("channels");
  if (await workspaceHas(workspaceId, type, channels)) return;
  if (context && !context.can(context.bot.id, "manage_plugins"))
    throw new Error(`The bot needs Manage plugins to add the first ${type} channel. A member with that permission can add the plugin first.`);
  await addPluginToWorkspace(workspaceId, found.plugin, channels);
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
// Every member also takes a workspace's newer copy of a built-in when MakeWork signed it (registry `updateBuiltIn`), at
// once and whenever the workspace's plugins change.
export function keepBuiltInsCurrent(): void {
  const checked = new Set<string>();
  const followed = new Set<string>();
  createRoot(() => createEffect(() => {
    for (const workspace of workspaceList()) {
      if (workspace.status !== "ready") continue;
      if (!followed.has(workspace.id)) {
        followed.add(workspace.id);
        followSignedBuiltIns(workspace.id);
      }
      if (checked.has(workspace.id) || !can(workspace.id, "manage_plugins")) continue;
      checked.add(workspace.id);
      void updateBuiltIns(workspace.id);
    }
  }));
}

function followSignedBuiltIns(workspaceId: string): void {
  let running = Promise.resolve();
  const check = () => void (running = running.then(() => takeSignedBuiltIns(workspaceId)));
  workspaceApi(workspaceId).onEvent((event) => event.plugin === "channels" && event.table === "channels_plugins" && check());
  check();
}

async function takeSignedBuiltIns(workspaceId: string): Promise<void> {
  try {
    for (const row of await workspaceApi(workspaceId).plugin("channels").read("channels_plugins")) {
      const id = String(row.plugin_id);
      const current = plugins().find((r) => r.plugin.manifest.id === id);
      if (!current || (current.origin !== "built-in" && !current.updatesBuiltIn)) continue;
      if (comparePluginVersions(String(row.version), current.plugin.manifest.version) <= 0) continue;
      const url = String(row.package);
      if (!(await whenKept(workspaceId, url))) continue;
      await updateBuiltIn(new Uint8Array(await (await contentBlob(url, "application/zip")).arrayBuffer()));
    }
  } catch (e) {
    console.warn(`Newer built-in plugins not taken from ${workspaceId}:`, e);
  }
}

async function updateBuiltIns(workspaceId: string): Promise<void> {
  try {
    // A device that hasn't caught up would see old versions and update what another device already did.
    const sync = await import("../core/serverless");
    if (sync.isServerless(workspaceId) && !(await sync.whenCaughtUp(workspaceId))) return;
    const channels = workspaceApi(workspaceId).plugin("channels");
    const [rows, states, used] = await Promise.all([
      channels.read("channels_plugins"), channels.read("channels_plugin_state"), channels.read("channels_channels"),
    ]);
    const removed = (id: unknown) => states.some((state) => state.plugin_id === id && state.status === "removed");
    // Packaged built-ins register with a workspace's first channel of their type; channels made before that need it too.
    for (const record of plugins()) {
      const id = record.plugin.manifest.id;
      if (record.origin !== "built-in" || !sharesWithWorkspace(record) || !packagedBuiltIn(id)) continue;
      if (rows.some((row) => row.plugin_id === id) || removed(id) || !used.some((channel) => channel.type === id)) continue;
      await addPluginToWorkspace(workspaceId, record.plugin)
        .catch((e) => console.warn(`Built-in plugin ${id} not added to ${workspaceId}:`, e));
    }
    for (const row of rows) {
      if (newerOnDevice(row)?.origin !== "built-in") continue;
      if (removed(row.plugin_id)) continue;
      await updateWorkspacePluginFromDevice(workspaceId, row)
        .catch((e) => console.warn(`Built-in plugin ${String(row.plugin_id)} not updated in ${workspaceId}:`, e));
    }
  } catch (e) {
    console.warn(`Built-in plugins not checked in ${workspaceId}:`, e);
  }
}
