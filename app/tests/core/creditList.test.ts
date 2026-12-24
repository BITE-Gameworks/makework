import { beforeEach, expect, it, vi } from "vitest";
import type { Credit } from "../../src/core/credits";

const channels: Record<number, { id: number; name: string; type: string }> = {
  1: { id: 1, name: "film", type: "video" }, 2: { id: 2, name: "mix", type: "sound" }, 3: { id: 3, name: "files", type: "files" }, 4: { id: 4, name: "broken", type: "design" },
};
const list = vi.fn<(channel: number, items: number[] | null, all: boolean) => Credit[]>();
vi.mock("../../src/core/workspaces", () => ({ findChannel: (_: string, id: number) => channels[id] }));
vi.mock("../../src/core/links", () => ({ linkContext: (_: string, channel: object) => ({ channel }) }));
const gone = new Set<number>();
vi.mock("../../src/plugins/registry", () => ({
  fileSourceFor: () => ({ list: async () => [5, 6, 7].filter((id) => !gone.has(id)).map((id) => ({ id })) }),
  creditSourceFor: (type: string) => (type === "files" ? undefined : {
    list: async (context: { channel: { id: number } }, options: { items: number[] | null; all: boolean }) => list(context.channel.id, options.items, options.all),
  }),
}));
const { listCredits } = await import("../../src/core/creditList");

beforeEach(() => { list.mockReset(); gone.clear(); });

it("follows links into other channels, once each, and keeps what is in none that can say", async () => {
  list.mockImplementation((channel, items) => (channel === 1
    ? [{ title: "Music", link: { channelId: 2, itemId: 7 } }, { title: "Drop", link: { channelId: 3, itemId: 1 } }]
    : [{ title: "Beep", author: "Ann" }, { title: "Back", link: { channelId: 1, itemId: 5 } }].slice(0, items ? 2 : 0)));
  const { credits, unread } = await listCredits("w", [{ channelId: 1 }]);
  expect(credits).toEqual([{ title: "Drop", where: ["film"] }, { title: "Beep", author: "Ann", where: ["mix"] }]);
  expect(unread).toEqual([]);
  expect(list.mock.calls.slice(0, 2)).toEqual([[1, null, false], [2, [7], false]]);
});

it("takes everything a channel keeps only for the channels asked for, and says which couldn't be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  list.mockImplementation((channel) => {
    if (channel === 4) throw new Error("no");
    return channel === 1 ? [{ title: "Clip", link: { channelId: 2, itemId: 7 } }] : [];
  });
  expect(await listCredits("w", [{ channelId: 1 }, { channelId: 4 }], true)).toEqual({ credits: [], unread: ["broken"] });
  expect(list.mock.calls.slice(0, 3)).toEqual([[1, null, true], [4, null, true], [2, [7], false]]);
});

it("still lists what is from an item that is gone, or only from each other", async () => {
  list.mockImplementation((channel) => (channel === 1 ? [{ title: "Music", link: { channelId: 2, itemId: 7 } }] : []));
  gone.add(7);
  expect((await listCredits("w", [{ channelId: 1 }])).credits).toEqual([{ title: "Music", where: ["film"] }]);
  gone.clear();
  expect((await listCredits("w", [{ channelId: 1 }])).credits).toEqual([]);
  list.mockImplementation((channel) => [channel === 1 ? { title: "Music", link: { channelId: 2, itemId: 7 } } : { title: "Film", link: { channelId: 1, itemId: 5 } }]);
  expect((await listCredits("w", [{ channelId: 1, itemId: 5 }])).credits.map((c) => c.title)).toEqual(["Music", "Film"]);
});
