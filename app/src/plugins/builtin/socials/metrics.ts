import { numberKeys, type NumberKey, type Numbers } from "./numbers";
import type { Account, Counts, Day, Socials } from "./model";

const dayMs = 86_400_000;
const counted = ["likes", "replies", "shares", "views"] as const;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// A post that is out, made here or not.
export interface OutPost extends Counts { key: string; postId: number | null; account: Account; campaign: string; text: string; url: string; at: string; numbers: Numbers }
export const reactions = (t: Counts) => (t.likes ?? 0) + (t.replies ?? 0) + (t.shares ?? 0);
// Reactions for each hundred who saw it.
export function rateOf(post: Counts & { numbers: Numbers }): number | null {
  const base = post.numbers.reach || post.views;
  return base ? Math.round((reactions(post) / base) * 10_000) / 100 : null;
}

export function outPosts(socials: Socials, accounts: Account[]): OutPost[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const made = socials.posts.flatMap((post) => post.targets.flatMap((t): OutPost[] => {
    const account = byId.get(t.accountId);
    if (!account || t.status !== "sent") return [];
    const { likes, replies, shares, views, numbers } = t;
    return [{ key: `t${t.id}`, postId: post.id, account, campaign: post.campaign, text: post.title || (t.text ?? post.text), url: t.url, at: t.sentAt, likes, replies, shares, views, numbers }];
  }));
  const seen = socials.seen.flatMap((s): OutPost[] => {
    const account = byId.get(s.accountId);
    const { text, url, at, likes, replies, shares, views, numbers } = s;
    return account ? [{ key: `s${s.id}`, postId: null, account, campaign: "", text, url, at, likes, replies, shares, views, numbers }] : [];
  });
  return [...made, ...seen].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
export const postsIn = (posts: OutPost[], days: number, now: number) => posts.filter((p) => Date.parse(p.at) >= now - days * dayMs)
  .sort((a, b) => reactions(b) - reactions(a) || Date.parse(b.at) - Date.parse(a.at));

export interface DayStats { account: Account; day: string; followers: number | null; numbers: Numbers }
// Each day with what it added. A platform's analytics say so themselves; for the others it is what changed since the day before.
export function dayStats(socials: Socials, accounts: Account[]): DayStats[] {
  return accounts.flatMap((account) => {
    const days = socials.days.filter((d) => d.accountId === account.id).sort((a, b) => (a.day < b.day ? -1 : 1));
    let before: Day | undefined;
    return days.map((d) => {
      const numbers: Numbers = { ...d.numbers };
      const last = before;
      if (last) for (const key of counted) {
        const name: NumberKey = `new_${key}`;
        if (numbers[name] === undefined && d[key] !== null && last[key] !== null) numbers[name] = Math.max(0, d[key] - last[key]);
      }
      if (numbers.gained === undefined && d.followers !== null && last?.followers != null) {
        numbers.gained = Math.max(0, d.followers - last.followers);
        numbers.lost = Math.max(0, last.followers - d.followers);
      }
      if (d.followers !== null) before = d;
      return { account, day: d.day, followers: d.followers, numbers };
    });
  }).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

// Null counts are ones no platform told us; they don't show as 0.
export function summaryOf(socials: Socials, account: Account, days: number, now: number): Counts & { posts: number; followers: number | null; change: number | null; numbers: Numbers } {
  const out = postsIn(outPosts(socials, [account]), days, now);
  const total = (key: (typeof counted)[number]) => out.reduce<number | null>((sum, t) => (t[key] === null ? sum : (sum ?? 0) + t[key]), null);
  const from = dayOf(now - days * dayMs);
  const recent = dayStats(socials, [account]).filter((d) => d.day >= from);
  const first = recent.find((d) => d.followers !== null);
  const numbers: Numbers = {};
  for (const key of numberKeys) {
    const values = recent.flatMap((d) => d.numbers[key] ?? []);
    if (!values.length) continue;
    const sum = values.reduce((a, b) => a + b, 0);
    // People reached on two days can be the same ones, and averages don't add up: both are shown per day.
    numbers[key] = perDay.has(key) ? Math.round((sum / values.length) * 10) / 10 : sum;
  }
  return {
    posts: out.length, followers: account.followers, change: first && account.followers !== null ? account.followers - first.followers! : null,
    likes: total("likes"), replies: total("replies"), shares: total("shares"), views: total("views"), numbers,
  };
}
export const perDay: ReadonlySet<NumberKey> = new Set<NumberKey>(["reach", "engaged", "seconds", "percent"]);

export interface CampaignStats extends Counts { name: string; posts: number; average: number }
export function campaignsOf(posts: OutPost[]): CampaignStats[] {
  const groups = new Map<string, OutPost[]>();
  for (const p of posts) if (p.campaign) groups.set(p.campaign, [...(groups.get(p.campaign) ?? []), p]);
  return [...groups].map(([name, list]) => {
    const total = (key: (typeof counted)[number]) => list.reduce<number | null>((sum, p) => (p[key] === null ? sum : (sum ?? 0) + p[key]), null);
    return { name, posts: list.length, likes: total("likes"), replies: total("replies"), shares: total("shares"), views: total("views"), average: list.reduce((sum, p) => sum + reactions(p), 0) / list.length };
  }).sort((a, b) => b.average - a.average);
}

export const slotHours = 3;
export interface TimeSlot { weekday: number; hour: number; posts: number; times: number }
const leastPosts = 12;
const leastInSlot = 3;
// When posts did best: how often the usual reactions of their own account they got, by weekday (0 is Sunday) and part of
// the day here. Empty until there is enough to go by. Posts of the last two days still collect reactions.
export function bestTimes(posts: OutPost[], now: number): TimeSlot[] {
  const settled = posts.filter((p) => Date.parse(p.at) < now - 2 * dayMs);
  const usual = new Map<number, { sum: number; count: number }>();
  for (const p of settled) {
    const u = usual.get(p.account.id) ?? { sum: 0, count: 0 };
    usual.set(p.account.id, { sum: u.sum + reactions(p), count: u.count + 1 });
  }
  const slots = new Map<string, TimeSlot & { sum: number }>();
  let used = 0;
  for (const p of settled) {
    const { sum, count } = usual.get(p.account.id)!;
    if (!sum) continue;
    used++;
    const at = new Date(p.at);
    const hour = Math.floor(at.getHours() / slotHours) * slotHours;
    const key = `${at.getDay()}:${hour}`;
    const slot = slots.get(key) ?? { weekday: at.getDay(), hour, posts: 0, times: 0, sum: 0 };
    slots.set(key, { ...slot, posts: slot.posts + 1, sum: slot.sum + reactions(p) / (sum / count) });
  }
  if (used < leastPosts) return [];
  return [...slots.values()].filter((s) => s.posts >= leastInSlot).map(({ sum, ...s }) => ({ ...s, times: sum / s.posts })).filter((s) => s.times > 1).sort((a, b) => b.times - a.times).slice(0, 3);
}
// The next time a slot comes round, in the middle of it.
export function nextIn(slot: TimeSlot, now: number): Date {
  const at = new Date(now);
  at.setHours(slot.hour + 1, 0, 0, 0);
  at.setDate(at.getDate() + ((slot.weekday - at.getDay() + 7) % 7));
  if (at.getTime() <= now) at.setDate(at.getDate() + 7);
  return at;
}
export const slotName = (slot: TimeSlot) => {
  const at = new Date(2023, 0, 1 + slot.weekday, slot.hour);
  const hour = (h: number) => new Date(2023, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${at.toLocaleDateString(undefined, { weekday: "long" })}, ${hour(slot.hour)} to ${hour(slot.hour + slotHours)}`;
};
