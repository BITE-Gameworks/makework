// Who may do what with a workspace credential, from its rows. Shared by the policy every member checks (policy.ts) and
// the app (core/credentials.ts), so both agree. Credentials without an `owner_id` are from before credentials had
// owners: they keep the rules they were made under (policy.ts), so old history replays the same.
import type { ApiValue } from "../api/types";
import type { Row } from "./permissions";

export type CredentialSubject = "member" | "role" | "bot" | "node";
// "use": bots and nodes work with it, and members through them, without getting it. "view": the member may also see it. "manage": also replace and share it.
export type CredentialRight = "use" | "view" | "manage";

export const credentialEvents = ["added", "viewed", "replaced", "archived", "restored", "shared", "unshared"] as const;
export type CredentialEvent = typeof credentialEvents[number];

export type RowsOf = (plugin: string, table: string, where?: Record<string, ApiValue>) => Row[];

const rightsOf: Record<CredentialSubject, CredentialRight[]> = {
  member: ["use", "view", "manage"], role: ["use", "view"], bot: ["use"], node: ["use"],
};

export const isCredentialAccess = (subject: unknown, right: unknown): boolean =>
  Object.hasOwn(rightsOf, String(subject)) && rightsOf[subject as CredentialSubject].includes(right as CredentialRight);

export const isOwned = (credential: Readonly<Record<string, unknown>>) => credential.owner_id != null;
export const versionOf = (row: Readonly<Record<string, unknown>>) => Number(row.version ?? 0);

const accessRows = (rows: RowsOf, credentialId: number) => rows("bots", "bots_credential_access", { credential_id: credentialId });
const activeNode = (rows: RowsOf, userId: number) => rows("nodes", "nodes_nodes", { user_id: userId }).some((node) => node.status === "authorized");
const isPresent = (rows: RowsOf, userId: number) => rows("members", "members_kicks", { user_id: userId }).length === 0
  || rows("members", "members_profiles", { user_id: userId }).length > 0;

// Replacing it, archiving it and choosing who gets it.
export function mayManageCredential(rows: RowsOf, credential: Row, userId: number): boolean {
  return Number(credential.owner_id) === userId
    || accessRows(rows, credential.id).some((a) => a.subject === "member" && Number(a.subject_id) === userId && a.can === "manage");
}

// Seeing the secret in the app.
export const mayViewCredential = (rows: RowsOf, credential: Row, userId: number) => reaches(rows, credential, userId, false);
// Having a bot work with it for them, such as posting on an account.
export const mayUseCredential = (rows: RowsOf, credential: Row, userId: number) => isPresent(rows, userId)
  && !rows("roles", "roles_bans").some((ban) => Number(ban.user_id) === userId) && reaches(rows, credential, userId, true);

function reaches(rows: RowsOf, credential: Row, userId: number, use: boolean): boolean {
  if (mayManageCredential(rows, credential, userId)) return true;
  const mine = new Set(rows("roles", "roles_members", { user_id: userId }).map((m) => Number(m.role_id)));
  return accessRows(rows, credential.id).filter((a) => use || a.can !== "use").some((a) => a.subject === "member" ? Number(a.subject_id) === userId
    : a.subject === "role" && mine.has(Number(a.subject_id)));
}

// Everyone the secret may be sealed to: those who may view it, the nodes that use it and the members who run the bots
// that do.
export function credentialHolders(rows: RowsOf, credential: Row): Set<number> {
  const holders = new Set<number>([Number(credential.owner_id)]);
  for (const access of accessRows(rows, credential.id)) {
    const id = Number(access.subject_id);
    if (access.can === "use" && (access.subject === "member" || access.subject === "role")) continue;
    if (access.subject === "member") holders.add(id);
    else if (access.subject === "role") rows("roles", "roles_members", { role_id: id }).forEach((m) => holders.add(Number(m.user_id)));
    else if (access.subject === "node" && activeNode(rows, id)) holders.add(id);
    else if (access.subject === "bot") rows("bots", "bots_bots", { user_id: id }).forEach((bot) => bot.host != null && holders.add(Number(bot.host)));
  }
  const banned = new Set(rows("roles", "roles_bans").map((ban) => Number(ban.user_id)));
  return new Set([...holders].filter((id) => !banned.has(id) && isPresent(rows, id)));
}
