// What the AI Node works on (docs/ai.md, What it is doing): for whom, with which model, on which card and how far it
// is, and what it did last. Kept in memory only, without prompts.
import { randomUUID } from "node:crypto";
import type { JobProgress } from "./sdcpp";

export type ActivityKind = "text" | "embeddings" | "image" | "upscale" | "layers" | "video" | "audio";
// `who`: the member it is for where the asking device says so, else that device's name. `seconds`: how long it has
// worked, or waited before it could; for finished work, how long it took.
export interface ActivityView {
  id: string; kind: ActivityKind; model: string; who: string; state: "waiting" | "working" | "done" | "failed" | "stopped";
  stage: string; share: number | null; card: string | null; seconds: number;
}
interface Task extends Omit<ActivityView, "seconds"> { since: number; ended: number | null; stop: AbortController }

const mostRecent = 10;
export const stoppedMessage = "Stopped on the AI Node.";

export interface ActivityTask {
  // Aborted when someone stops it here.
  signal: AbortSignal;
  progress(progress: JobProgress): void;
  end(state: "done" | "failed" | "stopped"): void;
}

export class Activity {
  private readonly tasks = new Map<string, Task>();

  start(kind: ActivityKind, model: string, who: string): ActivityTask {
    const task: Task = { id: randomUUID(), kind, model, who, state: "waiting", stage: "queued", share: null, card: null, since: Date.now(), ended: null, stop: new AbortController() };
    this.tasks.set(task.id, task);
    return {
      signal: task.stop.signal,
      progress: ({ stage, share, card }) => {
        if (task.ended !== null) return;
        const state = stage === "queued" ? "waiting" : "working";
        if (state !== task.state) task.since = Date.now();
        Object.assign(task, { state, stage, share, card: card ?? task.card });
      },
      end: (state) => {
        if (task.ended !== null) return;
        Object.assign(task, { state: task.stop.signal.aborted ? "stopped" : state, ended: Date.now() });
        // Texts are turned into embeddings by the hundred.
        if (kind === "embeddings") this.tasks.delete(task.id);
        const finished = [...this.tasks.values()].filter((t) => t.ended !== null).toSorted((a, b) => b.ended! - a.ended!);
        for (const old of finished.slice(mostRecent)) this.tasks.delete(old.id);
      },
    };
  }

  // Runs `work`, stopped with `signal` or from here.
  async run<T>(kind: ActivityKind, model: string, who: string, signal: AbortSignal, work: (signal: AbortSignal, onProgress: (progress: JobProgress) => void) => Promise<T>,
    onProgress?: (progress: JobProgress) => void): Promise<T> {
    const task = this.start(kind, model, who);
    try {
      const made = await work(AbortSignal.any([signal, task.signal]), (progress) => {
        task.progress(progress);
        onProgress?.(progress);
      });
      task.end("done");
      return made;
    } catch (e) {
      task.end(signal.aborted ? "stopped" : "failed");
      throw task.signal.aborted ? new Error(stoppedMessage) : e;
    }
  }

  stop(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task || task.ended !== null) return false;
    task.stop.abort();
    return true;
  }

  // Running work first, in the order it was asked for, then what ended last.
  list(now = Date.now()): ActivityView[] {
    const view = ({ since, ended, stop: _stop, ...task }: Task): ActivityView => ({ ...task, seconds: Math.max(0, Math.round(((ended ?? now) - since) / 1000)) });
    const all = [...this.tasks.values()];
    return [...all.filter((t) => t.ended === null), ...all.filter((t) => t.ended !== null).toSorted((a, b) => b.ended! - a.ended!)].map(view);
  }
}
