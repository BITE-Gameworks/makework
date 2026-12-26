import { expect, it, vi } from "vitest";
import { serveConnector } from "../../src/agents/connector";
import type { BotContext } from "../../src/plugins/types";

const { onRequest, generate } = vi.hoisted(() => ({ onRequest: vi.fn(), generate: vi.fn() }));
vi.mock("../../src/core/desktop", () => ({
  desktop: { connector: { onRequest, stop: async () => {} } },
}));
vi.mock("../../src/agents/skills", () => ({
  skillsFor: async () => [{ name: "paint_generate", args: { picture: "string", seed: "number" }, run: generate }],
}));

it("joins a running generation and collects its result despite new MCP metadata and argument order", async () => {
  vi.useFakeTimers();
  const context = { workspaceId: "w", bot: { id: 7, config: { _temporary: true } }, leave: vi.fn() } as unknown as BotContext;
  const stop = serveConnector(context);
  try {
    const request = onRequest.mock.calls[0][0];
    const call = (args: object, progressToken: number) => request("w", "call", {
      coderId: 7, params: { name: "paint_generate", arguments: args, _meta: { progressToken } },
    });
    generate.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve("Made picture"), 190_000)));
    const first = call({ picture: "A", seed: 42 }, 1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await first).content[0].text).toContain("same arguments");
    const second = call({ seed: 42, picture: "A" }, 2);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await second).content[0].text).toContain("still working");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await call({ picture: "A", seed: 42 }, 3)).content[0].text).toBe("Made picture");
    expect(generate).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
