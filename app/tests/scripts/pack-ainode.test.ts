import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS script without types
import { runtimeOf, targets } from "../../scripts/pack-ainode.mjs";

describe("pack-ainode", () => {
  it("takes Node.js's archive for each system", () => {
    expect(runtimeOf("v24.1.0", "linux", "x64")).toMatchObject({ file: "node-v24.1.0-linux-x64.tar.xz", program: "node-v24.1.0-linux-x64/bin/node" });
    expect(runtimeOf("v24.1.0", "darwin", "arm64").file).toBe("node-v24.1.0-darwin-arm64.tar.gz");
    expect(runtimeOf("v24.1.0", "win", "x64")).toMatchObject({ file: "node-v24.1.0-win-x64.zip", program: "node-v24.1.0-win-x64/node.exe" });
    expect(targets).toContain("win-x64");
  });
});
