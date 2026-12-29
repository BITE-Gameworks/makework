// The bot that works with a socials channel's accounts: it sends approved posts and replies, and brings in messages and
// numbers. One device runs it at a time, so nothing goes out twice. What may already be out is never sent again by
// itself: a send that broke off is left to a person.
import type { ApiValue } from "../../../api/types";
import { encodeEmoji } from "../../../markdown/emoji";
import { Changes } from "../../batch";
import type { BotContext, BotType } from "../../types";
import { alertsOf, wordsFor } from "./alerts";
import { isDue, loadSocials, outgoingTexts, problemsFor, tables, textFor, type Account, type Post, type Socials, type Target } from "./model";
import { cleanNumbers, type Numbers } from "./numbers";
import { adapters } from "./platforms";
import { ServiceError, type Api, type Sent, type Tokens, type Upload } from "./platforms/api";
import { byHand, platformOf, type PlatformId } from "./platforms/list";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const passEveryMs = 30_000;
// Changes come in bursts.
const settleMs = 700;
const inboxEveryMs: Partial<Record<PlatformId, number>> = { bluesky: 2 * minute, mastodon: 2 * minute, youtube: 10 * minute, instagram: 10 * minute };
const measureEveryMs = 3 * hour;
// X charges for each post read.
const measureXEveryMs = day;
const insightsEveryMs = 12 * hour;
const measuredForMs = 30 * day;
const mostMeasured = 100;
// Older messages aren't brought in when an account is connected.
const inboxFromMs = 14 * day;
// A post whose time passed longer ago than this, while no device ran the bot, waits for a person.
const lateMs = 12 * hour;
const maxMessage = 5000;
const waitAfterErrorMs = 5 * minute;
const waitAfterLimitMs = 15 * minute;

// Kept on this device: when to look again, and the approvals and replies already used.
interface Notes { inboxAt: number; measuredAt: number; insightsAt?: number; used: number[] }
const mostUsed = 1000;
const mostTold = 3000;

const maxSeenText = 300;
const counted = ["likes", "replies", "shares", "views"] as const;
const sameNumbers = (a: Numbers, b: Numbers) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

const linkKey = (url: string) => url.replace(/[?#].*$/, "").replace(/\/$/, "").replace(/^https?:\/\/(www\.)?/, "");

const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
// Platforms count their ids up; the newest is the longest, then the largest.
const newest = (ids: string[]) => ids.reduce<string | null>((top, id) => (top === null || id.length > top.length || (id.length === top.length && id > top) ? id : top), null);

async function fingerprint(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

class AccountWork {
  private notes: Notes;
  // This pass changed the numbers, so the rows read before it are old.
  private measured = false;
  private posted = false;
  private readonly notesKey: string;

  constructor(private readonly context: BotContext, private readonly channelId: number, private readonly account: Account, private readonly socials: Socials) {
    this.notesKey = `account:${account.id}`;
    this.notes = { inboxAt: 0, measuredAt: 0, used: [], ...(JSON.parse(context.services.notes.get(this.notesKey) ?? "{}") as Partial<Notes>) };
  }

  private get table() { return this.context.write("socials"); }
  private get adapter() { return adapters[this.account.platform]!; }
  private remember(changes: Partial<Notes>) {
    this.notes = { ...this.notes, ...changes };
    this.context.services.notes.set(this.notesKey, JSON.stringify(this.notes));
  }

  private async open(posting: () => void = () => {}): Promise<Api> {
    const { services } = this.context;
    const id = this.account.credentialId!;
    const secret = await services.credential(id);
    if (!secret) throw new ServiceError("The bot has no access to this account's credential. Connect the account again.", 401, true);
    // Refreshed tokens replace each other, so the newest are kept here; a credential that changed starts over.
    const from = await fingerprint(secret);
    const kept = JSON.parse(await services.session.get(`account:${id}`) ?? "null") as { from: string; tokens: Tokens } | null;
    return {
      request: services.request,
      tokens: kept?.from === from ? kept.tokens : JSON.parse(secret) as Tokens,
      save: (tokens) => services.session.set(`account:${id}`, JSON.stringify({ from, tokens })),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      posting: async () => posting(),
    };
  }

  // Sends something once. `use` is what allowed it (an approval, a reply): it is spent when the platform may have taken it.
  private async send(use: number, work: (api: Api) => Promise<Sent>): Promise<{ status: "sent" | "failed" | "unsure" | "again"; error: string; sent?: Sent; cause?: unknown }> {
    let posting = false;
    try {
      const sent = await work(await this.open(() => {
        posting = true;
        this.remember({ used: [...this.notes.used, use].slice(-mostUsed) });
      }));
      return { status: "sent", error: "", sent };
    } catch (cause) {
      const refused = cause instanceof ServiceError && cause.definite;
      if (posting && !refused) return { status: "unsure", error: `${words(cause)} It may be out already: look before sending it again.`, cause };
      return { status: refused || cause instanceof ServiceError ? "failed" : "again", error: words(cause), cause };
    }
  }

  private async uploads(post: Post): Promise<Upload[]> {
    const files = [];
    for (const m of post.media) {
      const blob = await this.context.services.file(m.url);
      if (!blob) throw new Error(`${m.name} isn't on this device yet.`);
      files.push({ blob, name: m.name, mime: m.mime, alt: m.alt, width: m.width, height: m.height });
    }
    return files;
  }

  private setTarget(target: Target, values: Record<string, ApiValue>) {
    return this.table.update(tables.targets, values, { id: target.id });
  }

  async posts(): Promise<void> {
    for (const post of this.socials.posts) for (const target of post.targets) {
      if (target.accountId !== this.account.id) continue;
      if (target.status === "sending") {
        await this.setTarget(target, { status: "unsure", error: "MakeWork stopped while sending this. It may be out already: look before sending it again." });
        continue;
      }
      const { approval } = target;
      if (target.status !== "waiting" || !approval || byHand(this.account, post.media) || !isDue(post, Date.now()) || this.notes.used.includes(approval.id)) continue;
      const problem = Date.now() - Math.max(Date.parse(post.scheduledAt || approval.at) || 0, Date.parse(approval.at) || 0) > lateMs
        ? "Its time passed while no device was running the bot. Send it now, or choose a new time."
        : problemsFor(post, target, this.account).join(" ");
      if (problem) {
        await this.setTarget(target, { status: "failed", error: problem });
        continue;
      }
      this.posted = true;
      await this.setTarget(target, { status: "sending", error: "" });
      const { status, error, sent, cause } = await this.send(approval.id, async (api) => this.adapter.publish!(api, {
        text: outgoingTexts(this.account.platform, textFor(post, target))[0], more: outgoingTexts(this.account.platform, textFor(post, target)).slice(1), title: post.title, media: await this.uploads(post), privacy: target.options.privacy, key: `makework-${approval.id}`,
      }));
      await this.setTarget(target, status === "sent" ? { status, error: "", remote_id: sent!.remoteId, url: sent!.url, sent_at: new Date().toISOString() }
        : { status: status === "again" ? "waiting" : status, error });
      if (status === "again") throw cause;
      await this.context.log(status === "sent" ? `Posted to ${this.account.handle}.` : `Posting to ${this.account.handle} failed: ${error}`);
    }
  }

  async replies(): Promise<void> {
    const answers = new Map((await this.context.read("socials", tables.answers, { channel_id: this.channelId })).map((a) => [Number(a.reply_id), a]));
    for (const message of this.socials.messages) for (const reply of message.accountId === this.account.id ? message.replies : []) {
      const answer = answers.get(reply.id);
      if (answer?.status === "sending")
        await this.table.update(tables.answers, { status: "unsure", error: "MakeWork stopped while sending this. It may be out already." }, { id: Number(answer.id) });
      if ((answer && answer.status !== "waiting") || this.notes.used.includes(reply.id) || !this.adapter.reply) continue;
      const allowed = !this.context.member(reply.userId).bot && this.context.services.mayUse(this.account.credentialId!, reply.userId);
      const at = new Date().toISOString();
      const id = answer ? Number(answer.id)
        : await this.table.insert(tables.answers, { channel_id: this.channelId, reply_id: reply.id, status: allowed ? "sending" : "failed", error: allowed ? "" : "They may not use this account.", at });
      if (!allowed) continue;
      if (answer) await this.table.update(tables.answers, { status: "sending", error: "" }, { id });
      const { status, error, sent, cause } = await this.send(reply.id, (api) => this.adapter.reply!(api, message, reply.text, `makework-${reply.id}`));
      await this.table.update(tables.answers, { status: status === "again" ? "waiting" : status, error, url: sent?.url ?? "" }, { id });
      if (status === "again") throw cause;
    }
  }

  async inbox(): Promise<void> {
    const xMinutes = Number(this.context.bot.config.xMinutes ?? 60);
    const every = this.account.platform === "x" ? xMinutes * minute : inboxEveryMs[this.account.platform];
    if (!this.adapter.inbox || !every || Date.now() < this.notes.inboxAt + every) return;
    const known = this.socials.messages.filter((m) => m.accountId === this.account.id).map((m) => m.remoteId);
    const seen = new Set(known);
    const oldest = Date.now() - inboxFromMs;
    const changes = new Changes();
    for (const m of await this.adapter.inbox(await this.open(), this.account, newest(known))) {
      if (seen.has(m.remoteId) || !(Date.parse(m.at) > oldest)) continue;
      seen.add(m.remoteId);
      changes.insert(tables.messages, {
        channel_id: this.channelId, account_id: this.account.id, remote_id: m.remoteId, kind: m.kind, from_name: encodeEmoji(m.fromName.slice(0, 200)), from_handle: m.fromHandle.slice(0, 200),
        text: encodeEmoji(m.text.slice(0, maxMessage)), url: m.url, at: m.at, context: JSON.stringify(m.context), done: false, assignee_id: null,
      });
    }
    await changes.send(this.table);
    this.remember({ inboxAt: Date.now() });
  }

  async measure(): Promise<void> {
    // A post sent in this pass isn't among the rows read before it, and would look like one made elsewhere.
    if (this.posted || Date.now() < this.notes.measuredAt + (this.account.platform === "x" ? measureXEveryMs : measureEveryMs)) return;
    const api = await this.open();
    const at = new Date().toISOString();
    const profile = await this.adapter.profile(api);
    const mine = this.socials.posts.flatMap((p) => p.targets).filter((t) => t.accountId === this.account.id && t.status === "sent");
    const recent = mine.filter((t) => (t.remoteId || t.url) && Date.parse(t.sentAt) > Date.now() - measuredForMs).sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt)).slice(0, mostMeasured);
    const refOf = (t: Target) => t.remoteId || t.url;
    const found = this.adapter.measure && (recent.length || this.account.platform !== "x") ? await this.adapter.measure(api, this.account, recent.map((t) => ({ remoteId: refOf(t), url: t.url }))) : [];
    const byRef = new Map(found.map((m) => [m.remoteId, m]));

    const changes = new Changes();
    const { handle, name, url, maxText, privacy, videos } = profile;
    changes.update(tables.accounts, {
      handle, name: encodeEmoji(name), url: url || this.account.url, followers: profile.followers, checked_at: at, error: "",
      config: JSON.stringify({ ...this.account.config, ...(maxText && { maxText }), ...(privacy && { privacy }), ...(videos && { videos }) }),
    }, { id: this.account.id });
    // Posts made elsewhere, matched by id or link.
    const known = new Set(mine.flatMap((t) => [t.remoteId, linkKey(t.url)]).filter(Boolean));
    const isMine = (p: { remoteId: string; url: string }) => known.has(p.remoteId) || (p.url !== "" && known.has(linkKey(p.url)));
    const seen = this.socials.seen.filter((s) => s.accountId === this.account.id);
    const others = seen.filter((s) => !isMine(s)).map((s) => ({ ...s }));
    // Someone gave the link of a post by hand after it was found here.
    for (const s of seen) if (isMine(s)) changes.delete(tables.seen, { id: s.id });
    for (const m of found) {
      if (isMine(m) || !m.at) continue;
      const kept = others.find((s) => s.remoteId === m.remoteId);
      // What the analytics add to a post stays.
      const own = { likes: m.likes, replies: m.replies, shares: m.shares ?? kept?.shares ?? null, views: m.views ?? kept?.views ?? null };
      const numbers = { ...kept?.numbers, ...m.numbers };
      if (!kept) {
        others.push({ id: 0, accountId: this.account.id, remoteId: m.remoteId, url: m.url, text: "", at: m.at, numbers, ...own });
        changes.insert(tables.seen, {
          channel_id: this.channelId, account_id: this.account.id, remote_id: m.remoteId, url: m.url, text: encodeEmoji((m.text ?? "").slice(0, maxSeenText)), at: m.at, ...own, numbers: JSON.stringify(numbers),
        });
      } else if (counted.some((key) => own[key] !== kept[key]) || !sameNumbers(numbers, kept.numbers)) {
        Object.assign(kept, own);
        changes.update(tables.seen, { ...own, numbers: JSON.stringify(numbers) }, { id: kept.id });
      }
    }
    const totals = { likes: 0, replies: 0, shares: 0, views: 0 };
    for (const target of mine) {
      const m = byRef.get(refOf(target));
      const now = m ?? target;
      for (const key of counted) totals[key] += now[key] ?? target[key] ?? 0;
      if (m && (counted.some((key) => m[key] !== null && m[key] !== target[key]) || !sameNumbers({ ...target.numbers, ...m.numbers }, target.numbers)))
        changes.update(tables.targets, {
          likes: m.likes, replies: m.replies, shares: m.shares ?? target.shares, views: m.views ?? target.views, numbers: JSON.stringify({ ...target.numbers, ...m.numbers }), measured_at: at, ...(m.url && { url: m.url }) }, { id: target.id });
    }
    for (const s of others) for (const key of counted) totals[key] += s[key] ?? 0;
    const today = at.slice(0, 10);
    const kept = this.socials.days.find((d) => d.accountId === this.account.id && d.day === today);
    const values = { followers: profile.followers, ...totals };
    if (kept) changes.update(tables.days, values, { id: kept.id });
    else changes.insert(tables.days, { channel_id: this.channelId, account_id: this.account.id, day: today, ...values });
    await changes.send(this.table);
    this.measured = true;
    this.remember({ measuredAt: Date.now() });
  }

  // What the platform's own analytics tell its owner. Without them the account still works.
  async insights(): Promise<void> {
    const { adapter, account } = this;
    if (!adapter.insights || this.measured || Date.now() < (this.notes.insightsAt ?? 0) + insightsEveryMs) return;
    let analytics = "";
    const changes = new Changes();
    try {
      const mine = this.socials.days.filter((d) => d.accountId === account.id);
      const found = await adapter.insights(await this.open(), account, !mine.some((d) => Object.keys(d.numbers).length));
      for (const d of found.days) {
        const kept = mine.find((k) => k.day === d.day);
        // A day's own likes and views go with the numbers: the columns hold how many there were in all.
        const numbers = { ...cleanNumbers(d.numbers), ...Object.fromEntries(counted.flatMap((key) => (d.counts?.[key] === undefined ? [] : [[`new_${key}`, d.counts[key]!]]))) };
        if (!kept) changes.insert(tables.days, { channel_id: this.channelId, account_id: account.id, day: d.day, followers: null, likes: null, replies: null, shares: null, views: null, numbers: JSON.stringify(numbers) });
        else if (!sameNumbers(numbers, kept.numbers)) changes.update(tables.days, { numbers: JSON.stringify(numbers) }, { id: kept.id });
      }
      for (const { kind, parts } of found.audience) {
        const kept = this.socials.audience.find((a) => a.accountId === account.id && a.kind === kind);
        const values = { parts: JSON.stringify(parts), at: new Date().toISOString() };
        if (!Object.keys(parts).length) continue;
        if (!kept) changes.insert(tables.audience, { channel_id: this.channelId, account_id: account.id, kind, ...values });
        else if (JSON.stringify(kept.parts) !== values.parts) changes.update(tables.audience, values, { id: kept.id });
      }
      const mineOf = (ref: { remoteId: string; url: string }) => <T extends { accountId: number; remoteId: string; url: string }>(t: T) =>
        t.accountId === account.id && ((t.remoteId !== "" && t.remoteId === ref.remoteId) || (ref.url !== "" && linkKey(t.url) === linkKey(ref.url)));
      for (const p of found.posts) {
        const target = this.socials.posts.flatMap((post) => post.targets).find(mineOf(p));
        const post = target ?? this.socials.seen.find(mineOf(p));
        if (!post) continue;
        const numbers = { ...post.numbers, ...cleanNumbers(p.numbers) };
        const own = { views: p.counts?.views ?? post.views, shares: p.counts?.shares ?? post.shares };
        if (sameNumbers(numbers, post.numbers) && own.views === post.views && own.shares === post.shares) continue;
        changes.update(target ? tables.targets : tables.seen, { ...own, numbers: JSON.stringify(numbers) }, { id: post.id });
      }
    } catch (e) {
      // A refusal is lasting (a right or an API that is off); anything else is tried again soon.
      if (!(e instanceof ServiceError) || !e.definite || e.status === 401 || e.status === 429) throw e;
      analytics = words(e);
    }
    if (analytics !== (account.config.analytics ?? "")) changes.update(tables.accounts, { config: JSON.stringify({ ...account.config, analytics }) }, { id: account.id });
    await changes.send(this.table);
    this.remember({ insightsAt: Date.now() });
  }

  setError(error: string) {
    return error === this.account.error ? Promise.resolve() : this.table.update(tables.accounts, { error }, { id: this.account.id });
  }
}

// Tells in the chosen chat channel what needs a person: each thing once, and nothing that was there before.
async function tell(context: BotContext, channelId: number): Promise<void> {
  const socials = await loadSocials((table, where) => context.read("socials", table, where) as Promise<Record<string, ApiValue>[]>, channelId,
    (credentialId, userId) => !context.member(userId).bot && context.services.mayUse(credentialId, userId));
  const { alerts } = socials;
  if (alerts?.botId !== context.bot.id) return;
  const { notes } = context.services;
  const key = `alerts:${channelId}:${alerts.chatId}`;
  const all = alertsOf(socials, Date.now());
  const kept = notes.get(key);
  const told = new Set(JSON.parse(kept ?? "[]") as string[]);
  const fresh = all.filter((a) => !told.has(a.key));
  if (kept !== null && !fresh.length) return;
  // Kept first: one that fails isn't tried over and over.
  notes.set(key, JSON.stringify([...told, ...fresh.map((a) => a.key)].slice(-mostTold)));
  const wanted = fresh.filter((a) => alerts.kinds.includes(a.kind));
  if (kept === null || !wanted.length) return;
  const chat = await context.channel(alerts.chatId);
  if (chat) await context.post(chat.id, wordsFor(wanted, alerts.mention, context.workspaceId, channelId));
}

function start(context: BotContext): (() => void) | undefined {
  if (!context.services.available()) {
    void context.log("Socials accounts need the desktop app.");
    return undefined;
  }
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Accounts being worked on, and when those that failed are tried again.
  const busy = new Set<number>();
  const waitUntil = new Map<number, number>();

  const workOn = async (channelId: number, accountId: number) => {
    busy.add(accountId);
    let work: AccountWork | undefined;
    try {
      // Read now: what was sent a moment ago is marked by now.
      const socials = await loadSocials((table, where) => context.read("socials", table, where) as Promise<Record<string, ApiValue>[]>, channelId,
        (credentialId, userId) => !context.member(userId).bot && context.services.mayUse(credentialId, userId));
      const account = socials.accounts.find((a) => a.id === accountId);
      if (!account) return;
      work = new AccountWork(context, channelId, account, socials);
      for (const step of ["posts", "replies", "inbox", "measure", "insights"] as const) if (!stopped) await work[step]();
      if (account.error && !stopped) await work.setError("");
    } catch (e) {
      if (stopped) return;
      waitUntil.set(accountId, Date.now() + (e instanceof ServiceError && e.status === 429 ? waitAfterLimitMs : waitAfterErrorMs));
      await work?.setError(words(e)).catch(() => {});
    } finally {
      busy.delete(accountId);
    }
  };
  const pass = async () => {
    clearTimeout(timer);
    try {
      const mine = (await context.read("socials", tables.accounts)).filter((a) => Number(a.bot_id) === context.bot.id && a.credential_id !== null && platformOf(String(a.platform))?.connects);
      for (const a of mine) if (!stopped && !busy.has(Number(a.id)) && !(Number(waitUntil.get(Number(a.id))) > Date.now())) void workOn(Number(a.channel_id), Number(a.id));
      for (const channelId of new Set((await context.read("socials", tables.alerts)).filter((a) => Number(a.bot_id) === context.bot.id).map((a) => Number(a.channel_id)))) if (!stopped) await tell(context, channelId);
    } catch (e) {
      await context.log(`Socials stopped for a moment: ${words(e)}`);
    } finally {
      schedule(passEveryMs);
    }
  };
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void pass(), ms);
  };
  // Only what a member adds needs an answer at once; the bot's own changes come here too.
  const stop = context.onEvent("socials", (event) => {
    if (event.table === tables.approvals || event.table === tables.replies || event.table === tables.accounts) {
      if (event.table === tables.accounts && event.change === "update") return;
      schedule(settleMs);
    }
  });
  schedule(settleMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
    stop();
  };
}

export const socialsBot: BotType = {
  label: "Socials-bot",
  description: "Sends a socials channel's approved posts and replies, and brings in its messages and numbers. Needs the desktop app.",
  permissions: ["read:socials", "write:socials", "services"],
  settings: {
    xMinutes: { label: "Look for replies on X every (minutes, 0: never; X charges for each one read)", type: "number", default: 60, min: 0, decimals: 0 },
  },
  start,
};
