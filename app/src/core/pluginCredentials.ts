// Workspace credentials (core/credentials.ts) for plugin views, by name. Only members who hold a credential get its
// secret. MakeWork's own plugins (built in, or a newer copy signed by MakeWork) use it as they are; any other plugin
// asks the member first, once per credential on this device.
import { credentialSecret, credentials } from "./credentials";
import { showNotice } from "./notices";
import { createSignal } from "solid-js";
import { readJson, writeJson } from "./storage";

// A plugin's permission to use one credential, given on this device. The credential's name is kept for showing.
export interface CredentialGrant {
  workspaceId: string;
  pluginId: string;
  credentialId: number;
  credentialName: string;
}

const grantsKey = "mw.plugins.credentialGrants";
const asking = new Map<string, Promise<boolean>>();
const readGrants = () => readJson<unknown>(grantsKey, []);
const [grants, setGrants] = createSignal<CredentialGrant[]>(
  Array.isArray(readGrants()) ? (readGrants() as unknown[]).filter((g): g is CredentialGrant => !!g && typeof g === "object") : []);

const sameGrant = (g: CredentialGrant, workspaceId: string, pluginId: string, credentialId: number) =>
  g.workspaceId === workspaceId && g.pluginId === pluginId && g.credentialId === credentialId;

function saveGrants(next: CredentialGrant[]) {
  setGrants(next);
  writeJson(grantsKey, next);
}

// Reactive.
export const credentialGrants = (pluginId: string) => grants().filter((g) => g.pluginId === pluginId);
export const revokeCredentialGrant = (grant: CredentialGrant) =>
  saveGrants(grants().filter((g) => !sameGrant(g, grant.workspaceId, grant.pluginId, grant.credentialId)));
export const revokeCredentialGrants = (pluginId: string) => saveGrants(grants().filter((g) => g.pluginId !== pluginId));

function ask(grant: CredentialGrant, pluginName: string): Promise<boolean> {
  const key = JSON.stringify([grant.workspaceId, grant.pluginId, grant.credentialId]);
  const credentialName = grant.credentialName;
  const pending = asking.get(key);
  if (pending) return pending;
  const answer = new Promise<boolean>((resolve) => {
    const allow = () => {
      revokeCredentialGrant(grant);
      saveGrants([...grants(), grant]);
      resolve(true);
    };
    showNotice(`${pluginName} wants a workspace credential`,
      `The plugin "${pluginName}" is not made by MakeWork and asks to use the credential "${credentialName}". `
      + "It could send the secret anywhere. Allow it only if you trust this plugin. You can take it back in Settings > Plugins.",
      [{ label: "Allow", run: allow }, { label: "Don't allow", run: () => resolve(false) }],
      () => resolve(false));
  }).finally(() => asking.delete(key));
  asking.set(key, answer);
  return answer;
}

export interface PluginIdentity {
  id: string;
  name: string;
  byMakeWork: boolean;
}

export const credentialNames = async (workspaceId: string): Promise<string[]> =>
  (await credentials(workspaceId)).map((row) => String(row.name));

// The secret, or null when there is no such credential, this account doesn't hold it, or the member said no.
export async function pluginCredential(workspaceId: string, plugin: PluginIdentity, name: string): Promise<string | null> {
  const row = (await credentials(workspaceId)).find((r) => String(r.name) === name);
  if (!row) return null;
  const id = Number(row.id);
  const secret = await credentialSecret(workspaceId, id);
  if (secret === null || plugin.byMakeWork) return secret;
  if (grants().some((g) => sameGrant(g, workspaceId, plugin.id, id))) return secret;
  return await ask({ workspaceId, pluginId: plugin.id, credentialId: id, credentialName: name }, plugin.name) ? secret : null;
}
