import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { createIdentity } from "../../src/core/identity";
import type { AiServer } from "../../src/core/ai/serve";
import type { Ledger } from "../../src/p2p/ledger";
import { userNumberOf } from "../../src/p2p/log";
import { MemberAiLink, aiSharers } from "../../src/p2p/memberAi";

async function person() {
  const identity = await createIdentity(false);
  return { user: userNumberOf(identity.id), key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey };
}
type Person = Awaited<ReturnType<typeof person>>;
type Receive = (message: unknown, peer: string) => void;

// Devices of two members whose messages reach each other as if over the mesh; each in a workspace id of its own, since
// the shared list is kept by workspace and both run here.
describe("AI Nodes members share", () => {
  let sharer: Person, asker: Person;
  let rows: Record<string, Record<string, unknown>[]>;
  let devices: Map<string, { receive: Receive; join: (peer: string) => void; leave: (peer: string) => void }>;
  let closers: (() => void)[];
  let tamper: (message: Record<string, unknown>) => Record<string, unknown>;

  beforeEach(async () => {
    [sharer, asker] = [await person(), await person()];
    rows = {
      roles_roles: [{ id: 1, everyone: true, position: 0, permissions: "" }, { id: 2, position: 1, permissions: "use_ai" }],
      roles_members: [{ id: 1, role_id: 2, user_id: asker.user }],
      workspace_settings: [{ key: "ai.sharers", value: JSON.stringify([sharer.user]) }],
    };
    devices = new Map();
    closers = [];
    tamper = (message) => message;
  });
  afterEach(() => closers.forEach((close) => close()));

  function device(name: string, me: Person, serve?: { names: () => string[]; server: AiServer }) {
    const ledger = {
      me: me.user, owner: 1, subscribe: () => () => {},
      select: (_: string, table: string, where: Record<string, unknown> = {}) => (rows[table] ?? []).filter((row) => Object.entries(where).every(([k, v]) => row[k] === v)),
    } as unknown as Ledger;
    const entry = { receive: (() => {}) as Receive, join: (_: string) => {}, leave: (_: string) => {} };
    devices.set(name, entry);
    const others = () => [...devices.keys()].filter((d) => d !== name);
    const link = new MemberAiLink("w", ledger, {
      mesh: {
        peers: others,
        channel: (_: string, receive: Receive) => {
          entry.receive = receive;
          return (message: Record<string, unknown>, peer?: string) => (peer ? [peer] : others()).forEach((to) => devices.get(to)?.receive(structuredClone(tamper(message)), name));
        },
      },
      onPeers: (join: typeof entry.join, leave: typeof entry.leave) => { Object.assign(entry, { join, leave }); return () => {}; },
    } as never, { signer: () => me, serve, self: name });
    closers.push(() => link.close());
    return link;
  }

  const server = () => {
    const run = vi.fn(async (_workspace: string, user: number) => ({ ok: true, reply: { text: `hello ${user}` } }));
    return { run, ai: { models: async () => ({ models: [{ id: "qwen", busy: 0 }], images: [{ id: "sdxl", kind: "checkpoint", busy: 1 }] }), run } as unknown as AiServer };
  };
  const chat = { kind: "chat" as const, model: "qwen", messages: [{ role: "user" as const, content: "x" }] };

  async function pair() {
    const reader = device("asker", asker);
    const { ai, run } = server();
    const [names, setNames] = createSignal(["Desk"]);
    device("sharer", sharer, { names, server: ai });
    await vi.waitFor(() => expect(aiSharers("w")).toHaveLength(1));
    return { reader, run, setNames };
  }

  it("lets members with the permission use a shared AI Node, as who they are", async () => {
    const { reader, run } = await pair();
    expect(reader.usable()).toEqual([{ peer: "sharer", user: sharer.user, names: ["Desk"] }]);
    const models = await reader.aiModels("sharer");
    expect([models.models[0].id, models.images?.[0].id]).toEqual(["qwen", "sdxl"]);
    expect(await reader.aiRun("sharer", chat)).toMatchObject({ ok: true, reply: { text: `hello ${asker.user}` } });
    expect(run).toHaveBeenCalledOnce();
  });

  it("carries another program's chat with its tools, and the model's calls back", async () => {
    const { reader, run } = await pair();
    const completion = { message: { role: "assistant", content: null, tool_calls: [{ id: "c1" }] }, finish_reason: "tool_calls", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    run.mockResolvedValueOnce({ ok: true, completion } as never);
    const tools = [{ type: "function", function: { name: "read" } }];
    const request = { kind: "tools" as const, model: "qwen", chat: { messages: [{ role: "user", content: "x" }], tools } };
    expect(await reader.aiRun("sharer", request)).toMatchObject({ ok: true, completion });
    expect(run.mock.calls[0]).toContainEqual(expect.objectContaining(request));
    expect(await reader.aiRun("sharer", { ...request, chat: { messages: [] } })).toMatchObject({ ok: false, error: expect.stringMatching(/no messages/) });
  });

  it("refuses members without the permission", async () => {
    const { reader, run } = await pair();
    rows.roles_members = [];
    expect((await reader.aiModels("sharer")).models).toEqual([]);
    expect(await reader.aiRun("sharer", chat)).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("isn't used until someone allowed the sharer", async () => {
    rows.workspace_settings = [];
    const { reader } = await pair();
    expect(reader.usable()).toEqual([]);
  });

  it("refuses a request changed on the way", async () => {
    const { reader, run } = await pair();
    tamper = (message) => ("ask" in message ? { ask: { ...(message.ask as object), body: JSON.stringify({ ...chat, model: "other" }) } } : message);
    await expect(reader.aiRun("sharer", chat)).rejects.toThrow(/signature/);
    expect(run).not.toHaveBeenCalled();
  });

  it("disappears when sharing stops or its device leaves", async () => {
    const { reader, setNames } = await pair();
    setNames([]);
    await vi.waitFor(() => expect(reader.usable()).toEqual([]));
    setNames(["Desk"]);
    await vi.waitFor(() => expect(reader.usable()).toHaveLength(1));
    devices.get("asker")!.leave("sharer");
    expect(reader.usable()).toEqual([]);
  });
});
