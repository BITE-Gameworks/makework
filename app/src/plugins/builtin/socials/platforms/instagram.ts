// Instagram API with Instagram Login, for professional accounts. It takes files only from public web addresses, so posts
// are made by hand; comments and numbers come by themselves. Posts are matched by their link.
import { access, bearer, check, expiry, jsonInit, query, ServiceError, type Adapter, type Api, type Json, type Tokens } from "./api";

const root = "https://graph.instagram.com/v27.0/";
const postsRead = 25;
// Comments are asked for post by post.
const postsWithComments = 10;

const token = (api: Api) => access(api, async (t): Promise<Tokens> => {
  const reply = await api.request(`https://graph.instagram.com/refresh_access_token?${query({ grant_type: "ig_refresh_token", access_token: t.access })}`);
  // A token made less than a day ago can't be refreshed yet, but works.
  if (reply.status === 400 && t.made && Date.now() - Number(t.made) < 25 * 3600_000) return { expires: expiry(3600) };
  const fresh = check(reply);
  // Long before it runs out after 60 days, in case this computer is off for a while.
  return { access: fresh.access_token, expires: expiry(Math.min(Number(fresh.expires_in) || 0, 7 * 86400)) };
});
const get = async (api: Api, path: string, params: Record<string, string | number>) => check(await api.request(`${root}${path}?${query(params)}`, { headers: bearer(await token(api)) }));
const mediaOf = async (api: Api, id: string): Promise<Json[]> =>
  (await get(api, `${id}/media`, { fields: "id,caption,media_product_type,permalink,timestamp,like_count,comments_count", limit: postsRead })).data ?? [];

const numbersOf = (reply: Json): Record<string, number> => Object.fromEntries((reply.data ?? []).flatMap((m: Json) => {
  const value = m.total_value?.value ?? m.values?.[0]?.value;
  return typeof value === "number" ? [[m.name, value]] : [];
}));
// Instagram leaves out what it has too little of (under 100 followers, a story hardly seen) with an error.
const maybe = <T>(asked: Promise<T>) => asked.catch((e: unknown) => {
  if (e instanceof ServiceError && e.status === 400) return null;
  throw e;
});
const accountMetrics = "reach,views,profile_views,accounts_engaged,total_interactions,likes,comments,shares,saves,website_clicks";
const daySeconds = 86400;

const pathOf = (url: string) => /\/(?:p|reel|reels|tv)\/([\w-]+)/.exec(url)?.[1] ?? url;

export const instagram: Adapter = {
  async profile(api) {
    const me = await get(api, "me", { fields: "user_id,username,name,followers_count" });
    return { remoteId: String(me.user_id), handle: me.username, name: me.name || me.username, url: `https://www.instagram.com/${me.username}/`, followers: me.followers_count ?? null };
  },
  async inbox(api, self) {
    const found = [];
    for (const media of (await mediaOf(api, self.remoteId)).filter((m) => m.comments_count).slice(0, postsWithComments)) {
      const { data } = await get(api, `${media.id}/comments`, { fields: "id,text,timestamp,username", limit: 50 });
      for (const c of data ?? []) {
        if (c.username === self.handle) continue;
        found.push({
          remoteId: String(c.id), kind: "comment" as const, fromName: c.username ?? "Someone", fromHandle: c.username ?? "", text: c.text ?? "", url: media.permalink ?? "",
          at: new Date(c.timestamp).toISOString(), context: {},
        });
      }
    }
    return found.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  },
  async reply(api, message, text) {
    await token(api);
    await api.posting();
    const { id } = check(await api.request(`${root}${encodeURIComponent(message.remoteId)}/replies`, jsonInit("POST", bearer(await token(api)), { message: text })));
    return { remoteId: String(id), url: "" };
  },
  async measure(api, self, posts) {
    const wanted = new Map(posts.map((p) => [pathOf(p.url), p]));
    return (await mediaOf(api, self.remoteId)).flatMap((m) => {
      const post = wanted.get(pathOf(m.permalink ?? ""));
      return [{
        remoteId: post?.remoteId ?? String(m.id), url: post?.url ?? m.permalink ?? "", text: m.caption ?? "", at: m.timestamp ? new Date(m.timestamp).toISOString() : "",
        likes: m.like_count ?? null, replies: m.comments_count ?? null, shares: null, views: null,
      }];
    });
  },
  async insights(api, self, first) {
    const days = [];
    const midnight = Math.floor(Date.now() / 1000 / daySeconds) * daySeconds;
    // It can change a day's numbers for two days more.
    for (let ago = first ? 28 : 3; ago >= 1; ago--) {
      const since = midnight - ago * daySeconds;
      const n = numbersOf(await get(api, `${self.remoteId}/insights`, { metric: accountMetrics, period: "day", metric_type: "total_value", since, until: since + daySeconds }));
      if (Object.keys(n).length) days.push({
        day: new Date(since * 1000).toISOString().slice(0, 10), counts: { views: n.views, likes: n.likes, replies: n.comments, shares: n.shares },
        numbers: { reach: n.reach, visits: n.profile_views, engaged: n.accounts_engaged, interactions: n.total_interactions, saves: n.saves, clicks: n.website_clicks },
      });
    }
    const audience = [];
    for (const kind of ["country", "city", "age", "gender"]) {
      const reply = await maybe(get(api, `${self.remoteId}/insights`, { metric: "follower_demographics", period: "lifetime", metric_type: "total_value", timeframe: "this_month", breakdown: kind }));
      const results: Json[] = reply?.data?.[0]?.total_value?.breakdowns?.[0]?.results ?? [];
      if (results.length) audience.push({ kind, parts: Object.fromEntries(results.slice(0, 45).map((r) => [String(r.dimension_values?.[0]), Number(r.value)])) });
    }
    const posts = [];
    for (const m of await mediaOf(api, self.remoteId)) {
      const reel = m.media_product_type === "REELS";
      const reply = await maybe(get(api, `${m.id}/insights`, { metric: `reach,views,saved,shares,total_interactions${reel ? ",ig_reels_avg_watch_time" : ""}` }));
      if (!reply) continue;
      const n = numbersOf(reply);
      posts.push({
        remoteId: String(m.id), url: m.permalink ?? "", counts: { views: n.views, shares: n.shares },
        // Watch time comes in milliseconds.
        numbers: { reach: n.reach, saves: n.saved, interactions: n.total_interactions, ...(n.ig_reels_avg_watch_time !== undefined && { seconds: n.ig_reels_avg_watch_time / 1000 }) },
      });
    }
    return { days, audience, posts };
  },
};
