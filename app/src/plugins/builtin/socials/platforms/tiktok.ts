// TikTok: posts videos and reads their numbers. It offers ordinary apps no way to read comments.
import { access, bearer, bytesOf, check, expiry, formInit, jsonInit, ServiceError, type Adapter, type Api, type Json } from "./api";

export const tiktokScopes = "user.info.basic,user.info.stats,video.publish,video.list";
const root = "https://open.tiktokapis.com/v2/";
const chunkBytes = 10_000_000;
const pollMs = 5000;
const polls = 120;

// Errors can come with a status of 200 and a code.
function data(reply: Parameters<typeof check>[0]): Json {
  const body = check(reply);
  if (body.error?.code && body.error.code !== "ok") throw new ServiceError(body.error.message || body.error.code, reply.status, true);
  return body.data ?? body;
}
const token = (api: Api) => access(api, async (t) => {
  const fresh = check(await api.request(`${root}oauth/token/`, formInit({ grant_type: "refresh_token", refresh_token: t.refresh, client_key: t.clientId, client_secret: t.clientSecret })));
  if (!fresh.access_token) throw new ServiceError("The sign-in ran out. Connect the account again.", 401, true);
  return { access: fresh.access_token, refresh: fresh.refresh_token ?? t.refresh, expires: expiry(fresh.expires_in) };
});
const post = async (api: Api, path: string, body: unknown) => data(await api.request(`${root}${path}`, jsonInit("POST", bearer(await token(api)), body)));

const refusals: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts: "TikTok lets an app it hasn't audited post only while the account is private.",
};

export const tiktok: Adapter = {
  async profile(api) {
    const { user } = data(await api.request(`${root}user/info/?fields=open_id,display_name,follower_count`, { headers: bearer(await token(api)) }));
    const creator = await post(api, "post/publish/creator_info/query/", {});
    return {
      remoteId: user.open_id, handle: creator.creator_username ?? user.display_name, name: user.display_name, url: creator.creator_username ? `https://www.tiktok.com/@${creator.creator_username}` : "",
      followers: user.follower_count ?? null, privacy: creator.privacy_level_options ?? [],
    };
  },
  async publish(api, p) {
    const { blob, mime } = p.media[0];
    // What is left over goes with the last chunk.
    const chunks = Math.max(1, Math.floor(blob.size / chunkBytes));
    const size = chunks === 1 ? blob.size : chunkBytes;
    let start: Json;
    try {
      start = await post(api, "post/publish/video/init/", {
        post_info: { title: p.text, privacy_level: p.privacy, disable_duet: false, disable_stitch: false, disable_comment: false, brand_content_toggle: false, brand_organic_toggle: false },
        source_info: { source: "FILE_UPLOAD", video_size: blob.size, chunk_size: size, total_chunk_count: chunks },
      });
    } catch (e) {
      const known = e instanceof ServiceError && Object.entries(refusals).find(([code]) => e.message.includes(code) || /unaudited/i.test(e.message));
      throw known ? new ServiceError(known[1], 403, true) : e;
    }
    await api.posting();
    for (let i = 0; i < chunks; i++) {
      const from = i * size;
      const end = i === chunks - 1 ? blob.size : from + size;
      check(await api.request(start.upload_url, { method: "PUT", headers: { "Content-Type": mime, "Content-Range": `bytes ${from}-${end - 1}/${blob.size}` }, body: await bytesOf(blob.slice(from, end)) }));
    }
    for (let i = 0; i < polls; i++) {
      await api.sleep(pollMs);
      const state = await post(api, "post/publish/status/fetch/", { publish_id: start.publish_id });
      if (state.status === "FAILED") throw new ServiceError(`TikTok refused the video: ${String(state.fail_reason).replaceAll("_", " ")}.`, 0, true);
      if (state.status !== "PUBLISH_COMPLETE") continue;
      // Only public videos get an id here.
      return { remoteId: String(state.publicaly_available_post_id?.[0] ?? ""), url: "" };
    }
    throw new ServiceError("TikTok is still working on the video. Look there before sending it again.", 0, false);
  },
  async measure(api) {
    const { videos } = data(await api.request(`${root}video/list/?fields=id,share_url,title,video_description,create_time,like_count,comment_count,share_count,view_count`, jsonInit("POST", bearer(await token(api)), { max_count: 20 })));
    return (videos ?? []).map((v: Json) => ({
      remoteId: String(v.id), url: v.share_url ?? "", text: v.title || v.video_description || "", at: v.create_time ? new Date(v.create_time * 1000).toISOString() : "", likes: v.like_count ?? null, replies: v.comment_count ?? null, shares: v.share_count ?? null, views: v.view_count ?? null,
    }));
  },
};
