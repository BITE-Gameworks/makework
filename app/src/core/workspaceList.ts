// The account's workspace list as the user server keeps it (encrypted, core/vault.ts), and what this device remembers
// about leaving. A left workspace stays listed without its secret, so no device joins it again from an older copy.
import type { WorkspaceEntry } from "../p2p/workspaces";
import { readJson, writeJson } from "./storage";

export interface SavedServer {
  id: string;
  secret: string;
  v?: 2 | 3;
  generation?: number;
  recoverySecrets?: string[];
  at: number;
  left?: true;
  // The last name a device with its data saw, for devices that have none yet.
  name?: string;
}
// `explore`: the account was given its Explore MakeWork workspace.
export type SavedServers = { v: 1; servers: SavedServer[]; explore?: true };

const tombstone = (id: string): SavedServer => ({ id, secret: "", at: Date.now(), left: true });

export function listedEntry(entry: WorkspaceEntry, name?: string, at = Date.now()): SavedServer {
  return {
    id: entry.id, secret: entry.secret, v: entry.v, generation: entry.generation, recoverySecrets: entry.recoverySecrets, at,
    ...(name ? { name } : {}),
  };
}

// The list with this device's workspaces added, its newer secrets and names taken over, and `left` ones marked left.
// Null when nothing changes.
export function mergedList(
  current: SavedServers | null, here: WorkspaceEntry[], left: ReadonlySet<string>, nameOf: (id: string) => string | undefined,
): SavedServers | null {
  const servers = current?.servers ?? [];
  const local = new Map(here.map((entry) => [entry.id, entry]));
  const listed = new Set(servers.map((saved) => saved.id));
  const next = servers.map((saved) => {
    if (saved.left) return saved;
    if (left.has(saved.id)) return tombstone(saved.id);
    const name = nameOf(saved.id) ?? saved.name;
    const entry = local.get(saved.id);
    // A copy with an older secret, or none yet, must not overwrite the list's.
    if (!entry?.secret || (saved.generation ?? 0) > (entry.generation ?? 0)) return name ? { ...saved, name } : saved;
    return { ...saved, ...listedEntry(entry, name, saved.at) };
  });
  // A join still waiting for the room secret (an mw4 code) isn't listed until it has it.
  for (const entry of here)
    if (!listed.has(entry.id) && !left.has(entry.id) && entry.secret) next.push(listedEntry(entry, nameOf(entry.id)));
  for (const id of left) if (!listed.has(id)) next.push(tombstone(id));
  return JSON.stringify(next) === JSON.stringify(servers) ? null : { ...current, v: 1, servers: next };
}

export function withEntry(current: SavedServers | null, entry: SavedServer): SavedServers {
  return { ...current, v: 1, servers: [...(current?.servers ?? []).filter((saved) => saved.id !== entry.id), entry] };
}

// An account that never had a workspace on any device gets Explore MakeWork, once. Null when it isn't one.
export function claimedExplore(current: SavedServers | null): SavedServers | null {
  return current && (current.explore || current.servers.length > 0) ? null : { v: 1, servers: [], explore: true };
}

// A set of workspace ids kept on this device per account.
function keptIds(prefix: string) {
  const key = (accountId: string) => `${prefix}.${accountId}`;
  const ids = (accountId: string) => new Set(readJson<string[]>(key(accountId), []));
  const change = (accountId: string, id: string, has: boolean) => {
    const next = ids(accountId);
    if (has) next.add(id);
    else next.delete(id);
    writeJson(key(accountId), [...next]);
  };
  return { ids, add: (a: string, id: string) => change(a, id, true), remove: (a: string, id: string) => change(a, id, false) };
}

// Left here, until the account's list has it: a list that missed the leave (offline, the app closed) doesn't bring the
// workspace back.
export const leftHere = keptIds("mw.workspacesLeft");
// Left on another device, but the user wants to keep it on this one.
export const keptHere = keptIds("mw.workspacesKept");
