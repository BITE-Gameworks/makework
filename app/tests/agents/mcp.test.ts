import { describe, expect, it } from "vitest";
import { argsSchema, messagesOf, parseServers, resultOf, toolSkillName } from "../../src/agents/mcp";
import { declares } from "../../src/core/botCommands";

describe("MCP servers for agents", () => {
  it("keeps valid servers once, with clean names", () => {
    const servers = parseServers(JSON.stringify([
      { name: "Git Hub!", url: " https://x/mcp ", credential: 3 },
      { name: "git-hub", url: "https://y" },
      { name: "files", command: "npx -y fs", credential: 2, keyEnv: "KEY" },
      { name: "empty" },
    ]));
    expect(servers).toEqual([
      { name: "git-hub", url: "https://x/mcp", credential: 3 },
      { name: "files", command: "npx -y fs", credential: 2, keyEnv: "KEY" },
    ]);
    expect(parseServers("not json")).toEqual([]);
  });

  it("reads answers sent as JSON or as server-sent events", () => {
    expect(messagesOf("application/json", '{"jsonrpc":"2.0","id":1,"result":{}}')).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
    const events = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":2,\ndata: "result":{"ok":true}}\n\n';
    expect(messagesOf("text/event-stream", events).map((m) => m.id)).toEqual([undefined, 2]);
  });

  it("makes a tool's input schema strict for the model", () => {
    expect(argsSchema({ $schema: "x", type: "object", properties: { q: { type: "string" } }, required: ["q"] }))
      .toEqual({ type: "object", properties: { q: { type: "string" } }, required: ["q"], additionalProperties: false });
    expect(argsSchema(undefined)).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });

  it("names tools by server and tool", () => {
    expect(toolSkillName("git-hub", "search.issues")).toBe("mcp_git_hub_search_issues");
  });

  it("turns results into text marked as data, and errors into failures", () => {
    const result = resultOf({ content: [{ type: "text", text: "hi" }, { type: "image", data: "AAA", mimeType: "image/png" }] }, true);
    expect(result).toEqual({ text: expect.stringContaining("hi"), images: ["data:image/png;base64,AAA"] });
    expect(resultOf({ content: [{ type: "image", data: "AAA" }] }, false)).toContain("[a picture]");
    expect(() => resultOf({ content: [{ type: "text", text: "no" }], isError: true }, false)).toThrow("no");
  });

  it("matches a permission family", () => {
    expect(declares(["web", "mcp:*"], "mcp:files")).toBe(true);
    expect(declares(["web", "mcp:*"], "mcp:")).toBe(false);
    expect(declares(["web"], "mcp:files")).toBe(false);
  });
});
