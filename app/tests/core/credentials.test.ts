import { mayUseCredential } from "../../src/p2p/credentialRules";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { createIdentity } from "../../src/core/identity";
import { MockTransport } from "../../src/mock/transport";
import { memoryCommits } from "../../src/p2p/commits";
import { createLedgerBackend, Ledger } from "../../src/p2p/ledger";
import { workspacePolicy } from "../../src/p2p/policy";
import { bots } from "../../src/system/bots";
import { members } from "../../src/system/members";
import { nodes } from "../../src/system/nodes";
import { roles } from "../../src/system/roles";

// The app's own state, switched between members: each has an account, a ledger and a vault of their own.
const now = vi.hoisted(() => ({ who: null as unknown as { id: string; publicKey: { x: string; y: string }; agreement: CryptoKey; ledger: unknown; api: unknown; vault: Map<string, unknown> } }));
vi.mock("../../src/core/account", () => ({
  account: () => ({ id: now.who.id, publicKey: now.who.publicKey }), accountAgreementKey: () => now.who.agreement,
}));
vi.mock("../../src/core/serverless", () => ({ workspaceLedger: () => now.who.ledger }));
vi.mock("../../src/core/workspaces", () => ({ workspaceApi: () => now.who.api, workspaces: { byId: {} } }));
vi.mock("../../src/core/vault", () => ({
  readVaultDoc: async (name: string) => now.who.vault.get(name) ?? null,
  updateVault: async (name: string, change: (doc: unknown) => unknown) => {
    const next = change(now.who.vault.get(name) ?? null);
    now.who.vault.set(name, next);
    return next;
  },
}));

const {
  adoptOwnCredentials, archiveCredential, credentialList, credentialSecret, credentials, eraseCredential, giveCredential, replaceCredential,
  restoreCredential, setCredentialAccess, storeCredential, undoReplace, viewCredential,
} = await import("../../src/core/credentials");
const { backedUpCredentials } = await import("../../src/core/credentialBackup");

const w = "w";
async function person() {
  const identity = await createIdentity(true);
  const jwk = await crypto.subtle.exportKey("jwk", identity.privateKey);
  const agreement = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { id: identity.id, publicKey: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey, agreement };
}
async function join(workspaceId: string, who: Awaited<ReturnType<typeof person>>) {
  const ledger = new Ledger(workspaceId, { author: who.id, key: who.publicKey, privateKey: who.privateKey, replica: crypto.randomUUID() }, workspacePolicy, memoryCommits());
  const backend = createLedgerBackend(ledger);
  for (const plugin of [members, roles, bots, nodes]) backend.load(plugin);
  await ledger.load();
  return { ...who, ledger, api: new ApiClient(new MockTransport(backend)), me: ledger.me, vault: new Map<string, unknown>() };
}
type Person = Awaited<ReturnType<typeof join>>;
async function sync(...all: Person[]) {
  for (const from of all) await from.ledger.flush();
  for (const from of all) for (const to of all) if (from !== to) await to.ledger.receive(await from.ledger.missing(to.ledger.vector()));
}
const as = (who: Person) => { now.who = who as unknown as typeof now.who; };

let owner: Person, keeper: Person, other: Person;
let role: number;
beforeEach(async () => {
  const first = await person();
  const { workspaceId, genesis } = await Ledger.createGenesis({ author: first.id, key: first.publicKey, privateKey: first.privateKey, replica: crypto.randomUUID() });
  owner = await join(workspaceId, first);
  await owner.ledger.adopt(genesis);
  keeper = await join(workspaceId, await person());
  other = await join(workspaceId, await person());
  await sync(owner, keeper, other);
  for (const m of [owner, keeper, other]) await m.api.plugin("members").call("set-profile", { username: "someone", display_name: "Someone", color: "#123456" });
  await sync(owner, keeper, other);
  role = (await owner.api.plugin("roles").call<{ id: number }>("create-role", { name: "keeper", permissions: "store_credentials" })).id;
  await owner.api.plugin("roles").call("assign-role", { user_id: keeper.me, role_id: role });
  await sync(owner, keeper, other);
});

const info = (id: number) => credentialList(w).find((c) => c.id === id)!;

describe("workspace credentials", () => {
  it("are readable by whoever added them and those given access only", async () => {
    as(keeper);
    const { id, backedUp } = await storeCredential(w, "key", "s3cret");
    expect(backedUp).toBe(true);
    await sync(owner, keeper, other);
    for (const m of [owner, other]) {
      as(m);
      expect(await credentialSecret(w, id)).toBeNull();
      await expect(viewCredential(w, id)).rejects.toThrow(/can't view/);
    }
    as(keeper);
    expect(await setCredentialAccess(w, id, "member", other.me, "view")).toEqual([]);
    await sync(owner, keeper, other);
    as(other);
    expect(await viewCredential(w, id)).toBe("s3cret");
    expect(info(id).history[0]).toMatchObject({ kind: "viewed", userId: other.me });
    as(owner);
    expect(await credentialSecret(w, id)).toBeNull();
  });

  it("let members given Can use work through them without the secret", async () => {
    as(keeper);
    const { id } = await storeCredential(w, "account", "s3cret");
    await sync(owner, keeper, other);
    const rowsOf = (p: Person) => (plugin: string, table: string, where = {}) => p.ledger.select(plugin, table, where) as never;
    const may = (p: Person) => mayUseCredential(rowsOf(p), p.ledger.select("bots", "bots_credentials", { id })[0] as never, other.me);
    expect(may(owner)).toBe(false);
    await setCredentialAccess(w, id, "member", other.me, "use");
    await sync(owner, keeper, other);
    expect(may(owner)).toBe(true);
    as(other);
    expect(await credentialSecret(w, id)).toBeNull();
    await expect(viewCredential(w, id)).rejects.toThrow(/can't view/);
  });

  it("wait for approval when someone comes to a role later", async () => {
    as(keeper);
    const { id } = await storeCredential(w, "key", "s3cret");
    await setCredentialAccess(w, id, "role", role, "view");
    await sync(owner, keeper, other);
    await owner.api.plugin("roles").call("assign-role", { user_id: owner.me, role_id: role });
    await sync(owner, keeper, other);
    as(owner);
    expect(await credentialSecret(w, id)).toBeNull();
    as(keeper);
    await adoptOwnCredentials(w);
    expect(info(id).waiting).toEqual([owner.me]);
    await giveCredential(w, id, info(id).waiting);
    await sync(owner, keeper, other);
    as(owner);
    expect(await credentialSecret(w, id)).toBe("s3cret");
  });

  it("reach new secrets only for those who still have access, and say who may know the old one", async () => {
    as(keeper);
    const { id } = await storeCredential(w, "key", "one");
    await setCredentialAccess(w, id, "member", other.me, "view");
    await sync(owner, keeper, other);
    await setCredentialAccess(w, id, "member", other.me, null);
    expect(info(id).former).toEqual([other.me]);
    await sync(owner, keeper, other);
    as(other);
    expect(await credentialSecret(w, id)).toBeNull();
    as(keeper);
    await replaceCredential(w, id, "two");
    expect(info(id)).toMatchObject({ former: [], previousHeld: true });
    expect(await credentialSecret(w, id)).toBe("two");
    await undoReplace(w, id);
    expect(await credentialSecret(w, id)).toBe("one");
  });

  it("stop working while archived, and outlast being erased in the adder's backup", async () => {
    as(keeper);
    const { id } = await storeCredential(w, "key", "s3cret");
    await sync(owner, keeper, other);
    as(owner);
    await archiveCredential(w, id);
    await sync(owner, keeper, other);
    as(keeper);
    expect(await credentialSecret(w, id)).toBeNull();
    expect(await credentials(w)).toEqual([]);
    await restoreCredential(w, id);
    expect(await credentialSecret(w, id)).toBe("s3cret");
    await sync(owner, keeper, other);
    as(owner);
    await archiveCredential(w, id);
    await eraseCredential(w, id);
    await sync(owner, keeper, other);
    as(keeper);
    expect(credentialList(w)).toEqual([]);
    expect(await backedUpCredentials()).toMatchObject([{ name: "key", secret: "s3cret" }]);
  });
});
