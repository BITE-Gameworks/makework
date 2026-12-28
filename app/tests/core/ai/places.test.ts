// Models of every workspace in the AI settings (core/ai): picks tied to where a model was picked, which model a role goes
// to in each workspace, and the same models for other programs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRunRequest } from "../../../src/p2p/nodeAi";

const names: Record<string, string> = { w: "Studio", v: "Club" };
const settings: Record<string, { key: string; value: string }[]> = {};
vi.mock("../../../src/core/workspaces", () => ({
  workspaceList: () => Object.entries(names).map(([id, name]) => ({ id, info: { name } })),
  workspaceApi: (id: string) => ({ plugin: () => ({ read: async () => settings[id] ?? [] }) }),
}));
const completion = { message: { role: "assistant", content: "hi" }, finish_reason: "stop", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
const node = {
  onlineNodes: () => new Map([[7, "peer7"]]),
  nodeName: () => "gwim",
  aiModels: vi.fn(),
  aiRun: vi.fn(async (_peer: string, request: AiRunRequest) => ({
    ok: true, reply: { text: "from the node" }, vectors: [[1]], images: ["node.png"], ...(request.kind === "tools" ? { completion } : {}),
  })),
};
const member = {
  usable: () => [{ peer: "p9", user: 9, names: ["Box"] }],
  nodeName: () => "Box",
  aiModels: vi.fn(async () => ({ models: [{ id: "old", busy: 0, context: 8192 }] })),
};
vi.mock("../../../src/core/members", () => ({ memberLoaded: (_id: string, user: number) => user === 9, member: () => ({ displayName: "Ada" }) }));
vi.mock("../../../src/p2p/nodes", () => ({ nodeLinkOf: (id: string) => (id === "w" ? node : undefined) }));
vi.mock("../../../src/p2p/memberAi", () => ({ memberAiLinkOf: (id: string) => (id === "v" ? member : undefined) }));
import {
  aiAnswerer, aiChatModels, aiComplete, aiEmbed, aiEveryModel, aiImage, aiPlaceName, aiProgramChat, aiProgramModels, aiRoleSet, aiWorkspaceRoles, ownSources, removeOwnSource, roleModel, saveOwnSource, setAiChoice,
  setAiEnabled, setOwnRole, type AiModelEntry, type AiRole,
} from "../../../src/core/ai";

const picture = (id: string) => ({ id, kind: "checkpoint", name: id, busy: 0 });
const servers: Record<string, { models?: string[]; images?: string[]; down?: boolean }> = {};
const asked: string[] = [];
const fetched = vi.fn(async (url: string) => {
  const at = Object.keys(servers).find((s) => url.startsWith(s));
  if (!at || servers[at].down) throw new TypeError("fetch failed");
  if (url.endsWith("/v1/models")) return Response.json({ data: (servers[at].models ?? []).map((id) => ({ id })) });
  if (url.includes("/props")) return Response.json({ total_slots: 1, default_generation_settings: { n_ctx: 32768 } });
  if (url.includes("/v1/chat/completions")) {
    asked.push(at);
    return Response.json({ choices: [{ message: { content: "from a server" } }] });
  }
  return Response.json({ images: (servers[at].images ?? []).map(picture), data: [] });
});

const roles = (id: string, picked: Partial<Record<AiRole, string>>, servers: { id: string; label: string; url: string }[] = []) => {
  settings[id] = [{ key: "ai.roles", value: JSON.stringify(picked) }, { key: "ai.sources", value: JSON.stringify(servers) }];
};
// Lists are kept a minute, so every test has servers of its own.
let run = 0;
const url = (name: string) => `http://${name}${run}`;
const own = (id: string, models: string[], more: object = {}) => {
  servers[url(id)] = { models, ...more };
  saveOwnSource({ id, label: `My ${id}`, kind: "openai", url: url(id) });
};
const every = async (kind: "text" | "image" = "text") => {
  const found: AiModelEntry[] = [];
  await aiEveryModel(kind, (more) => found.push(...more));
  return found;
};
const goesTo = (role: AiRole, workspaceId?: string) => aiAnswerer({ role, workspaceId }).then(({ model, source }) => `${model} on ${source}`);

beforeEach(() => {
  run++;
  vi.useFakeTimers({ toFake: ["Date"], now: run * 10 * 3_600_000 });
  vi.stubGlobal("fetch", fetched);
  node.aiModels.mockResolvedValue({ models: [{ id: "shared", busy: 0, context: 4096, tools: true }, { id: "claude", busy: 0, tools: false }] });
  setAiEnabled(true);
});
afterEach(async () => {
  for (const { id } of [...ownSources()]) await removeOwnSource(id);
  for (const role of ["smart", "fast", "code", "embed", "image"] as const) setOwnRole(role, "");
  for (const id of ["w", "v"]) {
    setAiChoice(id, "both");
    delete settings[id];
  }
  for (const at of Object.keys(servers)) delete servers[at];
  asked.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the list of every model", () => {
  it("has one entry for each source, with where it is, and leaves out a source that is away", async () => {
    own("box", ["shared", "mine"]);
    own("gone", ["lost"], { down: true });
    servers[url("srv")] = { models: ["served"] };
    roles("w", {}, [{ id: "s1", label: "Server", url: url("srv") }]);
    expect((await every()).toSorted((a, b) => `${a.model}${a.place}`.localeCompare(`${b.model}${b.place}`))).toEqual([
      { model: "claude", place: "w/node:7", from: "gwim, in Studio" },
      { model: "mine", place: "own:box", from: "My box" },
      { model: "old", place: "v/member:9", from: "Box, in Club" },
      { model: "served", place: "w/server:s1", from: "Server, in Studio" },
      { model: "shared", place: "own:box", from: "My box" },
      { model: "shared", place: "w/node:7", from: "gwim, in Studio" },
    ]);
  });

  it("hides nothing of a workspace that uses only this device's own AI, but says so", async () => {
    setAiChoice("w", "own");
    expect(await every()).toContainEqual({ model: "shared", place: "w/node:7", from: "gwim, in Studio (set to My own only)" });
  });

  it("has only what one workspace's work may use, when asked for that", async () => {
    own("box", ["mine"]);
    const usable = async () => {
      const found: AiModelEntry[] = [];
      await aiEveryModel("text", (more) => found.push(...more), "w");
      return found.map((e) => `${e.model} on ${e.from}`).toSorted();
    };
    expect(await usable()).toEqual(["claude on gwim", "mine on My box", "shared on gwim"]);
    setAiChoice("w", "workspace");
    expect(await usable()).toEqual(["claude on gwim", "shared on gwim"]);
    setAiChoice("w", "own");
    expect(await usable()).toEqual(["mine on My box"]);
  });

  it("leaves out a source that stopped a moment ago, which other work still counts on", async () => {
    own("box", ["mine"]);
    const listed = async () => (await every()).filter((e) => e.place === "own:box").length;
    expect(await listed()).toBe(1);
    servers[url("box")].down = true;
    vi.setSystemTime(Date.now() + 9_000);
    expect(await listed()).toBe(1);
    vi.setSystemTime(Date.now() + 2_000);
    expect(await listed()).toBe(0);
  });

  it("names the place of a pick while its source is away, and nothing once that was removed", async () => {
    own("box", [], { down: true });
    roles("w", {}, [{ id: "s1", label: "Server", url: url("srv") }]);
    const named = await Promise.all(["own:box", "w/server:s1", "w/node:7", "v/node:7", "v/member:9", "v/member:4"].map(aiPlaceName));
    expect(named).toEqual(["My box", "Server, in Studio", "gwim, in Studio", "a node, in Club", "Ada's AI Node, in Club", "a member's AI Node, in Club"]);
    expect(await Promise.all(["own:sold", "w/server:s2", "left/node:7"].map(aiPlaceName))).toEqual([null, null, null]);
  });

  it("lists image models for the Images role", async () => {
    node.aiModels.mockResolvedValue({ models: [], images: [picture("sdxl"), { ...picture("style"), kind: "lora" }] });
    expect(await every("image")).toEqual([{ model: "sdxl", place: "w/node:7", from: "gwim, in Studio" }]);
  });

  it("tells what each workspace picked, or what a missing role falls back to", async () => {
    roles("w", { smart: "shared", embed: "vectors" });
    roles("v", { smart: "old" });
    setAiChoice("v", "own");
    const found = await aiWorkspaceRoles();
    expect(found.map((w) => [w.name, w.model("smart"), w.model("code"), w.model("embed")])).toEqual([["Studio", "shared", "shared", "vectors"], ["Club", "", "", ""]]);
  });
});

describe("a workspace's model picked for a role", () => {
  it("answers in that workspace, also when only the workspace's AI may be used there", async () => {
    own("box", ["mine", "other"]);
    setOwnRole("smart", "shared", "w/node:7");
    for (const choice of ["both", "workspace"] as const) {
      setAiChoice("w", choice);
      expect(await goesTo("smart", "w")).toBe("shared on gwim");
      expect(await goesTo("code", "w")).toBe("shared on gwim");
    }
    setAiChoice("w", "own");
    expect(await goesTo("smart", "w")).toBe("mine on My box");
  });

  it("leaves other workspaces to their own choice, and to any chat model without one", async () => {
    own("box", ["mine", "other"]);
    setOwnRole("smart", "shared", "w/node:7");
    roles("v", { smart: "old" });
    expect(await goesTo("smart", "v")).toBe("old on Box");
    roles("v", {});
    expect(await goesTo("smart", "v")).toBe("old on Box");
    expect(await goesTo("smart")).toBe("mine on My box");
  });

  it("goes to the place it was picked at while that has it, else to another with the same model", async () => {
    own("box", ["shared"]);
    setOwnRole("smart", "shared", "own:box");
    expect(await goesTo("smart", "w")).toBe("shared on My box");
    setOwnRole("smart", "shared", "w/node:7");
    expect(await goesTo("smart", "w")).toBe("shared on gwim");
    vi.setSystemTime(Date.now() + 3_600_000);
    node.aiModels.mockResolvedValue({ models: [] });
    expect(await goesTo("smart", "w")).toBe("shared on My box");
    expect(await aiAnswerer({ workspaceId: "w", model: "shared", place: "w/node:7" })).toMatchObject({ source: "My box" });
  });

  it("never sends work to this device's servers where only the workspace's may be used", async () => {
    own("box", ["mine", "shared"]);
    setAiChoice("w", "workspace");
    setOwnRole("smart", "mine", "own:box");
    roles("w", { smart: "shared" });
    expect((await aiComplete({ workspaceId: "w" }, [{ role: "user", content: "x" }])).text).toBe("from the node");
    setOwnRole("smart", "shared", "own:box");
    expect(await goesTo("smart", "w")).toBe("shared on gwim");
    expect(asked).toEqual([]);
  });

  it("falls back to the workspace's model while this device's source is away, and says what is missing without one", async () => {
    own("box", ["mine"], { down: true });
    setOwnRole("smart", "mine", "own:box");
    await expect(goesTo("smart", "w")).rejects.toThrow(/mine isn't available yet/);
    roles("w", { smart: "shared" });
    expect(await goesTo("smart", "w")).toBe("shared on gwim");
    expect((await aiChatModels("smart", "w")).usual).toBe("shared");
  });

  it("counts for embeddings and images too, never with another kind of model instead", async () => {
    setOwnRole("embed", "vectors", "w/node:7");
    setOwnRole("image", "sdxl", "w/node:7");
    node.aiModels.mockResolvedValue({ models: [{ id: "vectors", busy: 0 }], images: [picture("sdxl")] });
    setAiChoice("w", "workspace");
    expect(await aiEmbed({ workspaceId: "w" }, ["x"])).toEqual([[1]]);
    expect(await roleModel("image", "w")).toBe("sdxl");
    expect(await aiImage({ workspaceId: "w" }, { prompt: "x", width: 512, height: 512 })).toEqual(["node.png"]);
    expect([await aiRoleSet("embed", "w"), await aiRoleSet("embed", "v")]).toEqual([true, false]);
    await expect(aiEmbed({ workspaceId: "v" }, ["x"])).rejects.toThrow("No embedding model is set.");
  });
});

describe("the models for other programs", () => {
  const signal = new AbortController().signal;
  const chat = { messages: [{ role: "user", content: "x" }], tools: [], stream: true };

  it("are all but Claude's and embedding models, with their contexts and who needs an update", async () => {
    own("box", ["mine", "shared", "nomic-embed-text"]);
    saveOwnSource({ id: "claude", label: "", kind: "anthropic", url: "" });
    expect((await aiProgramModels()).toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "mine", model: "mine", place: "own:box", from: "My box", context: 32768, old: false },
      { id: "old", model: "old", place: "v/member:9", from: "Box, in Club", context: 8192, old: true },
      { id: "shared@own:box", model: "shared", place: "own:box", from: "My box", context: 32768, old: false },
      { id: "shared@w/node:7", model: "shared", place: "w/node:7", from: "gwim, in Studio", context: 4096, old: false },
    ]);
  });

  it("answer at their own server, or over the workspace", async () => {
    own("box", ["mine", "shared"]);
    expect(await aiProgramChat("mine", chat, signal)).toEqual({ server: { url: url("box"), key: null, model: "mine" } });
    expect(await aiProgramChat("shared@own:box", chat, signal)).toMatchObject({ server: { model: "shared" } });
    expect(await aiProgramChat("shared@w/node:7", chat, signal)).toEqual({ completion });
    expect(node.aiRun).toHaveBeenCalledWith("peer7", expect.objectContaining({ kind: "tools", model: "shared", chat: { messages: chat.messages, tools: [] } }));
    // Its source is gone: another one with the same model.
    expect(await aiProgramChat("shared@own:sold", chat, signal)).toBeTruthy();
  });

  it("say why there is no answer", async () => {
    await expect(aiProgramChat("nothing", chat, signal)).rejects.toThrow("No AI source offers nothing now.");
    await expect(aiProgramChat("old", chat, signal)).rejects.toThrow("Box, in Club, needs a newer MakeWork before other programs can use its models.");
    await expect(aiProgramChat("shared", { messages: [] }, signal)).rejects.toThrow(/no messages/);
    setAiEnabled(false);
    await expect(aiProgramModels()).rejects.toThrow(/off on this device/);
  });
});
