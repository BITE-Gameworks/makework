// The models this node offers members (docs/ai.md): sources in node.json (`ai add`), with keys that never leave this
// node. Members with "Use nodes' AI" ask it over the mesh (p2p/nodeAi.ts); each one's tokens per day are kept in
// <data>/ai-usage.json.
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AiServer } from "../core/ai/serve";
import { readConfig, type NodeAiSource } from "./config";

export { tokensPerImage, today } from "../core/ai/serve";

const saveEveryMs = 30_000;

export class NodeAi extends AiServer {
  private dirty = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly usageFile: string;

  constructor(dir: string, readSources: () => Promise<NodeAiSource[]> = async () => (await readConfig(dir)).ai?.sources ?? []) {
    super(readSources, () => void (this.dirty = true));
    this.usageFile = join(dir, "ai-usage.json");
    void readFile(this.usageFile, "utf8").then((text) => this.addUsage(JSON.parse(text) as Record<string, number>)).catch(() => {});
    this.timer = setInterval(() => void this.save(), saveEveryMs);
    this.timer.unref?.();
  }

  close(): Promise<void> {
    clearInterval(this.timer);
    return this.save();
  }

  private async save(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    await writeFile(`${this.usageFile}.tmp`, JSON.stringify(this.usageToday()), { mode: 0o600 });
    await rename(`${this.usageFile}.tmp`, this.usageFile);
  }
}
