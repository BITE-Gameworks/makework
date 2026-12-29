// What members do in a socials channel. Posts and replies are rows the channel's bot works through (bot.ts): nothing here
// talks to a platform.
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { encodeEmoji } from "../../../markdown/emoji";
import { Changes } from "../../batch";
import { createLive } from "../../live";
import type { StoredFile } from "../../types";
import {
  digestOf, emptySocials, isEditable, loadSocials, readWith, tables, webLink, type Account, type AccountConfig, type Alerts, type Media, type Message, type Post,
  type Socials, type Target, type TargetOptions, type TargetStatus,
} from "./model";
import { byHand, type PlatformId } from "./platforms/list";

const maxText = 100_000;
// An image's preview (core/files.ts makes them about 240 px).
const maxThumb = 60_000;
const now = () => new Date().toISOString();

export type MayUse = (credentialId: number, userId: number) => boolean;
export const createSocials = (api: PluginClient, channelId: number, mayUse: MayUse) =>
  createLive<Socials>(api, emptySocials(), () => channelId, () => loadSocials(readWith(api), channelId, mayUse));

export type DraftMedia = Pick<Media, "url" | "name" | "mime" | "size" | "thumb" | "width" | "height" | "seconds" | "source" | "alt">;
export interface DraftTarget { accountId: number; text: string | null; options: TargetOptions }
export interface Draft { id: number | null; text: string; title: string; campaign?: string; scheduledAt: string; media: DraftMedia[]; targets: DraftTarget[] }
export const emptyDraft = (targets: DraftTarget[] = []): Draft => ({ id: null, text: "", title: "", scheduledAt: "", media: [], targets });

export const draftOf = (post: Post, copy = false): Draft => ({
  id: copy ? null : post.id, text: post.text, title: post.title, campaign: post.campaign, scheduledAt: copy ? "" : post.scheduledAt,
  media: post.media.map(({ url, name, mime, size, thumb, width, height, seconds, source, alt }) => ({ url, name, mime, size, thumb, width, height, seconds, source, alt })),
  targets: post.targets.map((t) => ({ accountId: t.accountId, text: t.text, options: { ...t.options } })),
});
export const mediaOf = (file: StoredFile): DraftMedia => ({
  url: file.url, name: file.name, mime: file.mime, size: file.size, thumb: (file.thumb ?? "").slice(0, maxThumb), width: file.width ?? 0, height: file.height ?? 0, seconds: 0, source: null, alt: "",
});

const sameMedia = (a: DraftMedia[], b: DraftMedia[]) => JSON.stringify(a.map((m) => [m.url, m.alt])) === JSON.stringify(b.map((m) => [m.url, m.alt]));

// Saves the whole post as one change. `before` is the post as it is now, when it isn't new.
export async function savePost(api: PluginClient, channelId: number, me: number, draft: Draft, before?: Post): Promise<number> {
  if (draft.text.length > maxText) throw new ShownError("That text is too long.");
  if (before && !isEditable(before)) throw new ShownError("Part of this post is out already. Duplicate it to change it.");
  const changes = new Changes();
  const values = { text: encodeEmoji(draft.text), title: encodeEmoji(draft.title.trim()), campaign: encodeEmoji((draft.campaign ?? "").trim().slice(0, 100)), scheduled_at: draft.scheduledAt };
  let post: number | { $id: number };
  if (before) {
    post = before.id;
    changes.update(tables.posts, values, { id: before.id });
  } else post = changes.insert(tables.posts, { channel_id: channelId, author_id: me, created_at: now(), ...values });

  if (!before || !sameMedia(before.media, draft.media)) {
    if (before?.media.length) changes.delete(tables.media, { post_id: before.id });
    draft.media.forEach((m, z) => changes.insert(tables.media, {
      channel_id: channelId, post_id: post, url: m.url, name: m.name, mime: m.mime, size: m.size, thumb: m.thumb, width: m.width, height: m.height, seconds: m.seconds, source: JSON.stringify(m.source ?? {}), alt: encodeEmoji(m.alt), z,
    }));
  }
  for (const target of before?.targets ?? [])
    if (!draft.targets.some((t) => t.accountId === target.accountId)) changes.delete(tables.targets, { id: target.id });
  for (const t of draft.targets) {
    const own: Record<string, ApiValue> = { text: t.text === null ? null : encodeEmoji(t.text), options: JSON.stringify(t.options), status: "draft", error: "" };
    const kept = before?.targets.find((target) => target.accountId === t.accountId);
    if (kept) changes.update(tables.targets, own, { id: kept.id });
    else changes.insert(tables.targets, { channel_id: channelId, post_id: post, account_id: t.accountId, ...own });
  }
  const ids = await changes.send(api);
  return before?.id ?? ids[0]!;
}

// Lets the post go out as it is now. Accounts the member may not use wait for someone who may.
export async function requestPost(api: PluginClient, channelId: number, me: number, post: Post, targets: Target[], accounts: Account[], mayUse: MayUse): Promise<void> {
  const changes = new Changes();
  for (const target of targets) {
    const account = accounts.find((a) => a.id === target.accountId);
    if (!account) continue;
    changes.update(tables.targets, { status: "waiting", error: "" }, { id: target.id });
    if (account.credentialId !== null && !byHand(account, post.media) && mayUse(account.credentialId, me))
      changes.insert(tables.approvals, { channel_id: channelId, target_id: target.id, user_id: me, digest: await digestOf(post, target, account), at: now() });
  }
  await changes.send(api);
}

// Takes a post that isn't out yet back to a draft.
export async function stopPost(api: PluginClient, me: number, post: Post, socials: Socials): Promise<void> {
  const changes = new Changes();
  for (const target of post.targets.filter((t) => t.status === "waiting")) {
    changes.update(tables.targets, { status: "draft" }, { id: target.id });
    for (const approval of socials.approvals.filter((a) => a.targetId === target.id && a.userId === me)) changes.delete(tables.approvals, { id: approval.id });
  }
  await changes.send(api);
}

export async function markPosted(api: PluginClient, target: Pick<Target, "id">, link: string): Promise<void> {
  const url = webLink(link.trim());
  if (link.trim() && !url) throw new ShownError("That isn't a web address.");
  await api.update(tables.targets, { status: "sent", error: "", url, sent_at: now() }, { id: target.id });
}

export async function deletePost(api: PluginClient, post: Post): Promise<void> {
  const changes = new Changes();
  changes.delete(tables.media, { post_id: post.id });
  changes.delete(tables.targets, { post_id: post.id });
  changes.delete(tables.posts, { id: post.id });
  await changes.send(api);
}

export interface NewAccount {
  platform: PlatformId; handle: string; name: string; url: string; remoteId: string; config: AccountConfig; credentialId: number | null; botId: number | null; followers: number | null;
}
const accountRow = (a: NewAccount): Record<string, ApiValue> => ({
  platform: a.platform, handle: a.handle.slice(0, 200), name: encodeEmoji(a.name.slice(0, 200)), url: webLink(a.url), remote_id: a.remoteId, config: JSON.stringify(a.config),
  credential_id: a.credentialId, bot_id: a.botId, followers: a.followers, checked_at: now(), error: "",
});

// Connecting an account that is there already connects it anew.
export async function addAccount(api: PluginClient, channelId: number, account: NewAccount): Promise<number> {
  const rows = await api.read(tables.accounts, { channel_id: channelId });
  const same = rows.find((r) => r.platform === account.platform
    && ((account.remoteId && r.remote_id === account.remoteId) || String(r.handle).toLowerCase() === account.handle.toLowerCase()));
  if (same) {
    if (account.credentialId === null) throw new ShownError("That account is here already.");
    await api.update(tables.accounts, accountRow(account), { id: Number(same.id) });
    return Number(same.id);
  }
  return api.insert(tables.accounts, { channel_id: channelId, ...accountRow(account), z: Math.max(0, ...rows.map((r) => Number(r.z) || 0)) + 1 });
}

export async function removeAccount(api: PluginClient, id: number): Promise<void> {
  const changes = new Changes();
  for (const table of [tables.messages, tables.days, tables.targets, tables.seen, tables.audience]) changes.delete(table, { account_id: id });
  changes.delete(tables.accounts, { id });
  await changes.send(api);
}

export async function sendReply(api: PluginClient, channelId: number, me: number, message: Pick<Message, "id">, text: string): Promise<void> {
  if (!text.trim()) throw new ShownError("Write a reply first.");
  const changes = new Changes();
  changes.insert(tables.replies, { channel_id: channelId, message_id: message.id, user_id: me, text: encodeEmoji(text.trim()), at: now() });
  changes.update(tables.messages, { done: true }, { id: message.id });
  await changes.send(api);
}
export const addSnippet = (api: PluginClient, channelId: number, text: string) => api.insert(tables.snippets, { channel_id: channelId, text: encodeEmoji(text.trim()), z: Date.now() });
export const removeSnippet = (api: PluginClient, id: number) => api.delete(tables.snippets, { id });

export async function setAlerts(api: PluginClient, channelId: number, alerts: Omit<Alerts, "id"> | null): Promise<void> {
  const changes = new Changes();
  const [kept] = await api.read(tables.alerts, { channel_id: channelId });
  if (!alerts) changes.delete(tables.alerts, { channel_id: channelId });
  else {
    const values = { bot_id: alerts.botId, chat_id: alerts.chatId, config: JSON.stringify({ kinds: alerts.kinds, mention: alerts.mention }) };
    if (kept) changes.update(tables.alerts, values, { id: Number(kept.id) });
    else changes.insert(tables.alerts, { channel_id: channelId, ...values });
  }
  await changes.send(api);
}
export const setMessage = (api: PluginClient, id: number, values: { done?: boolean; assignee_id?: number | null }) => api.update(tables.messages, values, { id });

export const setStatus = (api: PluginClient, id: number, status: TargetStatus) => api.update(tables.targets, { status, error: "" }, { id });
