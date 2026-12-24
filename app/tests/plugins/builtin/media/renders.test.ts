import { expect, it, vi } from "vitest";
import { keepRender, rendersIn, type RenderPlace } from "../../../../src/plugins/builtin/media/renders";

function place() {
  const rows: Record<string, unknown>[] = [];
  let files = 0;
  const api = {
    read: async () => rows.map((r) => ({ ...r })),
    insert: async (_: string, values: object) => rows.push({ id: rows.length + 1, ...values }),
    update: async (_: string, values: object, { id }: { id: number }) => Object.assign(rows[id - 1]!, values),
  };
  const upload = async (_: File, post: (stored: { url: string }) => Promise<unknown>) => post({ url: `mwc:${++files}` });
  return { rows, at: { api, files: { upload }, channelId: 1, table: "renders" } as unknown as RenderPlace };
}

it("makes a file again only when the work changed", async () => {
  const { rows, at } = place();
  const render = vi.fn(async () => new File(["x"], "x.png"));
  expect(await keepRender(at, 7, { madeFrom: "one", render })).toBe("mwc:1");
  expect(await keepRender(at, 7, { madeFrom: "one", render })).toBe("mwc:1");
  expect(await keepRender(at, 7, { madeFrom: "two", render })).toBe("mwc:2");
  expect(render).toHaveBeenCalledTimes(2);
  expect(rows).toHaveLength(1);
  expect((await rendersIn(at)).get(7)?.url).toBe("mwc:2");
});

it("passes on the signal that stops it", async () => {
  const { at } = place();
  const stop = new AbortController();
  const render = vi.fn(async () => new File(["x"], "x.mp4"));
  await keepRender(at, 7, { madeFrom: "one", render }, stop.signal);
  expect(render).toHaveBeenCalledWith(stop.signal);
});
