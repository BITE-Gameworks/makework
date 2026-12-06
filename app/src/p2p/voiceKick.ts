// Members kept out of a channel's call for a while. Each kick is signed by who made it and judged by every device like a
// mute: that needs "Mute members" and a higher role. Every device and node leaves a kicked member out of the call by
// itself (voice.ts, node/host.ts), so it holds whatever the member's own app does. The kicks are not in the workspace's
// log: devices keep them until they end and give them to each other when they connect.
import { accountId, sign } from "../core/identity";
import { maxKickMs, receiveVoiceKick, registerVoiceKicks, type ActiveKick, type VoiceKicks } from "../voice/kick";
import type { Ledger } from "./ledger";
import { userNumberOf } from "./log";
import { fresh, jwk, verifySigned } from "./nodes";
import { roleTablesFrom, standing } from "./permissions";
import type { WorkspaceSync } from "./sync";

type Key = { x: string; y: string };
// `until` at or before `time`: ends an earlier kick.
type Kick = { user: number; target: number; channel: number; time: number; until: number; key: Key; sig: string };

const maxKicks = 500;
const ledgerWaitMs = 200;

const kickText = (workspaceId: string, k: Omit<Kick, "key" | "sig">) =>
  `makework-voice-kick\n${workspaceId}\n${k.user}\n${k.target}\n${k.channel}\n${k.time}\n${k.until}`;

export interface KickOptions {
  // This account's key; left out on a node, which only obeys kicks.
  signer?: () => { key: Key; privateKey: CryptoKey };
  // Where this device keeps them.
  store?: { load(): unknown; save(kicks: Kick[]): void };
}

export class VoiceKickLink implements VoiceKicks {
  // The last word of each moderator on each member and channel.
  private readonly kicks = new Map<string, Kick>();
  private readonly listeners = new Set<() => void>();
  private readonly cleanups: (() => void)[] = [];
  private readonly send: (message: { kicks: Kick[] }, peer?: string) => void = () => {};
  private wait: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly workspaceId: string, private readonly ledger: Ledger, sync: Pick<WorkspaceSync, "mesh" | "onPeers">,
    private readonly options: KickOptions = {}) {
    const stored = options.store?.load();
    for (const kick of Array.isArray(stored) ? (stored as Kick[]) : []) if (this.wellFormed(kick)) this.keep(kick);
    if (!sync.mesh) return;
    this.send = sync.mesh.channel<{ kicks: Kick[] }>("voice-kick", (message) =>
      void this.receive(message?.kicks).catch((e) => console.warn("Call kicks not handled:", e)));
    this.cleanups.push(
      sync.onPeers((peer) => {
        const known = this.current();
        if (known.length > 0) this.send({ kicks: known }, peer);
      }, () => {}),
      // Who may kick whom changed, or the roles only arrived now.
      ledger.subscribe((event) => {
        if (this.kicks.size === 0 || (event.plugin !== "roles" && event.plugin !== "bots")) return;
        this.wait ??= setTimeout(() => {
          this.wait = undefined;
          this.apply();
        }, ledgerWaitMs);
      }),
      () => clearTimeout(this.wait),
    );
    if (options.signer) this.cleanups.push(registerVoiceKicks(workspaceId, this));
  }

  close(): void {
    this.cleanups.forEach((cleanup) => cleanup());
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  async kick(target: number, channel: number, ms: number): Promise<void> {
    await this.say(target, channel, Math.min(ms, maxKickMs));
  }

  async lift(target: number, channel: number): Promise<void> {
    await this.say(target, channel, 0);
  }

  // A bot is also out while the member hosting it is: they could speak through it.
  find(user: number, channel: number): ActiveKick | null {
    if (this.kicks.size === 0) return null;
    const own = this.last(user, channel);
    if (own) return own;
    const [bot] = this.ledger.select("bots", "bots_bots", { user_id: user });
    return bot ? this.last(Number(bot.host), channel) : null;
  }

  of(user: number): ActiveKick[] {
    const channels = new Set([...this.kicks.values()].filter((k) => k.target === user).map((k) => k.channel));
    return [...channels].flatMap((channel) => this.last(user, channel) ?? []);
  }

  private async say(target: number, channel: number, ms: number): Promise<void> {
    const signer = this.options.signer?.();
    const user = this.ledger.me;
    if (!signer || !this.mayKick(user, target)) throw new Error("You can only do this to members below your highest role.");
    // After every earlier word on it, also one from a device whose clock is ahead.
    const before = [...this.kicks.values()].filter((k) => k.target === target && k.channel === channel).map((k) => k.time);
    const time = Math.max(Date.now(), ...before.map((t) => t + 1));
    const said = { user, target, channel, time, until: time + ms };
    const kick: Kick = { ...said, key: { x: signer.key.x, y: signer.key.y }, sig: await sign(signer.privateKey, kickText(this.workspaceId, said)) };
    this.keep(kick);
    this.send({ kicks: [kick] });
    this.changed();
  }

  private async receive(kicks: unknown): Promise<void> {
    let news = false;
    for (const kick of Array.isArray(kicks) ? (kicks as Kick[]).slice(0, maxKicks) : []) {
      if (!this.wellFormed(kick) || (this.kicks.get(keyOf(kick))?.time ?? 0) >= kick.time) continue;
      if (userNumberOf(await accountId(jwk(kick.key))) !== kick.user) continue;
      if (!(await verifySigned(kick.key, kickText(this.workspaceId, kick), kick.sig))) continue;
      news = this.keep(kick) || news;
    }
    if (news) this.changed();
  }

  private wellFormed(k: Kick): boolean {
    return !!k && [k.user, k.target, k.channel, k.time, k.until].every(Number.isSafeInteger) &&
      typeof k.key?.x === "string" && typeof k.key?.y === "string" &&
      k.until - k.time <= maxKickMs && k.until >= k.time && !this.over(k) && (k.time <= Date.now() || fresh(k.time));
  }

  // Kept for the longest a kick can last, also when ended early: an older kick it ended may still come from a device
  // that was offline.
  private over(k: Kick): boolean {
    return k.time + maxKickMs <= Date.now();
  }

  // Whether it was kept: a later word is, and there is room for one from someone who may not kick.
  private keep(kick: Kick): boolean {
    if ((this.kicks.get(keyOf(kick))?.time ?? 0) >= kick.time) return false;
    for (const [key, known] of this.kicks) if (this.over(known)) this.kicks.delete(key);
    if (this.kicks.size >= maxKicks) {
      if (!this.mayKick(kick.user, kick.target)) return false;
      for (const [key, known] of this.kicks) if (!this.mayKick(known.user, known.target)) this.kicks.delete(key);
    }
    this.kicks.set(keyOf(kick), kick);
    return true;
  }

  private current(): Kick[] {
    return [...this.kicks.values()].filter((k) => !this.over(k) && this.mayKick(k.user, k.target));
  }

  private changed(): void {
    this.options.store?.save([...this.kicks.values()].filter((k) => !this.over(k)));
    this.apply();
  }

  private apply(): void {
    for (const listener of this.listeners) listener();
    if (!this.options.signer) return;
    const bots = this.ledger.select("bots", "bots_bots", { host: this.ledger.me }).map((row) => Number(row.user_id));
    for (const user of [this.ledger.me, ...bots])
      for (const channel of new Set([...this.kicks.values()].map((k) => k.channel))) {
        const kick = this.find(user, channel);
        if (kick) receiveVoiceKick(this.workspaceId, user, kick);
      }
  }

  // The last word of those who may say it, if it is a kick that still goes on.
  private last(target: number, channel: number): ActiveKick | null {
    const last = [...this.kicks.values()]
      .filter((k) => k.target === target && k.channel === channel)
      .sort((a, b) => b.time - a.time)
      .find((k) => this.mayKick(k.user, target));
    return last && last.until > Date.now() ? { channel, by: last.user, until: last.until } : null;
  }

  private mayKick(user: number, target: number): boolean {
    const roles = roleTablesFrom((plugin, table) => this.ledger.select(plugin, table, {}));
    const by = standing(roles, user, this.ledger.owner), who = standing(roles, target, this.ledger.owner);
    return !by.banned && by.permissions.has("mute_members") && !who.owner && who.highest < by.highest;
  }
}

const keyOf = (k: Kick) => `${k.user}:${k.target}:${k.channel}`;
