import { createRoot, createMemo, createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import { previewSources } from "../../src/shell/ChannelPreviews";
vi.mock("solid-js/web", async (original) => ({ ...await original<typeof import("solid-js/web")>(), delegateEvents: () => {} }));

const listeners = new Set<() => void>();
const [me, setMe] = createSignal<number | null>(null);
const rows = [{ id: 1, body: "First <@7>", author_id: 8, channel_id: 22 }];
const api = {
  name: "chat",
  onEvent(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  read: async () => rows.slice(),
};
vi.mock("../../src/core/workspaces", () => ({
  channelLabel: () => "#general", isConnected: () => true,
  workspaceApi: () => ({ plugin: () => api }),
  workspaces: { byId: { team: { status: "ready", channels: [{ id: 22, type: "chat" }] } } },
}));
vi.mock("../../src/core/members", () => ({ myId: () => me() }));
vi.mock("../../src/core/links", () => ({
  linkContext: () => ({ workspace: { id: "team" }, channel: { id: 22 }, users: { me, get: () => ({ id: 7, username: "test" }) } }),
}));
vi.mock("../../src/plugins/registry", async () => {
  const { chatPreview } = await import("../../src/plugins/builtin/chat/Preview");
  return { previewProviderFor: () => chatPreview };
});
vi.mock("../../src/core/navigation", () => ({}));
vi.mock("../../src/core/serverless", () => ({}));
vi.mock("../../src/core/notifier", () => ({}));
vi.mock("../../src/core/roles", () => ({}));
vi.mock("../../src/core/sidebar", () => ({}));
vi.mock("../../src/core/workspacePriority", () => ({}));
vi.mock("../../src/core/userServer", () => ({}));
vi.mock("../../src/dm/friends", () => ({ isBlockedMember: (id: number) => id === 9 }));
vi.mock("../../src/theme/sounds", () => ({}));
vi.mock("../../src/theme/icons", () => ({}));
vi.mock("../../src/messaging/MessageCard", () => ({}));
vi.mock("../../src/shell/userMenu", () => ({}));
vi.mock("../../src/ui/contextMenu", () => ({}));
vi.mock("../../src/ui/Select", () => ({}));
vi.mock("../../src/overview/links", () => ({}));

it("follows new mentions after identity loads, leaving and reopening New tab", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const mount = () => createRoot((dispose) => {
    const sources = createMemo(() => previewSources("team"));
    return { dispose, latest: () => sources()[0].groups.value[0]?.items[0] };
  });
  const send = (id: number, author = 8) => {
    rows.push({ id, body: "**New** <@7> " + id, author_id: author, channel_id: 22 });
    listeners.forEach((listener) => listener());
  };
  const first = mount();
  setMe(7);
  await vi.waitFor(() => expect(first.latest()?.target?.id).toBe(1));
  send(2);
  await vi.waitFor(() => expect(first.latest()?.target?.id).toBe(2));
  first.dispose();
  expect(listeners.size).toBe(0);
  send(3);
  const second = mount();
  await vi.waitFor(() => expect(second.latest()?.target?.id).toBe(3));
  send(4);
  send(5, 9);
  send(6, 7);
  await vi.waitFor(() => expect(second.latest()?.title).toBe("**New** <@7> 4"));
  expect(second.latest()?.mount).toBeTypeOf("function");
  second.dispose();
  vi.unstubAllGlobals();
});
