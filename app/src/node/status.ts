// <data>/status.json, what the running node last reported. It is written only when something in it changed, since
// the data can be on a hard drive that would otherwise never be quiet.
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { statusRewriteMs } from "../../electron/nodeStatus.js";

const statusFile = (dir: string) => join(dir, "status.json");

export function readStatus<T>(dir: string): Promise<T | null> {
  return readFile(statusFile(dir), "utf8").then((text) => JSON.parse(text) as T, () => null);
}

export class StatusFile {
  private written = "";
  private writtenAt = 0;
  private closed = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  write(status: { at: number }): Promise<void> {
    return (this.writing = this.writing.then(() => this.writeChanged(status)));
  }

  // Removes the file, so a stopped node never looks like a running one.
  async close(): Promise<void> {
    this.closed = true;
    await this.writing;
    await rm(statusFile(this.dir), { force: true }).catch(() => {});
  }

  // Transfers going on now change all the time, so they go along with the next write and don't cause one.
  private async writeChanged(status: { at: number }): Promise<void> {
    const content = JSON.stringify({ ...status, at: 0, sync: null, uploads: null });
    if (this.closed || (content === this.written && status.at - this.writtenAt < statusRewriteMs)) return;
    try {
      await writeFile(statusFile(this.dir), JSON.stringify(status, null, 2));
      this.written = content;
      this.writtenAt = status.at;
    } catch {
      // Tried again at the next report.
    }
  }
}
