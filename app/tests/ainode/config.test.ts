import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAiConfig, writeAiConfig } from "../../src/ainode/config";

describe("AI Node settings", () => {
  it("keeps every setting across a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ainode-"));
    try {
      const config = await readAiConfig(dir);
      await writeAiConfig(dir, { ...config, graphicsBudget: 6e9, idleMinutes: 0, civitaiKey: "key" });
      expect(await readAiConfig(dir)).toMatchObject({ graphicsBudget: 6e9, idleMinutes: 0, civitaiKey: "key", images: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
