// The workspace's secrets (a model server's key, an account's token). A credential is a name plus one envelope per
// holder, each sealed to the holder's account key by whoever wrote it (the same sealing as private messages), so the
// workspace log never holds the secret in the clear. Whoever adds one owns it and chooses who gets it
// (p2p/credentialRules.ts). Someone who comes to have access later (a new member of a role, a bot's new host) waits
// until a manager gives it to them, so nobody gets a secret by giving themselves a role.
import type { ApiValue } from "../api/types";
import { isSealed, pairKeys, seal, unseal } from "../dm/crypto";
import {
  credentialHolders, isOwned, mayManageCredential, mayViewCredential, versionOf,
  type CredentialEvent, type CredentialRight, type CredentialSubject, type RowsOf,
} from "../p2p/credentialRules";
import type { Ledger } from "../p2p/ledger";
import { userNumberOf } from "../p2p/log";
import { publicKeysOf } from "../p2p/memberKeys";
import type { Row } from "../p2p/permissions";
import { account, accountAgreementKey } from "./account";
import { backUpCredential } from "./credentialBackup";
import { workspaceLedger } from "./serverless";
import { workspaceApi } from "./workspaces";

export interface CredentialAccess {
  subject: CredentialSubject;
  subjectId: number;
  can: CredentialRight;
}

export interface CredentialNote {
  userId: number;
  kind: CredentialEvent;
  at: string;
}

export interface CredentialInfo {
  id: number;
  name: string;
  // Null for one from before credentials had owners, until whoever added it opens the app.
  ownerId: number | null;
  addedBy: number;
  archived: boolean;
  // What the signed-in member may do.
  canView: boolean;
  canManage: boolean;
  canArchive: boolean;
  canErase: boolean;
  // This account can read the secret as it is now, and the one before it was last replaced.
  held: boolean;
  previousHeld: boolean;
  access: CredentialAccess[];
  // Have access but not the secret yet.
  waiting: number[];
  // Got this secret and have no access any more: they may still know it.
  former: number[];
  // Newest first.
  history: CredentialNote[];
}

const opened = new Map<string, string>();
const bots = (workspaceId: string) => workspaceApi(workspaceId).plugin("bots");
const rowsIn = (ledger: Ledger): RowsOf => (plugin, table, where = {}) => ledger.select(plugin, table, where as Record<string, ApiValue>) as Row[];

// Those in use, for pickers.
export const credentials = async (workspaceId: string): Promise<Row[]> =>
  (await bots(workspaceId).read("bots_credentials")).filter((row) => !row.archived_at);

function sealedIn(share: Row) {
  try {
    const sealed: unknown = JSON.parse(String(share.sealed));
    return isSealed(sealed) ? sealed : null;
  } catch {
    return null;
  }
}

// The shares of one version that their holder can open. A moved member's shares name their new account, but are
// sealed to the old one.
const sharesOf = (rows: RowsOf, credentialId: number, version: number) =>
  rows("bots", "bots_credential_shares", { credential_id: credentialId }).flatMap((share) => {
    const sealed = sealedIn(share);
    return versionOf(share) === version && sealed && userNumberOf(sealed.to) === Number(share.user_id) ? [{ userId: Number(share.user_id), sealed }] : [];
  });

export function credentialList(workspaceId: string): CredentialInfo[] {
  const ledger = workspaceLedger(workspaceId);
  if (!ledger) return [];
  const rows = rowsIn(ledger);
  const me = ledger.me;
  return rows("bots", "bots_credentials").map((row): CredentialInfo => {
    const owned = isOwned(row);
    const version = versionOf(row);
    const having = new Set(sharesOf(rows, row.id, version).map((share) => share.userId));
    const holders = owned ? credentialHolders(rows, row) : having;
    const canManage = owned && mayManageCredential(rows, row, me);
    return {
      id: row.id, name: String(row.name), ownerId: owned ? Number(row.owner_id) : null, addedBy: Number(row.created_by), archived: !!row.archived_at,
      canManage, canView: owned && mayViewCredential(rows, row, me), canArchive: owned && (canManage || me === ledger.owner),
      canErase: owned && !!row.archived_at && (Number(row.owner_id) === me || me === ledger.owner),
      held: having.has(me) && holders.has(me),
      previousHeld: version > 0 && sharesOf(rows, row.id, version - 1).some((share) => share.userId === me),
      access: rows("bots", "bots_credential_access", { credential_id: row.id })
        .map((a) => ({ subject: a.subject as CredentialSubject, subjectId: Number(a.subject_id), can: a.can as CredentialRight })),
      waiting: [...holders].filter((id) => !having.has(id)),
      former: [...having].filter((id) => !holders.has(id)),
      // Row ids are ordered by time, finer than the times noted.
      history: rows("bots", "bots_credential_events", { credential_id: row.id }).sort((a, b) => b.id - a.id)
        .map((e) => ({ userId: Number(e.user_id), kind: e.kind as CredentialEvent, at: String(e.at) })),
    };
  });
}

function opening(workspaceId: string) {
  const ledger = workspaceLedger(workspaceId);
  if (!ledger) throw new Error("This workspace is not open.");
  return { ledger, rows: rowsIn(ledger) };
}

async function sealFor(ledger: Ledger, workspaceId: string, credential: string, secret: string, userId: number): Promise<string | null> {
  const agreement = accountAgreementKey();
  const me = account();
  if (!agreement || !me) throw new Error("This account can't encrypt credentials on this device.");
  const holder = userId === ledger.me ? { id: me.id, publicKey: me.publicKey } : publicKeysOf(ledger).get(userId);
  if (!holder) return null;
  const keys = await pairKeys(agreement, me.id, holder);
  return JSON.stringify(await seal(keys, { id: `credential:${workspaceId}:${credential}:${userId}`, from: me.id, to: holder.id, at: Date.now() },
    { text: secret, attachments: [] }));
}

async function sealAll(ledger: Ledger, workspaceId: string, credential: string, secret: string, holders: Iterable<number>) {
  const all = await Promise.all([...holders].map(async (id) => ({ user_id: id, sealed: await sealFor(ledger, workspaceId, credential, secret, id) })));
  return JSON.stringify(all.filter((share) => share.sealed !== null));
}

// Resolves with whether the secret is also in the account's own backup.
export async function storeCredential(workspaceId: string, name: string, secret: string): Promise<{ id: number; backedUp: boolean }> {
  if (!secret) throw new Error("Enter the secret.");
  const { ledger } = opening(workspaceId);
  const shares = await sealAll(ledger, workspaceId, name, secret, [ledger.me]);
  const { id } = await bots(workspaceId).call<{ id: number }>("credential-create", { name, shares });
  return { id, backedUp: await backUpCredential(workspaceId, name, secret) };
}

// Goes to everyone who has the current secret and still has access, and to the owner.
export async function replaceCredential(workspaceId: string, id: number, secret: string): Promise<{ backedUp: boolean }> {
  if (!secret) throw new Error("Enter the secret.");
  const { ledger, rows } = opening(workspaceId);
  const [row] = rows("bots", "bots_credentials", { id });
  if (!row) throw new Error("That credential doesn't exist any more.");
  const allowed = credentialHolders(rows, row);
  const having = sharesOf(rows, id, versionOf(row)).map((share) => share.userId);
  const holders = new Set([ledger.me, Number(row.owner_id), ...having].filter((user) => allowed.has(user)));
  await bots(workspaceId).call("credential-replace", { id, shares: await sealAll(ledger, workspaceId, String(row.name), secret, holders) });
  return { backedUp: await backUpCredential(workspaceId, String(row.name), secret) };
}

// Brings back the secret from before the last replacement, as a new replacement.
export async function undoReplace(workspaceId: string, id: number): Promise<{ backedUp: boolean }> {
  const { rows } = opening(workspaceId);
  const [row] = rows("bots", "bots_credentials", { id });
  const secret = row ? await openShare(workspaceId, row, versionOf(row) - 1) : null;
  if (secret === null) throw new Error("This account doesn't have the earlier secret.");
  return replaceCredential(workspaceId, id, secret);
}

// Gives the secret to those with access who don't have it yet. Resolves with those it can't be sealed to yet, since
// this device doesn't know their key.
export async function giveCredential(workspaceId: string, id: number, userIds: number[]): Promise<number[]> {
  const { ledger, rows } = opening(workspaceId);
  const [row] = rows("bots", "bots_credentials", { id });
  const secret = await credentialSecret(workspaceId, id);
  if (!row || secret === null) throw new Error("This account doesn't have the secret, so it can't give it to others.");
  const missing: number[] = [];
  for (const userId of userIds) {
    const sealed = await sealFor(ledger, workspaceId, String(row.name), secret, userId);
    if (sealed === null) missing.push(userId);
    else await bots(workspaceId).call("credential-share", { id, user_id: userId, sealed });
  }
  return missing;
}

// Null takes the access away. Those who get access now get the secret too; resolves with those who have to wait.
export async function setCredentialAccess(workspaceId: string, id: number, subject: CredentialSubject, subjectId: number, can: CredentialRight | null): Promise<number[]> {
  const waitingBefore = new Set(credentialList(workspaceId).find((c) => c.id === id)?.waiting);
  await bots(workspaceId).call("credential-access", { id, subject, subject_id: subjectId, can: can ?? "" });
  const now = credentialList(workspaceId).find((c) => c.id === id);
  const added = now?.waiting.filter((user) => !waitingBefore.has(user)) ?? [];
  return can && now?.held && added.length ? giveCredential(workspaceId, id, added) : added;
}

export const archiveCredential = (workspaceId: string, id: number) => bots(workspaceId).call("credential-archive", { id });
export const restoreCredential = (workspaceId: string, id: number) => bots(workspaceId).call("credential-restore", { id });
export const eraseCredential = (workspaceId: string, id: number) => bots(workspaceId).call("credential-remove", { id });

// For showing it to the member, which its history notes.
export async function viewCredential(workspaceId: string, id: number): Promise<string> {
  const { ledger, rows } = opening(workspaceId);
  const [row] = rows("bots", "bots_credentials", { id });
  if (!row || !isOwned(row) || !mayViewCredential(rows, row, ledger.me)) throw new Error("You can't view this credential.");
  const secret = await openShare(workspaceId, row, versionOf(row));
  if (secret === null) throw new Error("This account doesn't have the secret yet. Someone who manages it can give it to you.");
  await bots(workspaceId).call("credential-viewed", { id });
  return secret;
}

// The secret for using it, if this account holds it and it isn't archived; null otherwise.
export async function credentialSecret(workspaceId: string, id: number): Promise<string | null> {
  const ledger = workspaceLedger(workspaceId);
  if (!ledger) return null;
  const rows = rowsIn(ledger);
  const [row] = rows("bots", "bots_credentials", { id });
  if (!row || row.archived_at || (isOwned(row) && !credentialHolders(rows, row).has(ledger.me))) return null;
  return openShare(workspaceId, row, versionOf(row));
}

async function openShare(workspaceId: string, row: Row, version: number): Promise<string | null> {
  const ledger = workspaceLedger(workspaceId);
  const agreement = accountAgreementKey();
  const me = account();
  if (!ledger || !agreement || !me) return null;
  const share = sharesOf(rowsIn(ledger), row.id, version).find((s) => s.userId === ledger.me);
  if (!share || share.sealed.to !== me.id) return null;
  const key = `${workspaceId}:${row.id}:${share.sealed.iv}`;
  const cached = opened.get(key);
  if (cached !== undefined) return cached;
  // Whoever sealed it, holder or not any more.
  const sender = share.sealed.from === me.id ? { id: me.id, publicKey: me.publicKey } : publicKeysOf(ledger).get(userNumberOf(share.sealed.from));
  if (!sender || sender.id !== share.sealed.from) return null;
  const payload = await unseal(await pairKeys(agreement, me.id, sender), share.sealed);
  if (!payload?.text) return null;
  opened.set(key, payload.text);
  return payload.text;
}

const adopting = new Set<string>();

// Credentials this member added before credentials had owners become theirs, and go into their backup. The workspace's
// owner takes those of members who left.
export async function adoptOwnCredentials(workspaceId: string): Promise<void> {
  const ledger = workspaceLedger(workspaceId);
  if (!ledger || !account() || adopting.has(workspaceId)) return;
  const rows = rowsIn(ledger);
  const old = rows("bots", "bots_credentials").filter((row) => !isOwned(row));
  if (!old.length) return;
  adopting.add(workspaceId);
  try {
    const gone = (user: ApiValue) => rows("members", "members_profiles", { user_id: user }).length === 0;
    const nodes = rows("nodes", "nodes_nodes").map((node) => Number(node.user_id)).join(",");
    for (const row of old) {
      if (Number(row.created_by) !== ledger.me && !(ledger.me === ledger.owner && gone(row.created_by))) continue;
      await bots(workspaceId).call("credential-adopt", { id: row.id, nodes });
      const secret = await credentialSecret(workspaceId, row.id);
      if (secret !== null) await backUpCredential(workspaceId, String(row.name), secret);
    }
  } finally {
    adopting.delete(workspaceId);
  }
}
