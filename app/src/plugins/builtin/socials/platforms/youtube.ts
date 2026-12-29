// YouTube Data API v3.
import { access, bearer, bytesOf, check, dayAgo, expiry, formInit, jsonInit, query, ServiceError, type Adapter, type Api, type Json } from "./api";

export const youtubeScopes = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly";
const root = "https://www.googleapis.com/youtube/v3/";
// A multiple of 256 KB, as the upload wants.
const chunkBytes = 8 * 1024 * 1024;

const token = (api: Api) => access(api, async (t) => {
  const fresh = check(await api.request("https://oauth2.googleapis.com/token",
    formInit({ grant_type: "refresh_token", refresh_token: t.refresh, client_id: t.clientId, client_secret: t.clientSecret })));
  return { access: fresh.access_token, expires: expiry(fresh.expires_in) };
});
const get = async (api: Api, path: string, params: Record<string, string | number>) =>
  check(await api.request(`${root}${path}?${query(params)}`, { headers: bearer(await token(api)) }));
const number = (value: unknown) => (value === undefined ? null : Number(value));

// The YouTube Analytics API: rows of the columns asked for.
async function report(api: Api, params: Record<string, string | number>): Promise<Record<string, Json>[]> {
  const reply = check(await api.request(`https://youtubeanalytics.googleapis.com/v2/reports?${query({ ids: "channel==MINE", endDate: dayAgo(0), ...params })}`, { headers: bearer(await token(api)) }));
  const names: string[] = (reply.columnHeaders ?? []).map((c: Json) => c.name);
  return (reply.rows ?? []).map((row: Json[]) => Object.fromEntries(names.map((name, i) => [name, row[i]])));
}
const partsOf = (rows: Record<string, Json>[], name: string, value: string) => Object.fromEntries(rows.map((r) => [String(r[name]), Number(r[value])]));
const spoken = (code: string) => (/^[A-Z]{2}$/.test(code) ? code : code.replace(/^(YT|EXT)_/, "").replaceAll("_", " ").toLowerCase());
const audienceDays = 28;

export const youtube: Adapter = {
  async profile(api) {
    const channel = (await get(api, "channels", { part: "snippet,statistics", mine: "true" })).items?.[0];
    if (!channel) throw new ServiceError("This Google account has no YouTube channel.", 0, true);
    return {
      remoteId: channel.id, handle: channel.snippet.customUrl || channel.snippet.title, name: channel.snippet.title, url: `https://www.youtube.com/channel/${channel.id}`,
      followers: channel.statistics.hiddenSubscriberCount ? null : number(channel.statistics.subscriberCount),
    };
  },
  async publish(api, post) {
    const { blob, mime } = post.media[0];
    const start = await api.request("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", jsonInit("POST",
      { ...bearer(await token(api)), "X-Upload-Content-Length": String(blob.size), "X-Upload-Content-Type": mime },
      { snippet: { title: post.title, description: post.text }, status: { privacyStatus: post.privacy ?? "public", selfDeclaredMadeForKids: false } }));
    check(start);
    const to = start.headers.location;
    if (!to) throw new ServiceError("YouTube didn't take the upload.", 0, true);
    await api.posting();
    for (let from = 0; from < blob.size;) {
      const end = Math.min(blob.size, from + chunkBytes);
      const reply = await api.request(to, {
        method: "PUT", headers: { ...bearer(await token(api)), "Content-Type": mime, "Content-Range": `bytes ${from}-${end - 1}/${blob.size}` }, body: await bytesOf(blob.slice(from, end)),
      });
      if (reply.status !== 308) {
        const { id } = check(reply);
        return { remoteId: id, url: `https://www.youtube.com/watch?v=${id}` };
      }
      const kept = /-(\d+)$/.exec(reply.headers.range ?? "");
      const next = kept ? Number(kept[1]) + 1 : 0;
      if (next <= from) throw new ServiceError("The upload to YouTube stopped.", 0, true);
      from = next;
    }
    throw new ServiceError("YouTube didn't confirm the upload.", 0, false);
  },
  async inbox(api, self) {
    const { items } = await get(api, "commentThreads", { part: "snippet", allThreadsRelatedToChannelId: self.remoteId, maxResults: 50, order: "time", textFormat: "plainText" });
    return (items ?? []).flatMap((thread: Json) => {
      const top = thread.snippet.topLevelComment.snippet;
      if (top.authorChannelId?.value === self.remoteId) return [];
      return [{
        remoteId: thread.id, kind: "comment", fromName: top.authorDisplayName, fromHandle: top.authorDisplayName, text: top.textDisplay ?? "",
        url: `https://www.youtube.com/watch?v=${thread.snippet.videoId}&lc=${thread.id}`, at: top.publishedAt, context: { video: thread.snippet.videoId },
      }];
    });
  },
  async reply(api, message, text) {
    await token(api);
    await api.posting();
    const { id } = check(await api.request(`${root}comments?part=snippet`, jsonInit("POST", bearer(await token(api)), { snippet: { parentId: message.remoteId, textOriginal: text } })));
    return { remoteId: id, url: `https://www.youtube.com/watch?v=${String(message.context.video)}&lc=${id}` };
  },
  async measure(api, self, posts) {
    // The list of a channel's uploads has the channel's id with another start.
    const recent = await get(api, "playlistItems", { part: "contentDetails", playlistId: self.remoteId.replace(/^UC/, "UU"), maxResults: 50 }).catch((e: unknown) => {
      if (e instanceof ServiceError && e.status === 404) return {};
      throw e;
    });
    const ids = [...new Set([...posts.map((p) => p.remoteId), ...(recent.items ?? []).map((i: Json) => String(i.contentDetails.videoId))])];
    const found = [];
    for (let i = 0; i < ids.length; i += 50)
      found.push(...(await get(api, "videos", { part: "snippet,statistics", id: ids.slice(i, i + 50).join(",") })).items ?? []);
    return found.map((v: Json) => ({ remoteId: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, text: v.snippet?.title ?? "", at: v.snippet?.publishedAt ?? "", likes: number(v.statistics.likeCount), replies: number(v.statistics.commentCount), shares: null, views: number(v.statistics.viewCount) }));
  },
  async insights(api, _self, first) {
    const watched = "views,estimatedMinutesWatched,averageViewDuration";
    const days = await report(api, { dimensions: "day", metrics: `${watched},subscribersGained,subscribersLost,likes,comments,shares`, startDate: dayAgo(first ? 365 : 14), sort: "day" });
    const videos = await report(api, { dimensions: "video", metrics: `${watched},averageViewPercentage,subscribersGained`, startDate: "2006-01-01", sort: "-views", maxResults: 200 });
    const from = { startDate: dayAgo(audienceDays) };
    const [country, source, device, age, gender] = [
      await report(api, { ...from, dimensions: "country", metrics: "views", sort: "-views", maxResults: 25 }),
      await report(api, { ...from, dimensions: "insightTrafficSourceType", metrics: "views", sort: "-views" }),
      await report(api, { ...from, dimensions: "deviceType", metrics: "views", sort: "-views" }),
      await report(api, { ...from, dimensions: "ageGroup", metrics: "viewerPercentage" }),
      await report(api, { ...from, dimensions: "gender", metrics: "viewerPercentage" }),
    ];
    const named = (parts: Record<string, number>) => Object.fromEntries(Object.entries(parts).map(([name, value]) => [spoken(name), value]));
    return {
      days: days.map((d) => ({
        day: d.day, counts: { views: d.views, likes: d.likes, replies: d.comments, shares: d.shares },
        numbers: { minutes: d.estimatedMinutesWatched, seconds: d.averageViewDuration, gained: d.subscribersGained, lost: d.subscribersLost },
      })),
      audience: [
        { kind: "country", parts: partsOf(country, "country", "views") },
        { kind: "source", parts: named(partsOf(source, "insightTrafficSourceType", "views")) },
        { kind: "device", parts: named(partsOf(device, "deviceType", "views")) },
        { kind: "age", parts: Object.fromEntries(Object.entries(partsOf(age, "ageGroup", "viewerPercentage")).map(([k, v]) => [k.replace(/^age/, "").replace(/-$/, "+"), v])) },
        { kind: "gender", parts: named(partsOf(gender, "gender", "viewerPercentage")) },
      ],
      posts: videos.map((v) => ({
        remoteId: String(v.video), url: "", numbers: { minutes: v.estimatedMinutesWatched, seconds: v.averageViewDuration, percent: v.averageViewPercentage, gained: v.subscribersGained },
      })),
    };
  },
};
