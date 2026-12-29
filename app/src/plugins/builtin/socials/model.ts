// The rows of a socials channel and what can be told from them alone.
import type { ApiValue } from "../../../api/types";
import type { PluginClient } from "../../../api/client";
import { decodeEmoji } from "../../../markdown/emoji";
import type { MadeFrom } from "../../types";
import { cleanNumbers, type Numbers } from "./numbers";
import { byHand, platformOf, type PlatformId } from "./platforms/list";

const t = (name: string) => `makework_socials_${name}`;
export const tables = {
  accounts: t("accounts"), posts: t("posts"), media: t("media"), targets: t("targets"), approvals: t("approvals"),
  messages: t("messages"), replies: t("replies"), answers: t("answers"), days: t("days"),
  seen: t("seen"), snippets: t("snippets"), alerts: t("alerts"), audience: t("audience"),
};

type Row = Record<string, ApiValue>;
export type Read = (table: string, where: Record<string, ApiValue>) => Promise<Row[]>;
export const readWith = (api: PluginClient): Read => (table, where) => api.read(table, where);

export interface Account {
  id: number;
  platform: PlatformId;
  handle: string;
  name: string;
  url: string;
  remoteId: string;
  // What the platform said when it was connected: limits, a server's address.
  config: AccountConfig;
  // Null: posted to by hand.
  credentialId: number | null;
  botId: number | null;
  followers: number | null;
  checkedAt: string;
  error: string;
}
// `analytics`: why the platform's own analytics couldn't be read.
export interface AccountConfig { server?: string; maxText?: number; privacy?: string[]; videos?: boolean; analytics?: string }

export interface Media { id: number; postId: number; url: string; name: string; mime: string; size: number; thumb: string; width: number; height: number; alt: string; seconds: number; source: MadeFrom | null }
export interface Counts { likes: number | null; replies: number | null; shares: number | null; views: number | null }

// "draft": not asked for yet. "waiting": sent once it is approved and due. "unsure": the app stopped while sending, so it may be out already.
export type TargetStatus = "draft" | "waiting" | "sending" | "sent" | "failed" | "unsure";
export interface TargetOptions { privacy?: string }
export interface Target extends Counts {
  id: number;
  postId: number;
  accountId: number;
  // Null: the post's own text.
  text: string | null;
  options: TargetOptions;
  status: TargetStatus;
  error: string;
  remoteId: string;
  url: string;
  sentAt: string;
  measuredAt: string;
  numbers: Numbers;
  // The newest approval that covers it as it is now, by someone who may use the account. Null while it waits for one.
  approval: Approval | null;
}
export interface Approval { id: number; targetId: number; userId: number; digest: string; at: string }
export interface Post {
  id: number;
  authorId: number;
  text: string;
  // For platforms whose posts have one.
  title: string;
  // What it belongs to ("Trailer launch"), to compare how those do. Empty: nothing.
  campaign: string;
  // Empty: at once.
  scheduledAt: string;
  createdAt: string;
  media: Media[];
  targets: Target[];
}
export type MessageKind = "mention" | "comment";
export interface Message {
  id: number;
  accountId: number;
  remoteId: string;
  kind: MessageKind;
  fromName: string;
  fromHandle: string;
  text: string;
  url: string;
  at: string;
  // What the platform needs to answer it.
  context: Record<string, unknown>;
  done: boolean;
  assigneeId: number | null;
  replies: Reply[];
}
export interface Reply { id: number; messageId: number; userId: number; text: string; at: string; status: "waiting" | "sending" | "sent" | "failed" | "unsure"; error: string; url: string }
export interface Day extends Counts { id: number; accountId: number; day: string; followers: number | null; numbers: Numbers }
// A post of the account that wasn't made here.
export interface Seen extends Counts { id: number; accountId: number; remoteId: string; url: string; text: string; at: string; numbers: Numbers }
// Who watches, by one trait (audienceKinds), over the last weeks.
export interface Audience { id: number; accountId: number; kind: string; parts: Record<string, number>; at: string }

export interface Snippet { id: number; text: string }
export type AlertKind = "hand" | "problem" | "approval" | "message";
// Where the channel's bot tells what needs a person, and whom it mentions there.
export interface Alerts { id: number; botId: number; chatId: number; kinds: AlertKind[]; mention: number[] }
export const alertKinds: Record<AlertKind, string> = { hand: "A post by hand is due", problem: "A post or an account has a problem", approval: "A post needs approval", message: "New messages in the inbox" };

export interface Socials { snippets: Snippet[]; alerts: Alerts | null; accounts: Account[]; posts: Post[]; approvals: Approval[]; messages: Message[]; days: Day[]; seen: Seen[]; audience: Audience[] }
export const emptySocials = (): Socials => ({ snippets: [], alerts: null, accounts: [], posts: [], approvals: [], messages: [], days: [], seen: [], audience: [] });

const text = (value: ApiValue | undefined) => decodeEmoji(String(value ?? ""));
const plain = (value: ApiValue | undefined) => String(value ?? "");
const count = (value: ApiValue | undefined) => (value === null || value === undefined ? null : Number(value));
function json<T extends object>(value: ApiValue | undefined): T {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "{}"));
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as T;
  } catch {
    return {} as T;
  }
}
const counts = (r: Row): Counts => ({ likes: count(r.likes), replies: count(r.replies), shares: count(r.shares), views: count(r.views) });

function grouped<T>(items: T[], key: (item: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

const statuses = new Set(["draft", "waiting", "sending", "sent", "failed", "unsure"]);
const statusOf = <T extends string>(value: ApiValue | undefined) => (statuses.has(String(value)) ? String(value) : "waiting") as T;

// `mayUse`: whether a member may post on the account behind a credential.
export async function loadSocials(read: Read, channelId: number, mayUse: (credentialId: number, userId: number) => boolean): Promise<Socials> {
  const all = (table: string) => read(table, { channel_id: channelId });
  const [accounts, posts, media, targets, approvals, messages, replies, answers, days, seen, audience, snippets, alerts] = await Promise.all([
    all(tables.accounts), all(tables.posts), all(tables.media), all(tables.targets), all(tables.approvals), all(tables.messages),
    all(tables.replies), all(tables.answers), all(tables.days), all(tables.seen), all(tables.audience), all(tables.snippets), all(tables.alerts),
  ]);
  const mediaOf = grouped(media.toSorted((a, b) => Number(a.z) - Number(b.z)).map((m): Media => ({
    id: Number(m.id), postId: Number(m.post_id), url: plain(m.url), name: plain(m.name), mime: plain(m.mime), size: Number(m.size), thumb: plain(m.thumb),
    width: Number(m.width), height: Number(m.height), seconds: Number(m.seconds) || 0, source: sourceOf(json(m.source)), alt: text(m.alt),
  })), (m) => m.postId);
  const targetsOf = grouped(targets.map((r): Target => ({
    id: Number(r.id), postId: Number(r.post_id), accountId: Number(r.account_id), text: r.text === null ? null : text(r.text), options: json(r.options),
    status: statusOf(r.status), error: plain(r.error), remoteId: plain(r.remote_id), url: webLink(r.url), sentAt: plain(r.sent_at), measuredAt: plain(r.measured_at), numbers: cleanNumbers(json(r.numbers)), ...counts(r), approval: null,
  })), (target) => target.postId);
  const answerOf = new Map(answers.map((a) => [Number(a.reply_id), a]));
  const repliesOf = grouped(replies.map((r): Reply => {
    const answer = answerOf.get(Number(r.id));
    return {
      id: Number(r.id), messageId: Number(r.message_id), userId: Number(r.user_id), text: text(r.text), at: plain(r.at),
      status: statusOf(answer?.status), error: plain(answer?.error), url: webLink(answer?.url),
    };
  }), (r) => r.messageId);
  const alert = alerts.toSorted((a, b) => Number(a.id) - Number(b.id))[0];
  const chosen = json<{ kinds?: unknown; mention?: unknown }>(alert?.config);
  const socials: Socials = {
    snippets: snippets.toSorted((a, b) => Number(a.z) - Number(b.z)).map((r) => ({ id: Number(r.id), text: text(r.text) })),
    alerts: alert ? {
      id: Number(alert.id), botId: Number(alert.bot_id), chatId: Number(alert.chat_id), kinds: (Object.keys(alertKinds) as AlertKind[]).filter((k) => Array.isArray(chosen.kinds) && chosen.kinds.includes(k)),
      mention: Array.isArray(chosen.mention) ? chosen.mention.filter((id): id is number => Number.isInteger(id)) : [],
    } : null,
    accounts: accounts.toSorted((a, b) => Number(a.z) - Number(b.z)).flatMap((r) => {
      const platform = platformOf(plain(r.platform));
      return platform ? [{
        id: Number(r.id), platform: platform.id, handle: plain(r.handle), name: text(r.name), url: webLink(r.url), remoteId: plain(r.remote_id), config: json<AccountConfig>(r.config),
        credentialId: count(r.credential_id), botId: count(r.bot_id), followers: count(r.followers), checkedAt: plain(r.checked_at), error: plain(r.error),
      }] : [];
    }),
    posts: posts.map((r): Post => ({
      id: Number(r.id), authorId: Number(r.author_id), text: text(r.text), title: text(r.title), campaign: text(r.campaign), scheduledAt: plain(r.scheduled_at), createdAt: plain(r.created_at),
      media: mediaOf.get(Number(r.id)) ?? [], targets: targetsOf.get(Number(r.id)) ?? [],
    })).toSorted((a, b) => timeOf(b) - timeOf(a)),
    approvals: approvals.map((r) => ({ id: Number(r.id), targetId: Number(r.target_id), userId: Number(r.user_id), digest: plain(r.digest), at: plain(r.at) })),
    messages: messages.map((r): Message => ({
      id: Number(r.id), accountId: Number(r.account_id), remoteId: plain(r.remote_id), kind: r.kind === "comment" ? "comment" : "mention", fromName: text(r.from_name),
      fromHandle: plain(r.from_handle), text: text(r.text), url: webLink(r.url), at: plain(r.at), context: json(r.context), done: r.done === true, assigneeId: count(r.assignee_id),
      replies: (repliesOf.get(Number(r.id)) ?? []).toSorted((a, b) => a.id - b.id),
    })).toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    days: days.map((r) => ({ id: Number(r.id), accountId: Number(r.account_id), day: plain(r.day), followers: count(r.followers), numbers: cleanNumbers(json(r.numbers)), ...counts(r) })),
    seen: seen.map((r) => ({
      id: Number(r.id), accountId: Number(r.account_id), remoteId: plain(r.remote_id), url: webLink(r.url), text: text(r.text), at: plain(r.at), numbers: cleanNumbers(json(r.numbers)), ...counts(r),
    })),
    audience: audience.map((r) => ({ id: Number(r.id), accountId: Number(r.account_id), kind: plain(r.kind), parts: json(r.parts), at: plain(r.at) })),
  };
  const accountOf = new Map(socials.accounts.map((a) => [a.id, a]));
  const approvalsOf = grouped(socials.approvals.toSorted((a, b) => b.id - a.id), (a) => a.targetId);
  await Promise.all(socials.posts.flatMap((post) => post.targets.map(async (target) => {
    const account = accountOf.get(target.accountId);
    if (target.status !== "waiting" || !account || account.credentialId === null || !approvalsOf.has(target.id)) return;
    const digest = await digestOf(post, target, account);
    target.approval = approvalsOf.get(target.id)!.find((a) => a.digest === digest && mayUse(account.credentialId!, a.userId)) ?? null;
  })));
  return socials;
}

// Links come from members and platforms: only web addresses are ever opened.
export function webLink(value: ApiValue | undefined): string {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

export const timeOf = (post: Pick<Post, "scheduledAt" | "createdAt">) => Date.parse(post.scheduledAt || post.createdAt) || 0;
export const isDue = (post: Pick<Post, "scheduledAt">, now: number) => !post.scheduledAt || Date.parse(post.scheduledAt) <= now;
export const textFor = (post: Post, target: Pick<Target, "text">) => target.text ?? post.text;

// What an approval covers: whatever would go out. Anything changed afterwards needs a new one.
export async function digestOf(post: Post, target: Target, account: Account): Promise<string> {
  const what = JSON.stringify([account.id, account.platform, account.remoteId, account.credentialId, textFor(post, target), post.title, post.scheduledAt,
    target.options.privacy ?? "", post.media.map((m) => [m.url, m.alt])]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(what));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isEditable = (post: Post) => post.targets.every((target) => ["draft", "waiting", "failed"].includes(target.status));

// A line of only dashes starts the next post of a thread. Platforms without threads get one text without those lines.
const threadLine = /^[ \t]*-{3,}[ \t]*$/m;
export function outgoingTexts(platform: PlatformId, value: string): string[] {
  const parts = value.split(new RegExp(threadLine, "m")).map((part) => part.trim());
  if (parts.length === 1) return [value];
  const filled = parts.filter((part, i) => part || i === 0);
  return platformOf(platform)?.threads ? filled : [filled.join("\n\n").trim()];
}
// The longest of the posts it makes.
export const longestOf = (platform: PlatformId, value: string) => Math.max(...outgoingTexts(platform, value).map((part) => lengthFor(platform, part)));

const segmenter = new Intl.Segmenter();
// X counts any link as this many characters.
const xLink = 23;
const links = /https?:\/\/[^\s]+/g;

export function lengthFor(platform: PlatformId, value: string): number {
  if (platform === "bluesky") return [...segmenter.segment(value)].length;
  if (platform === "mastodon") return [...value.replace(links, "x".repeat(xLink))].length;
  // Beyond Latin and common punctuation, X counts a character twice.
  if (platform === "x") return [...segmenter.segment(value.replace(links, "x".repeat(xLink)))].reduce((sum, { segment }) =>
    sum + (/^[\u0000-\u10FF\u2000-\u200D\u2010-\u201F\u2032-\u2037]$/.test(segment) ? 1 : 2), 0);
  return value.length;
}
export const maxTextOf = (account: Account) => account.config.maxText ?? platformOf(account.platform)!.maxText;

const megabyte = 1024 * 1024;
const sourceOf = (value: Partial<MadeFrom>): MadeFrom | null =>
  (Number(value.channelId) && Number(value.itemId) ? { channelId: Number(value.channelId), itemId: Number(value.itemId), how: String(value.how ?? "") } : null);
type MediaFacts = Pick<Media, "mime"> & Partial<Pick<Media, "seconds" | "size" | "width" | "height">>;

// What may go differently than hoped with a post's video. It can still be sent: limits differ by account.
export function adviceFor(media: MediaFacts[], account: Account): string[] {
  const video = media.find((m) => m.mime.startsWith("video/"));
  const spec = platformOf(account.platform)?.video;
  if (!video || !spec) return [];
  const { seconds = 0, width = 0, height = 0 } = video;
  const advice: string[] = [];
  if (spec.longest && seconds > spec.longest) advice.push(spec.longer!);
  if (spec.tall && width > height) advice.push(spec.tall);
  return advice;
}

// Why a post can't go to an account as it is; empty when it can.
export function problemsFor(post: Pick<Post, "text" | "title"> & { media: MediaFacts[] }, target: Pick<Target, "text" | "options">, account: Account): string[] {
  const platform = platformOf(account.platform)!;
  const value = target.text ?? post.text;
  const problems: string[] = [];
  const over = longestOf(platform.id, value) - maxTextOf(account);
  if (over > 0) problems.push(`${over} ${over === 1 ? "character" : "characters"} too long.`);
  const videos = post.media.filter((m) => m.mime.startsWith("video/")).length;
  const images = post.media.filter((m) => m.mime.startsWith("image/")).length;
  if (!value.trim() && !post.media.length) problems.push("Write something or add a file.");
  if (platform.needs === "video" && videos !== 1) problems.push("Needs one video.");
  if (platform.needs === "media" && !post.media.length) problems.push("Needs a picture or a video.");
  if (platform.needs === "video" && images) problems.push("Takes a video only.");
  if (images > platform.maxImages && platform.needs !== "video") problems.push(`Takes at most ${platform.maxImages} pictures.`);
  if (videos > 1 && platform.needs !== "video") problems.push("Takes one video.");
  if (videos && images && platform.needs !== "video") problems.push("Takes pictures or a video, not both.");
  if (platform.title && (account.credentialId !== null || platform.needsTitle)) {
    if (!post.title.trim()) problems.push("Needs a title.");
    else if (post.title.length > platform.title) problems.push(`Titles have at most ${platform.title} characters.`);
    if (platform.id === "youtube" && /[<>]/.test(post.title + value)) problems.push("Can't have < or >.");
  }
  const [video] = post.media;
  if (platform.id === "instagram" && !byHand(account, post.media)) {
    if (!/mp4|quicktime/.test(video.mime)) problems.push("Instagram takes MP4 or MOV videos.");
    if ((video.size ?? 0) > 300 * megabyte) problems.push("Instagram takes at most 300 MB.");
    if (video.seconds && (video.seconds < 3 || video.seconds > 900)) problems.push("Instagram takes videos of 3 seconds to 15 minutes.");
  }
  if (platform.id === "tiktok" && account.credentialId !== null && !target.options.privacy) problems.push("Choose who can see it.");
  return problems;
}

export type PostState = "draft" | "approval" | "scheduled" | "hand" | "sending" | "posted" | "problem";
// Where a post stands: whatever needs a person first.
export function stateOf(post: Post, accounts: Account[], now: number): PostState {
  const states = post.targets.map((target): PostState => {
    if (target.status === "failed" || target.status === "unsure") return "problem";
    if (target.status === "sending") return "sending";
    if (target.status === "sent") return "posted";
    if (target.status === "draft") return "draft";
    const account = accounts.find((a) => a.id === target.accountId);
    if (account && byHand(account, post.media)) return isDue(post, now) ? "hand" : "scheduled";
    if (!target.approval) return "approval";
    return isDue(post, now) ? "sending" : "scheduled";
  });
  return (["problem", "hand", "approval", "sending", "scheduled", "draft"] as const).find((s) => states.includes(s)) ?? (states.length ? "posted" : "draft");
}
