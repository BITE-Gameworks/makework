// Videos being made (docs/ai.md, Video models). They take minutes, longer than a request may stay open, so asking for
// one gives an id to ask after; a finished one is kept for a while to be fetched.
import { randomUUID } from "node:crypto";
import type { JobProgress } from "./sdcpp";

export interface MadeVideo { type: string; data: Buffer }
export interface VideoJobView { id: string; status: "queued" | "in_progress" | "completed" | "failed"; progress: JobProgress | null; error: { message: string } | null }
interface VideoJob { view: VideoJobView; stop: AbortController; asked: number; video: MadeVideo | null }

const forgetMs = 10 * 60_000;
// Whoever asked for it is gone when nothing asks after it for this long.
const abandonedMs = 3 * 60_000;
const mostJobs = 8;

export class VideoJobs {
  private readonly jobs = new Map<string, VideoJob>();

  start(make: (signal: AbortSignal, onProgress: (progress: JobProgress) => void) => Promise<MadeVideo>, now = Date.now()): string {
    this.sweep(now);
    if (this.jobs.size >= mostJobs) throw new Error("This AI Node has enough videos waiting. Try again when one is done.");
    const id = `video_${randomUUID()}`;
    const job: VideoJob = { view: { id, status: "queued", progress: null, error: null }, stop: new AbortController(), asked: now, video: null };
    this.jobs.set(id, job);
    void make(job.stop.signal, (progress) => {
      job.view = { ...job.view, status: progress.stage === "queued" ? "queued" : "in_progress", progress };
    }).then((video) => {
      job.video = video;
      job.view = { ...job.view, status: "completed", progress: null };
    }, (e: Error) => {
      job.view = { ...job.view, status: "failed", progress: null, error: { message: e.message } };
    });
    return id;
  }

  get(id: string, now = Date.now()): VideoJobView | null {
    const job = this.jobs.get(id);
    if (job) job.asked = now;
    this.sweep(now);
    return job?.view ?? null;
  }

  video(id: string): MadeVideo | null {
    return this.jobs.get(id)?.video ?? null;
  }

  // Stops it if it is still being made, and forgets it.
  remove(id: string): void {
    this.jobs.get(id)?.stop.abort();
    this.jobs.delete(id);
  }

  sweep(now = Date.now()): void {
    for (const [id, job] of this.jobs) {
      const working = job.view.status === "queued" || job.view.status === "in_progress";
      if (now - job.asked > (working ? abandonedMs : forgetMs)) this.remove(id);
    }
  }
}
