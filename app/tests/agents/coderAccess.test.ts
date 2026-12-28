import { beforeEach, expect, it, vi } from "vitest";
import { coderSetup, hostCoderHere } from "../../src/agents/coderAccess";
import { ApiClient } from "../../src/api/client";
import { moveBot, noHost } from "../../src/core/botHosting";
import * as members from "../../src/core/members";
import * as workspaces from "../../src/core/workspaces";
import { MockTransport } from "../../src/mock/transport";
import { MockBackend } from "../../src/system/backend";
import { bots } from "../../src/system/bots";

const me = 7;
let api: ApiClient;
const coder = (user_id: number, host: number) => api.plugin("bots").call("create", { user_id, type: "coder", nickname: `Coder ${user_id}`, host, config: "{}" });

beforeEach(() => {
  const backend = new MockBackend({ userId: me });
  backend.load(bots);
  api = new ApiClient(new MockTransport(backend));
  vi.spyOn(workspaces, "workspaceApi").mockReturnValue(api);
  vi.spyOn(members, "myId").mockReturnValue(me);
});

it("offers a free Coder before one that runs for someone else, until someone takes it", async () => {
  await coder(100, 8);
  await coder(101, noHost);
  const setup = await coderSetup("w");
  expect(setup).toMatchObject({ kind: "free", row: { user_id: 101 } });
  await hostCoderHere("w", (setup as { row: Record<string, unknown> }).row);
  expect(await coderSetup("w")).toMatchObject({ kind: "starting" });
});

it("doesn't take a free Coder another member took a moment before", async () => {
  await coder(101, noHost);
  const [row] = await api.plugin("bots").read("bots_bots");
  await moveBot("w", row!, 8, null);
  await expect(hostCoderHere("w", row!)).rejects.toThrow(/just taken/);
  expect((await api.plugin("bots").read("bots_bots"))[0]!.host).toBe(8);
});
