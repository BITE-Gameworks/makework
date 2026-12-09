import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentity, sign } from "../../src/core/identity";
import type { Ledger } from "../../src/p2p/ledger";
import { userNumberOf } from "../../src/p2p/log";
import { VoiceKickLink } from "../../src/p2p/voiceKick";
import { maxKickMs, onVoiceKick } from "../../src/voice/kick";

const call = 5, bot = 777, minute = 60_000;
type Message = { kicks: Record<string, unknown>[] };

async function person() {
  const identity = await createIdentity(false);
  return { user: userNumberOf(identity.id), key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey };
}
type Person = Awaited<ReturnType<typeof person>>;

describe("keeping a member out of a call", () => {
  let moderator: Person, member: Person, other: Person;
  let rows: Record<string, Record<string, unknown>[]>;
  let closers: (() => void)[];
  const removed = vi.fn();

  beforeEach(async () => {
    [moderator, member, other] = [await person(), await person(), await person()];
    rows = {
      roles_roles: [{ id: 1, everyone: true, position: 0, permissions: "" }, { id: 2, position: 2, permissions: "mute_members" }, { id: 3, position: 3, permissions: "" }],
      roles_members: [{ id: 1, role_id: 2, user_id: moderator.user }],
      bots_bots: [{ id: 1, user_id: bot, host: member.user }],
    };
    closers = [onVoiceKick(removed)];
  });
  afterEach(() => {
    closers.forEach((close) => close());
    removed.mockClear();
    vi.useRealTimers();
  });

  function device(me: Person, stored?: unknown) {
    const ledger = {
      me: me.user, owner: 1, subscribe: () => () => {},
      select: (_: string, table: string, where: Record<string, unknown> = {}) => (rows[table] ?? []).filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    } as unknown as Ledger;
    const sent: Message[] = [];
    let receive = (_: Message) => {};
    let meet = (_: string) => {};
    const store = { saved: stored, load: () => stored, save: (kicks: unknown) => void (store.saved = kicks) };
    const link = new VoiceKickLink("w", ledger, {
      mesh: { channel: (_: string, handler: typeof receive) => { receive = handler; return (m: Message) => void sent.push(m); } },
      onPeers: (joined: typeof meet) => { meet = joined; return () => {}; },
    } as never, { signer: () => me, store });
    closers.push(() => link.close());
    return { link, sent, store, receive: async (m: Message) => { receive(m); await new Promise((r) => setTimeout(r, 30)); }, meet: () => meet("peer") };
  }

  it("holds on every device until it ends, for their bots too", async () => {
    const a = device(moderator), b = device(other), c = device(member);
    await a.link.kick(member.user, call, 5 * minute);
    await b.receive(a.sent[0]);
    await c.receive(a.sent[0]);
    for (const { link } of [a, b, c]) {
      expect(link.find(member.user, call)).toMatchObject({ by: moderator.user, channel: call });
      expect(link.find(bot, call)).not.toBeNull();
      expect(link.find(member.user, 6)).toBeNull();
      expect(link.find(other.user, call)).toBeNull();
    }
    expect(removed.mock.calls.map(([, user]) => user).sort()).toEqual([member.user, bot].sort());
    vi.useFakeTimers({ now: Date.now() + 5 * minute + 1 });
    expect(b.link.find(member.user, call)).toBeNull();
  });

  it("is given to devices that connect later, and kept over a restart", async () => {
    const a = device(moderator), b = device(other), late = device(other);
    await a.link.kick(member.user, call, minute);
    await b.receive(a.sent[0]);
    b.meet();
    await late.receive(b.sent[0]);
    expect(late.link.find(member.user, call)).not.toBeNull();
    expect(device(other, b.store.saved).link.find(member.user, call)).not.toBeNull();
  });

  it("ends early, also when the kick comes again from a device that missed that", async () => {
    const a = device(moderator), b = device(other);
    await a.link.kick(member.user, call, maxKickMs);
    await a.link.lift(member.user, call);
    await b.receive(a.sent[0]);
    expect(b.link.find(member.user, call)).not.toBeNull();
    await b.receive(a.sent[1]);
    await b.receive(a.sent[0]);
    expect(b.link.find(member.user, call)).toBeNull();
    expect(b.link.of(member.user)).toEqual([]);
  });

  it("needs Mute members and a higher role, on the receiving device too", async () => {
    await expect(device(other).link.kick(member.user, call, minute)).rejects.toThrow("below or at your highest role");
    const a = device(moderator), b = device(other);
    await a.link.kick(member.user, call, minute);
    await b.receive(a.sent[0]);
    rows.roles_members.push({ id: 2, role_id: 3, user_id: member.user });
    expect(b.link.find(member.user, call)).toBeNull();
  });

  it("lets moderators of the same role kick each other, not themselves or @everyone peers", async () => {
    rows.roles_members.push({ id: 2, role_id: 2, user_id: other.user });
    const a = device(moderator), b = device(other);
    await b.link.kick(moderator.user, call, minute);
    await a.receive(b.sent[0]);
    expect(a.link.find(moderator.user, call)).toMatchObject({ by: other.user });
    await expect(a.link.kick(moderator.user, call, minute)).rejects.toThrow();
    rows.roles_roles[0].permissions = "mute_members";
    await expect(device(member).link.kick(bot, call, minute)).rejects.toThrow();
  });

  it("lets only someone with every permission kick the owner", async () => {
    const owner = { ...other, user: 1 };
    await expect(device(moderator).link.kick(owner.user, call, minute)).rejects.toThrow();
    rows.roles_roles.push({ id: 4, position: 1, permissions: "administrator" });
    rows.roles_members.push({ id: 2, role_id: 4, user_id: member.user });
    const a = device(member);
    await a.link.kick(owner.user, call, minute);
    expect(a.link.find(owner.user, call)).toMatchObject({ by: member.user });
  });

  it("refuses altered, forged and too long ones", async () => {
    const a = device(moderator), b = device(other);
    await a.link.kick(member.user, call, minute);
    const [kick] = a.sent[0].kicks;
    const forge = async (change: object, by: Person) => {
      const k = { ...kick, ...change } as Record<string, unknown>;
      return { ...k, key: by.key, sig: await sign(by.privateKey, `makework-voice-kick\nw\n${k.user}\n${k.target}\n${k.channel}\n${k.time}\n${k.until}`) };
    };
    await b.receive({ kicks: [
      { ...kick, until: Number(kick.until) + minute }, { ...kick, target: other.user },
      await forge({}, member), await forge({ until: Number(kick.time) + maxKickMs + 1 }, moderator),
      await forge({ time: Date.now() + 60 * minute, until: Date.now() + 61 * minute }, moderator),
    ] });
    expect(b.link.find(member.user, call)).toBeNull();
    expect(b.link.find(other.user, call)).toBeNull();
  });
});
