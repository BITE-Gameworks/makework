import { describe, expect, it } from "vitest";
import { splitCommand } from "../../electron/mcp.js";

describe("MCP programs", () => {
  it("splits a command line on spaces, keeping quoted parts together", () => {
    expect(splitCommand(`npx -y "@scope/server name" '' /tmp`)).toEqual(["npx", "-y", "@scope/server name", "", "/tmp"]);
    expect(splitCommand("  ")).toEqual([]);
  });
});
