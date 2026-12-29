// X API v2, which its owner pays X for per request: asked as rarely as the bot's timing allows.
import { cleanNumbers } from "../numbers";
import { access, bearer, chain, check, expiry, formInit, jsonInit, multipart, query, ServiceError, type Adapter, type Api, type Json, type Upload } from "./api";

export const xScopes = "tweet.read tweet.write users.read media offline.access";
const root = "https://api.x.com/2/";
const chunkBytes = 4 * 1024 * 1024;
const processingPolls = 120;

export const xClient = (t: { clientId: string; clientSecret?: string }): Record<string, string> =>
  t.clientSecret ? { Authorization: `Basic ${btoa(`${t.clientId}:${t.clientSecret}`)}` } : {};

const token = (api: Api) => access(api, async (t) => {
  const fresh = check(await api.request(`${root}oauth2/token`, formInit({ grant_type: "refresh_token", refresh_token: t.refresh, client_id: t.clientId }, xClient(t as never))));
  return { access: fresh.access_token, refresh: fresh.refresh_token ?? t.refresh, expires: expiry(fresh.expires_in) };
});
const get = async (api: Api, path: string, params: Record<string, string | number>) => check(await api.request(`${root}${path}?${query(params)}`, { headers: bearer(await token(api)) }));

async function upload(api: Api, media: Upload): Promise<string> {
  const category = media.mime.startsWith("video/") ? "tweet_video" : media.mime === "image/gif" ? "tweet_gif" : "tweet_image";
  const { data } = check(await api.request(`${root}media/upload/initialize`,
    jsonInit("POST", bearer(await token(api)), { media_type: media.mime, total_bytes: media.blob.size, media_category: category })));
  for (let i = 0; i * chunkBytes < media.blob.size; i++)
    check(await api.request(`${root}media/upload/${data.id}/append`, await multipart(
      { segment_index: String(i), media: { blob: media.blob.slice(i * chunkBytes, (i + 1) * chunkBytes), name: media.name } }, bearer(await token(api)))));
  let state = check(await api.request(`${root}media/upload/${data.id}/finalize`, { method: "POST", headers: bearer(await token(api)) })).data?.processing_info;
  for (let i = 0; state && state.state !== "succeeded"; i++) {
    if (state.state === "failed" || i >= processingPolls) throw new ServiceError(state.error?.message ?? "X couldn't process the file.", 0, true);
    await api.sleep((state.check_after_secs ?? 5) * 1000);
    state = (await get(api, "media/upload", { command: "STATUS", media_id: data.id })).data?.processing_info;
  }
  return data.id;
}

async function create(api: Api, body: Json, key: string) {
  await token(api);
  await api.posting();
  const { data } = check(await api.request(`${root}tweets`, jsonInit("POST", { ...bearer(await token(api)), "Idempotency-Key": key }, body)));
  return { remoteId: String(data.id), url: `https://x.com/i/status/${data.id}` };
}

export const x: Adapter = {
  async profile(api) {
    const { data } = await get(api, "users/me", { "user.fields": "public_metrics" });
    return { remoteId: data.id, handle: data.username, name: data.name, url: `https://x.com/${data.username}`, followers: data.public_metrics?.followers_count ?? null };
  },
  async publish(api, post) {
    const ids = [];
    for (const media of post.media) ids.push(await upload(api, media));
    const first = await create(api, { ...(post.text && { text: post.text }), ...(ids.length && { media: { media_ids: ids } }) }, post.key);
    return chain(first, post.more, (before, text, i) => create(api, { text, reply: { in_reply_to_tweet_id: before.remoteId } }, `${post.key}-${i}`));
  },
  async inbox(api, self, since) {
    const { data, includes } = await get(api, `users/${self.remoteId}/mentions`,
      { max_results: since ? 50 : 10, expansions: "author_id", "post.fields": "created_at,author_id,in_reply_to_user_id", ...(since && { since_id: since }) });
    const people = new Map<string, Json>((includes?.users ?? []).map((u: Json) => [u.id, u]));
    return (data ?? []).filter((m: Json) => m.author_id !== self.remoteId).map((m: Json) => {
      const who = people.get(m.author_id);
      return {
        remoteId: String(m.id), kind: m.in_reply_to_user_id === self.remoteId ? "comment" : "mention", fromName: who?.name ?? "Someone", fromHandle: who?.username ?? "", text: m.text ?? "",
        url: `https://x.com/i/status/${m.id}`, at: m.created_at, context: {},
      };
    });
  },
  reply: (api, message, text, key) => create(api, { text, reply: { in_reply_to_tweet_id: message.remoteId } }, key),
  // Reading the account's own list costs a fifth of asking for posts by id.
  async measure(api, self, posts) {
    const { data } = await get(api, `users/${self.remoteId}/tweets`, { max_results: Math.min(100, Math.max(5, posts.length * 2)), "post.fields": "public_metrics,non_public_metrics,created_at", exclude: "retweets,replies",
      // Private numbers are only given for posts of the last 30 days, and asking for older ones fails.
      start_time: new Date(Date.now() - 29 * 86_400_000).toISOString().replace(/\.\d+/, "") });
    return (data ?? []).map((p: Json) => {
      const m = p.public_metrics ?? {};
      const own = p.non_public_metrics ?? {};
      return { remoteId: String(p.id), url: `https://x.com/i/status/${p.id}`, text: p.text ?? "", at: p.created_at ?? "", likes: m.like_count ?? null, replies: m.reply_count ?? null, shares: (m.repost_count ?? m.retweet_count ?? 0) + (m.quote_count ?? 0), views: m.impression_count ?? null,
        numbers: cleanNumbers({ saves: m.bookmark_count, quotes: m.quote_count, clicks: own.url_link_clicks, visits: own.user_profile_clicks, interactions: own.engagements }) };
    });
  },
};
