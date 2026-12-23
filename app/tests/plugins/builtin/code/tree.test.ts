import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import { ApiClient, type PluginClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { code } from "../../../../src/system/code";
import { createCodeTree, type CodeTree } from "../../../../src/plugins/builtin/code/tree";

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));

// A project: src/ (lib/ (b.ts), a.ts) and README.md. `idle` runs background steps: by default when the test says.
async function project(idle?: (run: () => void) => void) {
  const backend = new MockBackend();
  backend.load(code);
  const api = new ApiClient(new MockTransport(backend, 0)).plugin("code");
  const add = async (action: "add-file" | "add-folder", name: string, parent_id: number | null = null) =>
    (await api.call<{ id: number }>(action, { channel_id: 1, name, parent_id })).id;
  const src = await add("add-folder", "src");
  const lib = await add("add-folder", "lib", src);
  const b = await add("add-file", "b.ts", lib);
  const a = await add("add-file", "a.ts", src);
  const readme = await add("add-file", "README.md");
  const calls: string[] = [];
  const counted = {
    call: (action: string, args?: Record<string, unknown>) => (calls.push(action), api.call(action, args as never)),
    onEvent: (handler: Parameters<PluginClient["onEvent"]>[0]) => api.onEvent(handler),
  } as unknown as PluginClient;
  const steps: (() => void)[] = [];
  const tree = createRoot((dispose) => {
    disposers.push(dispose);
    return createCodeTree(counted, 1, { idle: idle ?? ((run) => steps.push(run)), schedule: (run) => setTimeout(run, 0) });
  });
  const step = () => steps.splice(0).forEach((run) => run());
  return { api, add, tree, calls, step, ids: { src, lib, b, a, readme } };
}

const names = (tree: CodeTree, folder: number | null) => tree.children(folder).map((file) => file.name);
const soon = () => new Promise((resolve) => setTimeout(resolve, 5));
const background = (run: () => void) => setTimeout(run, 0);

describe("a code channel's file tree", () => {
  it("loads the top level first and a folder when it is opened", async () => {
    const { tree, calls, ids } = await project();
    await vi.waitFor(() => expect(tree.loaded).toBe(true));
    expect(names(tree, null)).toEqual(["src", "README.md"]);
    expect(tree.status(ids.src)).toBeUndefined();
    expect(tree.file(ids.b)).toBeUndefined();
    expect(calls).toEqual(["list-children"]);
    await tree.ensure(ids.src);
    expect(names(tree, ids.src)).toEqual(["lib", "a.ts"]);
    expect(tree.complete).toBe(false);
  });

  it("loads the rest in the background, a level of folders per step", async () => {
    const { tree, calls } = await project(background);
    await vi.waitFor(() => expect(tree.complete).toBe(true));
    expect(tree.all().map((file) => file.name).sort()).toEqual(["README.md", "a.ts", "b.ts", "lib", "src"]);
    expect(calls).toEqual(["list-children", "list-children", "list-children"]);
  });

  it("patches what is loaded from change events, and leaves it alone for text edits", async () => {
    const { api, add, tree, calls, ids } = await project(background);
    await vi.waitFor(() => expect(tree.complete).toBe(true));
    const a = tree.file(ids.a);
    calls.length = 0;

    await api.call("add-update", { file_id: ids.a, data: "AAAA" });
    await soon();
    expect(calls).not.toContain("list-children");

    await api.call("rename", { file_id: ids.a, name: "z.ts" });
    const zero = await add("add-file", "0.ts", ids.src);
    await api.call("move", { file_id: ids.readme, parent_id: ids.src });
    await api.call("remove", { file_id: ids.lib });
    await vi.waitFor(() => expect(names(tree, ids.src)).toEqual(["0.ts", "README.md", "z.ts"]));
    expect(tree.file(ids.a)).toBe(a);
    expect(names(tree, null)).toEqual(["src"]);
    expect(tree.file(ids.b)).toBeUndefined();
    expect(tree.file(zero)?.parentId).toBe(ids.src);
    expect(calls).not.toContain("list-children");
  });

  it("loads an open tab's file with the folders above it, not their other entries", async () => {
    const { api, tree, ids } = await project();
    await api.call("remove", { file_id: ids.a });
    expect([...await tree.reveal([ids.b, ids.a])]).toEqual([ids.b]);
    expect(tree.file(ids.b)?.name).toBe("b.ts");
    expect(tree.file(ids.lib)?.name).toBe("lib");
    expect(tree.status(ids.src)).toBeUndefined();
    expect(tree.children(ids.src)).toEqual([]);
  });

  it("loads a folder that arrives after everything was loaded", async () => {
    const { add, tree } = await project(background);
    await vi.waitFor(() => expect(tree.complete).toBe(true));
    const docs = await add("add-folder", "docs");
    await add("add-file", "guide.md", docs);
    await vi.waitFor(() => expect(names(tree, docs)).toEqual(["guide.md"]));
    await vi.waitFor(() => expect(tree.complete).toBe(true));
  });
});
