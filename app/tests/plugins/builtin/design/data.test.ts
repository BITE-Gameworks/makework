import { describe, expect, it } from "vitest";
import type { PluginClient } from "../../../../src/api/client";
import { addNodes, removeNodes, type NewNode } from "../../../../src/plugins/builtin/design/data";
import { defaultProps } from "../../../../src/plugins/builtin/design/model";

type Sent = { ref?: string; parent_ref?: string; parent_id?: number | null };

// Answers add-nodes like the design plugin: refs resolve only within one call, at most 500 layers each.
function fakeApi() {
  const calls: { method: string; items: unknown[] }[] = [];
  let next = 1;
  const api = {
    call: async (method: string, args: Record<string, string>) => {
      const items = JSON.parse(args.nodes ?? args.ids) as unknown[];
      if (items.length > 500) throw new Error("At most 500 at a time.");
      calls.push({ method, items });
      if (method !== "add-nodes") return {};
      const refs = new Map<string, number>();
      const ids = (items as Sent[]).map((n) => {
        if (n.parent_ref !== undefined && !refs.has(n.parent_ref)) throw new Error(`Unknown parent_ref '${n.parent_ref}'.`);
        const id = next++;
        if (n.ref !== undefined) refs.set(n.ref, id);
        return id;
      });
      return { ids };
    },
  } as unknown as PluginClient;
  return { api, calls };
}

const layer = (ref: string, parentRef?: string): NewNode => ({
  ref, parent_ref: parentRef, kind: "rect", name: ref, x: 0, y: 0, width: 1, height: 1, props: defaultProps("rect"),
});

describe("design layer batches", () => {
  it("adds more layers than one call takes, linking children to parents of earlier calls", async () => {
    const { api, calls } = fakeApi();
    const nodes = [layer("top"), ...Array.from({ length: 1200 }, (_, i) => layer(`child-${i}`, "top"))];
    const ids = await addNodes(api, 1, nodes);
    expect(ids).toHaveLength(1201);
    expect(calls.map((c) => c.items.length)).toEqual([500, 500, 201]);
    const later = calls[1].items[0] as Sent;
    expect(later.parent_ref).toBeUndefined();
    expect(later.parent_id).toBe(ids[0]);
  });

  it("removes in batches too", async () => {
    const { api, calls } = fakeApi();
    await removeNodes(api, Array.from({ length: 1001 }, (_, i) => i + 1));
    expect(calls.map((c) => c.items.length)).toEqual([500, 500, 1]);
  });
});
