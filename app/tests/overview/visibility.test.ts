import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../src/api/client";
import { loadMembers } from "../../src/core/members";
import { loadRoles } from "../../src/core/roles";
import { addWorkspace, workspaces } from "../../src/core/workspaces";
import { createSummaries } from "../../src/overview/data";
import { edgesOf } from "../../src/overview/links";
import { registerBuiltIn } from "../../src/plugins/registry";
import type { ClientPlugin } from "../../src/plugins/types";

const read: number[] = [];
registerBuiltIn({
  manifest: { id: "seen-test", name: "Seen", version: "1.0.0", contributes: { channelTypes: [{ id: "seen", label: "Seen", icon: "channel-other" }] } },
  overview: {
    seen: async (context) => {
      read.push(context.channel.id);
      return { content: [], stats: [], members: [], contribution: "note", texts: [1, 2, 3].map((id) => ({ text: `makework://seen/${id}` })) };
    },
  },
} as ClientPlugin);

describe("what a member sees in the overview", () => {
  it("leaves out hidden channels and links to them, and follows a change while open", async () => {
    const me = 1, owner = 99;
    const hide = (id: number) => ({ id, target: "channel", target_id: id, subject: "member", subject_id: me, visible: false, edit: null });
    const tables: Record<string, unknown[]> = {
      channels_workspace: [{ id: 1, name: "W", short: "w", color: "", icon: "", welcome_channel_id: null }],
      channels_categories: [{ id: 1, name: "General", position: 0 }],
      channels_channels: [1, 2, 3].map((id) => ({ id, category_id: 1, name: `c${id}`, type: "seen", position: id, slow_mode: 0 })),
      channels_visibility: [hide(3)],
    };
    const changed: ((e: unknown) => void)[] = [];
    const client = {
      plugin: (name: string) => ({
        read: async (table: string) => tables[table] ?? [],
        call: async () => ({ user_id: me }),
        onEvent: (f: (e: unknown) => void) => { if (name === "channels") changed.push(f); return () => {}; },
      }),
      onEvent: () => () => {}, close: () => {},
    } as unknown as ApiClient;
    await loadMembers("seen", client);
    await loadRoles("seen", client, () => owner);
    addWorkspace("seen", client);
    await vi.waitFor(() => expect(workspaces.byId.seen?.channels.map((c) => c.id)).toEqual([1, 2]));

    const { view, dispose } = createRoot((dispose) => ({ view: createSummaries("seen"), dispose }));
    const pairs = () => edgesOf(workspaces.byId.seen.channels.map((c) => c.id), [...view.summaries().values()].flatMap((s) => s.links)).map((e) => [e.a, e.b]);
    await vi.waitFor(() => expect(view.ready()).toBe(true));
    expect([...view.summaries().keys()]).toEqual([1, 2]);
    expect(read).not.toContain(3);
    expect(pairs()).toEqual([[1, 2]]);

    tables.channels_visibility = [hide(2), hide(3)];
    for (const f of changed) f({ plugin: "channels", table: "channels_visibility" });
    await vi.waitFor(() => expect([...view.summaries().keys()]).toEqual([1]));
    expect(pairs()).toEqual([]);
    dispose();
  });
});
