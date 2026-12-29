import { createEffect, createRoot } from "solid-js";
import { contentBlob, whenKept } from "../core/content";
import { prepareUpload } from "../core/files";
import { typeLoads } from "../core/lightMode";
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
  if (!typeLoads(type)) await (await import("./builtin")).registerEveryBuiltIn();
  const found = pluginOfType(type);
  if (!found || found.origin !== "built-in" || !sharesWithWorkspace(found) || declaredTypeOf(found.plugin.manifest) !== type) return;
  const channels = context?.write("channels");
  if (await workspaceHas(workspaceId, type, channels)) return;
  // The app of a member with Manage plugins adds it once the channel is there (`addPluginsOfChannels`).
  if (context && !context.can(context.bot.id, "manage_plugins")) return;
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
        followNewChannels(workspace.id);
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

// Members who manage channels but not plugins can make the first channel of a built-in type: the app of any member with
// Manage plugins then gives the workspace its plugin, at once or when it next opens the workspace.
const mostWaitMs = 4000;
function followNewChannels(workspaceId: string): void {
  let running = Promise.resolve();
  workspaceApi(workspaceId).onEvent((event) => {
    if (event.plugin !== "channels" || event.table !== "channels_channels" || event.change !== "insert" || !can(workspaceId, "manage_plugins")) return;
    running = running.then(async () => {
      // Several managers can be online: each waits a different time, so one adds it and the others see that it did.
      await new Promise((done) => setTimeout(done, Math.random() * mostWaitMs));
      if (!(await caughtUp(workspaceId))) return;
      if (await lacksLeftOutPlugin(workspaceId)) await (await import("./builtin")).registerEveryBuiltIn();
      await addPluginsOfChannels(workspaceId);
    }).catch((e) => console.warn(`Plugins of new channels not added to ${workspaceId}:`, e));
  });
}

// Whether a channel's type is one lightweight mode leaves out and the workspace has no plugin for it yet.
async function lacksLeftOutPlugin(workspaceId: string): Promise<boolean> {
  const used = await workspaceApi(workspaceId).plugin("channels").read("channels_channels");
  for (const type of new Set(used.map((channel) => String(channel.type))))
    if (!typeLoads(type) && !(await workspaceHas(workspaceId, type))) return true;
  return false;
}

export async function addPluginsOfChannels(workspaceId: string): Promise<void> {
  const channels = workspaceApi(workspaceId).plugin("channels");
  const [rows, states, used] = await Promise.all([
    channels.read("channels_plugins"), channels.read("channels_plugin_state"), channels.read("channels_channels"),
  ]);
  const types = new Set(used.map((channel) => channel.type));
  for (const record of plugins()) {
    const { id } = record.plugin.manifest;
    if (record.origin !== "built-in" || !sharesWithWorkspace(record) || !types.has(declaredTypeOf(record.plugin.manifest))) continue;
    if (rows.some((row) => row.plugin_id === id) || states.some((state) => state.plugin_id === id && state.status === "removed")) continue;
    await addPluginToWorkspace(workspaceId, record.plugin).catch((e) => console.warn(`Built-in plugin ${id} not added to ${workspaceId}:`, e));
  }
}

// Whether a channel can't be used until its built-in plugin is in the workspace.
export function waitsForPlugin(type: string): boolean {
  const found = pluginOfType(type);
  return found?.origin === "built-in" && sharesWithWorkspace(found) && declaredTypeOf(found.plugin.manifest) === type && !packagedBuiltIn(type);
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

async function caughtUp(workspaceId: string): Promise<boolean> {
  const sync = await import("../core/serverless");
  return !sync.isServerless(workspaceId) || sync.whenCaughtUp(workspaceId);
}

async function updateBuiltIns(workspaceId: string): Promise<void> {
  try {
    // A device that hasn't caught up would see old versions and update what another device already did.
    if (!(await caughtUp(workspaceId))) return;
    const channels = workspaceApi(workspaceId).plugin("channels");
    const [rows, states] = await Promise.all([channels.read("channels_plugins"), channels.read("channels_plugin_state")]);
    const removed = (id: unknown) => states.some((state) => state.plugin_id === id && state.status === "removed");
    await addPluginsOfChannels(workspaceId);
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
