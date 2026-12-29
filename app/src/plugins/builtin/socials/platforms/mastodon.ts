// Mastodon and servers that speak its API.
import { cleanNumbers } from "../numbers";
import { bearer, chain, check, formInit, multipart, query, ServiceError, type Adapter, type Api, type Json, type Upload } from "./api";

export const mastodonScopes = "read:accounts read:notifications read:statuses write:statuses write:media";
const mediaPollMs = 2000;
const mediaPolls = 150;

const at = (api: Api, path: string) => `${api.tokens.server}/api/${path}`;
const get = async (api: Api, path: string) => check(await api.request(at(api, path), { headers: bearer(api.tokens.access) }));

async function upload(api: Api, media: Upload): Promise<string> {
  const reply = await api.request(at(api, "v2/media"), await multipart(
    { file: { blob: media.blob, name: media.name }, ...(media.alt && { description: media.alt }) }, bearer(api.tokens.access)));
  const { id } = check(reply);
  // 202 and 206: still being processed.
  for (let i = 0, status = reply.status; status !== 200; i++) {
    if (i >= mediaPolls) throw new ServiceError("The server took too long to process a file.", 0, true);
    await api.sleep(mediaPollMs);
    const next = await api.request(at(api, `v1/media/${id}`), { headers: bearer(api.tokens.access) });
    check(next);
    status = next.status;
  }
  return id;
}

const post = async (api: Api, key: string, fields: [string, string][]) => {
  await api.posting();
  const s = check(await api.request(at(api, "v1/statuses"), {
    ...formInit({}, { ...bearer(api.tokens.access), "Idempotency-Key": key }), body: new URLSearchParams(fields).toString(),
  }));
  return { remoteId: String(s.id), url: s.url ?? "" };
};

// Statuses come as HTML.
export function plainText(html: string): string {
  const spaced = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>\s*<p>/gi, "\n\n");
  return new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "";
}

export const mastodon: Adapter = {
  async profile(api) {
    const me = await get(api, "v1/accounts/verify_credentials");
    const server = await get(api, "v2/instance").catch(() => null);
    return {
      remoteId: String(me.id), handle: `${me.username}@${new URL(api.tokens.server).host}`, name: me.display_name || me.username, url: me.url,
      followers: me.followers_count ?? null, maxText: server?.configuration?.statuses?.max_characters ?? 500,
    };
  },
  async publish(api, p) {
    const ids = [];
    for (const media of p.media) ids.push(await upload(api, media));
    const first = await post(api, p.key, [["status", p.text], ...ids.map((id): [string, string] => ["media_ids[]", id])]);
    return chain(first, p.more, (before, text, i) => post(api, `${p.key}-${i}`, [["status", text], ["in_reply_to_id", before.remoteId]]));
  },
  async inbox(api, _self, since) {
    const list = await get(api, `v1/notifications?${query({ "types[]": "mention", limit: 40, ...(since && { since_id: since }) })}`);
    return list.filter((n: Json) => n.type === "mention" && n.status).map((n: Json) => ({
      remoteId: String(n.id), kind: n.status.in_reply_to_id ? "comment" : "mention", fromName: n.account.display_name || n.account.username, fromHandle: n.account.acct,
      text: plainText(n.status.content), url: n.status.url ?? "", at: n.created_at,
      context: { status: String(n.status.id), visibility: n.status.visibility, acct: n.account.acct },
    // Private mentions stay out: everyone who sees the channel would read them.
    })).filter((m: Json) => m.context.visibility !== "direct" && m.context.visibility !== "private");
  },
  reply: (api, message, text, key) => {
    const mention = `@${String(message.context.acct)}`;
    return post(api, key, [["status", text.includes(mention) ? text : `${mention} ${text}`], ["in_reply_to_id", String(message.context.status)],
      ["visibility", message.context.visibility === "unlisted" ? "unlisted" : "public"]]);
  },
  async measure(api, self, posts) {
    const recent = new Map<string, Json>((await get(api, `v1/accounts/${encodeURIComponent(self.remoteId)}/statuses?${query({ exclude_replies: "true", exclude_reblogs: "true", limit: 40 })}`))
      .map?.((s: Json) => [String(s.id), s]) ?? []);
    const found = [];
    for (const remoteId of new Set([...posts.map((p) => p.remoteId), ...recent.keys()])) {
      const s = recent.get(remoteId) ?? await get(api, `v1/statuses/${encodeURIComponent(remoteId)}`).catch(() => null);
      if (s) found.push({ remoteId, url: s.url ?? "", text: plainText(s.content ?? ""), at: s.created_at ?? "", numbers: cleanNumbers({ quotes: s.quotes_count }), likes: s.favourites_count ?? null, replies: s.replies_count ?? null, shares: s.reblogs_count ?? null, views: null });
    }
    return found;
  },
};
