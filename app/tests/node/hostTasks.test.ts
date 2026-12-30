import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addComment, addIssue, archiveTask, removeTask, restoreTask, setStatus } from "../../src/plugins/builtin/tasks/data";
import tasksManifest from "../../src/plugins/builtin/tasks/manifest.json";
import type { ClientPlugin, PluginManifest } from "../../src/plugins/types";
import { loadDeclared, resolveDeclared } from "../../src/system/declared";
import { closers, wait, until, owner, hostNodes, whole, member } from "./hosting";

// Images inside tasks and their comments: held on the nodes for whoever opens the task while the sender is away, and for
// a while after the task is deleted (`content_until`, decision 0097).
describe("images of tasks", () => {
  it("are served with the sender away, held while the task is open, archived or can be restored, and go with it when asked", async () => {
    const o = await owner();
    const stopDeclared = loadDeclared(o.ledger, o.backend);
    closers.push(stopDeclared);
    const declared = resolveDeclared({ manifest: tasksManifest as unknown as PluginManifest } as ClientPlugin);
    await o.api.plugin("channels").insert("channels_plugins", {
      plugin_id: "tasks", version: tasksManifest.version, manifest: JSON.stringify(declared), package: `mwc:${"0".repeat(64)}`,
    });
    await o.ledger.flush();
    const [node] = await hostNodes(o, ["n1"]);
    const api = o.api.plugin("tasks");
    const image = async () => o.store(randomBytes(20_000));
    const has = (hash: string) => whole(node.dir, hash);
    const wants = (hashes: string[]) => hashes.map((hash) => node.server.wanted().has(hash));
    const [text, note, shared] = [await image(), await image(), await image()];
    const md = (hash: string) => `![image](mwc:${hash})`;
    const { id } = await addIssue(api, 1, { title: "a bug", severity: "none", steps: `${md(text)} ${md(shared)}` });
    await addComment(api, id, md(note));
    await addIssue(api, 1, { title: "another", severity: "none", steps: md(shared) });
    await o.ledger.flush();
    expect(await until(async () => (await has(text)) && (await has(note)) && (await has(shared)), 20_000)).toBe(true);

    o.network.unlink("a", "n1");
    const reader = await member(o.network, "n1");
    expect([await reader.streams.download(text, "n1"), await reader.streams.download(note, "n1")]).toEqual(["done", "done"]);
    o.network.link("a", "n1");

    await setStatus(api, id, "resolved");
    await archiveTask(api, id);
    await o.ledger.flush();
    await wait(500);
    expect(wants([text, note])).toEqual([true, true]);

    await removeTask(api, id);
    await o.ledger.flush();
    await wait(500);
    expect(wants([text, note])).toEqual([true, true]);
    await restoreTask(api, id);
    await removeTask(api, id, true);
    await o.ledger.flush();
    expect(await until(async () => !(await has(text)) && !(await has(note)), 20_000)).toBe(true);
    expect(wants([text, note, shared])).toEqual([false, false, true]);
    expect(await has(shared)).toBe(true);
  }, 90_000);
});
