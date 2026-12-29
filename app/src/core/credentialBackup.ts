// A member's own copies of the workspace secrets they added or replaced, in their account's vault (core/vault.ts):
// encrypted for this account only and outside the workspace, so they outlast whatever happens to it.
import { readVaultDoc, updateVault } from "./vault";
import { workspaces } from "./workspaces";

const vaultName = "credentials";

export interface BackedUpCredential {
  workspaceId: string;
  workspaceName: string;
  name: string;
  secret: string;
  // Milliseconds since 1970.
  at: number;
}

const same = (a: BackedUpCredential, workspaceId: string, name: string) => a.workspaceId === workspaceId && a.name === name;
const listOf = (doc: unknown): BackedUpCredential[] => Array.isArray(doc) ? doc : [];

// Whether it was kept: an account that isn't on a user server has no vault, and it may be out of reach or full.
export async function backUpCredential(workspaceId: string, name: string, secret: string): Promise<boolean> {
  const entry = { workspaceId, workspaceName: workspaces.byId[workspaceId]?.info.name ?? "", name, secret, at: Date.now() };
  try {
    return await updateVault<BackedUpCredential[]>(vaultName, (now) => [...listOf(now).filter((b) => !same(b, workspaceId, name)), entry]) !== null;
  } catch (e) {
    console.warn("Credential not backed up:", e);
    return false;
  }
}

export const backedUpCredentials = async (): Promise<BackedUpCredential[]> => listOf(await readVaultDoc(vaultName));

export async function forgetBackup(workspaceId: string, name: string): Promise<void> {
  await updateVault<BackedUpCredential[]>(vaultName, (now) => listOf(now).filter((b) => !same(b, workspaceId, name)));
}
