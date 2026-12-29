import { describe, expect, it } from "vitest";
import type { ServiceInit, ServiceReply } from "../../../../src/plugins/types";
import { challengeOf, serverOf } from "../../../../src/plugins/builtin/socials/connect";
import { adviceFor, lengthFor, outgoingTexts, problemsFor, type Account } from "../../../../src/plugins/builtin/socials/model";
import { adapters } from "../../../../src/plugins/builtin/socials/platforms";
import type { Api, Outgoing } from "../../../../src/plugins/builtin/socials/platforms/api";
import { facetsOf } from "../../../../src/plugins/builtin/socials/platforms/bluesky";
import { hookOf } from "../../../../src/plugins/builtin/socials/platforms/discord";
import { byHand, type PlatformId } from "../../../../src/plugins/builtin/socials/platforms/list";

const json = (body: unknown, status = 200, headers = {}): ServiceReply => ({ status, headers, body: JSON.stringify(body) });
const later = String(Date.now() + 3600_000);

// Answers by the start of "METHOD url", in the order given; the calls are kept.
function fake(answers: [string, ServiceReply | ServiceReply[]][], tokens: Record<string, string> = { access: "t", expires: later }) {
  const calls: { url: string; init: ServiceInit }[] = [];
  const saved: Record<string, string>[] = [];
  const api: Api = {
    tokens, sleep: async () => {}, posting: async () => {}, save: async (t) => { saved.push(t); },
    request: async (url, init = {}) => {
      calls.push({ url, init });
      const found = answers.find(([start]) => `${init.method ?? "GET"} ${url}`.startsWith(start));
      if (!found) throw new Error(`Nothing answers ${init.method ?? "GET"} ${url}`);
      return Array.isArray(found[1]) ? found[1].shift()! : found[1];
    },
  };
  const bodyOf = (part: string) => JSON.parse(String(calls.find((c) => c.url.includes(part))!.init.body));
  return { api, calls, saved, bodyOf };
}
const upload = (size: number, mime: string) => ({ blob: new Blob([new Uint8Array(size)], { type: mime }), name: "file", mime, alt: "A hill", width: 20, height: 10 });
const post = (over: Partial<Outgoing> = {}): Outgoing => ({ text: "Hello", title: "Title", media: [], key: "k", ...over });
const account = (platform: PlatformId, over: Partial<Account> = {}): Account =>
  ({ id: 1, platform, handle: "a", name: "a", url: "", remoteId: "", config: {}, credentialId: 1, botId: 1, followers: null, checkedAt: "", error: "", ...over });

describe("Bluesky", () => {
  it("marks links, tags and mentions by their bytes", async () => {
    const text = "Žluť 🎉 https://a.test/x. #game @ann.test";
    const facets = await facetsOf(text, async () => "did:plc:ann");
    const bytes = new TextEncoder().encode(text);
    expect(facets.map((f) => new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd)))).toEqual(["https://a.test/x", "#game", "@ann.test"]);
  });
  it("posts pictures through the account's own server", async () => {
    const { api, bodyOf } = fake([
      ["POST https://bsky.social/xrpc/com.atproto.server.createSession", json({ did: "did:plc:me", handle: "me.test", accessJwt: "j", didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.test" }] } })],
      ["POST https://pds.test/xrpc/com.atproto.repo.uploadBlob", json({ blob: { ref: "b" } })],
      ["POST https://pds.test/xrpc/com.atproto.repo.createRecord", json({ uri: "at://did:plc:me/app.bsky.feed.post/3k" })],
    ], { identifier: "me.test", password: "p" });
    expect(await adapters.bluesky!.publish!(api, post({ media: [upload(10, "image/png")] }))).toEqual({ remoteId: "at://did:plc:me/app.bsky.feed.post/3k", url: "https://bsky.app/profile/me.test/post/3k" });
    expect(bodyOf("createRecord").record.embed.images[0]).toMatchObject({ alt: "A hill", aspectRatio: { width: 20, height: 10 } });
  });
});

describe("X", () => {
  it("refreshes its sign-in and keeps the new tokens", async () => {
    const { api, saved, bodyOf } = fake([
      ["POST https://api.x.com/2/oauth2/token", json({ access_token: "new", refresh_token: "r2", expires_in: 7200 })],
      ["POST https://api.x.com/2/tweets", json({ data: { id: "5" } }, 201)],
    ], { clientId: "c", access: "old", refresh: "r1", expires: "0" });
    expect((await adapters.x!.reply!(api, { remoteId: "3", context: {} }, "Thanks", "k")).remoteId).toBe("5");
    expect(saved.at(-1)).toMatchObject({ access: "new", refresh: "r2" });
    expect(bodyOf("/tweets")).toEqual({ text: "Thanks", reply: { in_reply_to_tweet_id: "3" } });
  });
  it("counts links as 23 and wide characters as two", () => {
    expect(lengthFor("x", `Look ${"https://example.com/".padEnd(80, "x")}`)).toBe(28);
    expect(lengthFor("x", "日本 🎉")).toBe(7);
  });
});

describe("YouTube", () => {
  it("uploads in parts from where the server is", async () => {
    const size = 8 * 1024 * 1024 + 5;
    const { api, calls } = fake([
      ["POST https://www.googleapis.com/upload", json({}, 200, { location: "https://up.test/1" })],
      ["PUT https://up.test/1", [json({}, 308, { range: `bytes=0-${size - 6}` }), json({ id: "vid" }, 201)]],
    ]);
    expect(await adapters.youtube!.publish!(api, post({ media: [upload(size, "video/mp4")] }))).toEqual({ remoteId: "vid", url: "https://www.youtube.com/watch?v=vid" });
    expect(calls.slice(1).map((c) => c.init.headers!["Content-Range"])).toEqual([`bytes 0-${size - 6}/${size}`, `bytes ${size - 5}-${size - 1}/${size}`]);
  });
});

describe("TikTok", () => {
  const start = json({ data: { publish_id: "p", upload_url: "https://up.test/v" }, error: { code: "ok" } });
  it("puts what is left over in the last part and waits until it is out", async () => {
    const { api, calls, bodyOf } = fake([
      ["POST https://open.tiktokapis.com/v2/post/publish/video/init/", start], ["PUT https://up.test/v", json({}, 201)],
      ["POST https://open.tiktokapis.com/v2/post/publish/status/fetch/", [json({ data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } }), json({ data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7"] }, error: { code: "ok" } })]],
    ]);
    expect((await adapters.tiktok!.publish!(api, post({ privacy: "SELF_ONLY", media: [upload(25_000_123, "video/mp4")] }))).remoteId).toBe("7");
    expect(bodyOf("/init/").source_info).toEqual({ source: "FILE_UPLOAD", video_size: 25_000_123, chunk_size: 10_000_000, total_chunk_count: 2 });
    expect(calls.filter((c) => c.init.method === "PUT").map((c) => c.init.headers!["Content-Range"])).toEqual(["bytes 0-9999999/25000123", "bytes 10000000-25000122/25000123"]);
  });
  it("reads a refusal that comes as a success", async () => {
    const { api } = fake([["POST https://open.tiktokapis.com", json({ error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "" } }, 200)]]);
    await expect(adapters.tiktok!.publish!(api, post({ media: [upload(5, "video/mp4")] }))).rejects.toThrow(/audited/);
  });
});

describe("Instagram", () => {
  it("brings in others' comments and matches posts by their link", async () => {
    const { api } = fake([
      ["GET https://graph.instagram.com/v27.0/9/media", json({ data: [{ id: "m", permalink: "https://www.instagram.com/reel/Abc/", like_count: 4, comments_count: 2 }] })],
      ["GET https://graph.instagram.com/v27.0/m/comments", json({ data: [{ id: "c1", text: "Nice", timestamp: "2026-12-29T10:00:00+0000", username: "ann" }, { id: "c2", text: "Thanks", timestamp: "2026-12-29T10:01:00+0000", username: "me" }] })],
    ]);
    const self = { remoteId: "9", handle: "me" };
    expect((await adapters.instagram!.inbox!(api, self, null)).map((m) => m.text)).toEqual(["Nice"]);
    expect(await adapters.instagram!.measure!(api, self, [{ remoteId: "t", url: "https://instagram.com/p/Abc" }])).toMatchObject([{ remoteId: "t", likes: 4, replies: 2 }]);
  });
});

describe("Instagram through a Facebook page", () => {
  const page = { access: "p", page: "9" };
  const media = [upload(50, "video/mp4")];
  const graph = "https://graph.facebook.com/v27.0/";
  it("uploads a video from here and publishes it once it is ready", async () => {
    const { api, calls } = fake([
      [`POST ${graph}9/media_publish`, json({ id: "m1" })],
      [`POST ${graph}9/media`, json({ id: "c1" })],
      ["POST https://rupload.facebook.com/ig-api-upload/v27.0/c1", json({ success: true })],
      [`GET ${graph}c1`, json({ status_code: "FINISHED" })],
      [`GET ${graph}m1`, json({ permalink: "https://www.instagram.com/reel/A/" })],
    ], page);
    expect(await adapters.instagram!.publish!(api, { text: "Hi", title: "", media, key: "k" })).toEqual({ remoteId: "m1", url: "https://www.instagram.com/reel/A/" });
    expect(calls.find((c) => c.url.includes("rupload"))!.init!.headers).toMatchObject({ Authorization: "OAuth p", offset: "0", file_size: "50" });
  });
  it("posts nothing when Instagram refuses the video", async () => {
    const { api, calls } = fake([
      [`POST ${graph}9/media`, json({ id: "c1" })], ["POST https://rupload.facebook.com/", json({ success: true })], [`GET ${graph}c1`, json({ status_code: "ERROR", status: "Bad codec" })],
    ], page);
    await expect(adapters.instagram!.publish!(api, { text: "Hi", title: "", media, key: "k" })).rejects.toMatchObject({ definite: true });
    expect(calls.some((c) => c.url.includes("media_publish"))).toBe(false);
  });
  it("leaves pictures to be posted by hand", () => {
    const own = account("instagram", { config: { videos: true } });
    expect(byHand(own, [{ mime: "video/mp4" }])).toBe(false);
    expect(byHand(own, [{ mime: "image/png" }])).toBe(true);
    expect(byHand(own, [{ mime: "video/mp4" }, { mime: "image/png" }])).toBe(true);
    expect(byHand(account("instagram"), [{ mime: "video/mp4" }])).toBe(true);
  });
});

describe("what an account takes", () => {
  it("advises on a video's shape and length", () => {
    const wide = [{ mime: "video/mp4", seconds: 200, width: 1920, height: 1080 }];
    expect(adviceFor(wide, account("youtube"))).toHaveLength(2);
    expect(adviceFor([{ ...wide[0], seconds: 30, width: 1080, height: 1920 }], account("youtube"))).toEqual([]);
    expect(adviceFor(wide, account("mastodon"))).toEqual([]);
  });
  const target = { text: null, options: {} };
  it("says why a post can't go there", () => {
    expect(problemsFor({ text: "x".repeat(301), title: "", media: [] }, target, account("bluesky"))).toEqual(["1 character too long."]);
    expect(problemsFor({ text: "Hi", title: "", media: [] }, target, account("youtube"))).toEqual(["Needs one video.", "Needs a title."]);
    expect(problemsFor({ text: "Hi", title: "", media: [{ mime: "video/mp4" }] }, target, account("tiktok"))).toEqual(["Choose who can see it."]);
    expect(problemsFor({ text: "Hi", title: "", media: [{ mime: "video/mp4" }] }, target, account("tiktok", { credentialId: null }))).toEqual([]);
    expect(problemsFor({ text: "Hi", title: "", media: [] }, { text: "x".repeat(400), options: {} }, account("mastodon", { config: { maxText: 1000 } }))).toEqual([]);
  });
});

describe("signing in", () => {
  it("makes the challenge each platform asks for", async () => {
    // The example of RFC 7636.
    expect(await challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "base64url")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(await challengeOf("abc", "hex")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("finds the server in what people write", () => {
    expect(serverOf("@studio@Mastodon.Social")).toBe("https://mastodon.social");
    expect(serverOf("https://mastodon.social/@studio")).toBe("https://mastodon.social");
    expect(() => serverOf("mastodon")).toThrow(/address/);
  });
});

describe("threads", () => {
  it("answers each post with the next, and says how much is out when one fails", async () => {
    const answers = () => [["POST https://api.x.com/2/tweets", [json({ data: { id: "1" } }), json({ data: { id: "2" } }), json({ detail: "No" }, 403)]]] as [string, ServiceReply[]][];
    const { api, calls } = fake(answers());
    expect((await adapters.x!.publish!(api, post({ text: "a", more: ["b"] }))).remoteId).toBe("1");
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ text: "b", reply: { in_reply_to_tweet_id: "1" } });
    await expect(adapters.x!.publish!(fake(answers()).api, post({ text: "a", more: ["b", "c"] }))).rejects.toMatchObject({ definite: false, message: expect.stringContaining("first 2 of 3") });
  });
  it("splits at dashed lines only where there are threads", () => {
    expect(outgoingTexts("x", "a\n---\nb")).toEqual(["a", "b"]);
    expect(outgoingTexts("youtube", "a\n---\nb")).toEqual(["a\n\nb"]);
    expect(outgoingTexts("x", "a -- b")).toEqual(["a -- b"]);
  });
});

describe("Discord", () => {
  it("posts through the webhook without pinging anyone", async () => {
    const webhook = hookOf("https://discord.com/api/webhooks/12/ab-c_d");
    const { api, bodyOf } = fake([
      [`POST ${webhook}?wait=true`, json({ id: "9", channel_id: "3" })], [`GET ${webhook}`, json({ id: "12", name: "News", guild_id: "2", channel_id: "3" })],
    ], { webhook });
    expect((await adapters.discord!.publish!(api, post({ text: "@everyone hi" }))).url).toBe("https://discord.com/channels/2/3/9");
    expect(bodyOf("wait=true").allowed_mentions).toEqual({ parse: [] });
    expect(() => hookOf("https://discord.com.evil.test/api/webhooks/12/ab")).toThrow();
  });
});

describe("analytics", () => {
  it("reads YouTube's reports by their column names", async () => {
    const base = "GET https://youtubeanalytics.googleapis.com/v2/reports?";
    const { api, calls } = fake([[base, json({
      columnHeaders: ["day", "video", "country", "insightTrafficSourceType", "deviceType", "ageGroup", "gender", "views", "estimatedMinutesWatched", "subscribersGained", "viewerPercentage"].map((name) => ({ name })),
      rows: [["2026-01-02", "v1", "DE", "YT_SEARCH", "MOBILE", "age65-", "female", 10, 20, 3, 40.5]],
    })]]);
    const found = await adapters.youtube!.insights!(api, { remoteId: "UC1" }, true);
    expect(found.days[0]).toMatchObject({ day: "2026-01-02", counts: { views: 10 }, numbers: { minutes: 20, gained: 3 } });
    expect(Object.fromEntries(found.audience.map((a) => [a.kind, a.parts]))).toEqual({ country: { DE: 10 }, source: { search: 10 }, device: { mobile: 10 }, age: { "65+": 40.5 }, gender: { female: 40.5 } });
    expect(found.posts[0]).toMatchObject({ remoteId: "v1", numbers: { minutes: 20 } });
    expect(calls.every((c) => c.url.includes("ids=channel%3D%3DMINE"))).toBe(true);
  });
  it("reads Instagram's days, and leaves out the audience it has too little of", async () => {
    const root = "GET https://graph.instagram.com/v27.0/";
    const { api } = fake([
      [`${root}7/insights?metric=follower_demographics`, json({ error: { message: "Not enough" } }, 400)],
      [`${root}7/insights?metric=reach`, json({ data: [{ name: "reach", total_value: { value: 5 } }, { name: "saves", total_value: { value: 1 } }] })],
      [`${root}7/media`, json({ data: [{ id: "m", permalink: "https://www.instagram.com/reel/A/", media_product_type: "REELS" }] })],
      [`${root}m/insights`, json({ data: [{ name: "ig_reels_avg_watch_time", values: [{ value: 4500 }] }, { name: "views", values: [{ value: 8 }] }] })],
    ]);
    const found = await adapters.instagram!.insights!(api, { remoteId: "7" }, false);
    expect(found.days).toHaveLength(3);
    expect(found.days[0].numbers).toMatchObject({ reach: 5, saves: 1 });
    expect(found.audience).toEqual([]);
    expect(found.posts[0]).toMatchObject({ counts: { views: 8 }, numbers: { seconds: 4.5 } });
  });
});
