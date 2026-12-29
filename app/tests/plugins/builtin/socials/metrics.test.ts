import { describe, expect, it } from "vitest";
import { alertsOf, wordsFor } from "../../../../src/plugins/builtin/socials/alerts";
import { bestTimes, campaignsOf, dayStats, nextIn, outPosts, type OutPost } from "../../../../src/plugins/builtin/socials/metrics";
import { emptySocials, type Account, type Day, type Post, type Socials } from "../../../../src/plugins/builtin/socials/model";

const account: Account = { id: 1, platform: "mastodon", handle: "studio@a.test", name: "Studio", url: "", remoteId: "9", config: {}, credentialId: 5, botId: 6, followers: 12, checkedAt: "", error: "" };
const none = { likes: null, replies: null, shares: null, views: null };
const day = (id: number, name: string, followers: number | null, likes: number | null, numbers = {}): Day => ({ id, accountId: 1, day: name, followers, ...none, likes, numbers });
const socials = (over: Partial<Socials>): Socials => ({ ...emptySocials(), accounts: [account], ...over });
const out = (at: Date, likes: number, over: Partial<OutPost> = {}): OutPost => ({ key: String(at), postId: null, account, campaign: "", text: "", url: "", at: at.toISOString(), numbers: {}, ...none, likes, ...over });

describe("Socials numbers", () => {
  it("tells what each day added, from the platform when it says so", () => {
    const days = dayStats(socials({ days: [day(1, "2026-01-01", 10, 4), day(2, "2026-01-02", 8, 9), day(3, "2026-01-03", null, null, { new_likes: 2, gained: 7 })] }), [account]);
    expect(days[0].numbers).toEqual({});
    expect(days[1].numbers).toEqual({ new_likes: 5, gained: 0, lost: 2 });
    expect(days[2].numbers).toEqual({ new_likes: 2, gained: 7 });
  });
  it("counts posts made elsewhere too", () => {
    const seen = [{ id: 3, accountId: 1, remoteId: "5", url: "", text: "Old", at: "2026-01-01T10:00:00Z", numbers: {}, ...none, likes: 2 }];
    expect(outPosts(socials({ seen }), [account])).toMatchObject([{ postId: null, text: "Old", likes: 2 }]);
  });
  it("compares campaigns by reactions a post", () => {
    const at = new Date();
    expect(campaignsOf([out(at, 2, { campaign: "a" }), out(at, 4, { campaign: "a" }), out(at, 9, { campaign: "b" }), out(at, 50)]).map((c) => [c.name, c.average])).toEqual([["b", 9], ["a", 3]]);
  });
  it("names a best time only with enough posts, and never one in the past", () => {
    const now = new Date(2026, 5, 30, 12).getTime();
    const list = [...Array(4)].flatMap((_, week) => [out(new Date(2026, 4, 5 + week * 7, 18), 30), out(new Date(2026, 4, 6 + week * 7, 9), 5), out(new Date(2026, 4, 7 + week * 7, 9), 5)]);
    const [best, ...rest] = bestTimes(list, now);
    expect(rest).toEqual([]);
    expect(best).toMatchObject({ weekday: 2, hour: 18, posts: 4 });
    expect(bestTimes(list.slice(0, 8), now)).toEqual([]);
    expect(nextIn(best, now).getTime()).toBeGreaterThan(now);
    expect(nextIn(best, now).getDay()).toBe(2);
  });
  it("tells what needs a person without repeating what strangers wrote", () => {
    const target = { id: 8, postId: 2, accountId: 1, text: null, options: {}, status: "failed" as const, error: "No", remoteId: "", url: "", sentAt: "", measuredAt: "", numbers: {}, approval: null, ...none };
    const post: Post = { id: 2, authorId: 1, text: "Hello <@7>", title: "", campaign: "", scheduledAt: "", createdAt: "2026-01-01T00:00:00Z", media: [], targets: [target] };
    const message = { id: 4, accountId: 1, remoteId: "x", kind: "mention" as const, fromName: "@everyone", fromHandle: "", text: "<@7> look", url: "", at: "", context: {}, done: false, assigneeId: null, replies: [] };
    const alerts = alertsOf(socials({ posts: [post], messages: [message] }), Date.now());
    expect(alerts.map((a) => a.kind)).toEqual(["problem", "message"]);
    const words = wordsFor(alerts, [3], "ws", 5);
    expect(words).toContain("<@3>");
    expect(words).toContain("1 new message for studio");
    expect(words).not.toContain("everyone");
    expect(words).not.toContain("<@7>");
  });
});
