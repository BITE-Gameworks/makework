// Frames of one video wherever they are asked for: going forward they come from one decode, so playing and export read
// each once. Asked for one time after another, never two at once.
import type { VideoSample } from "mediabunny";
import type { Video } from "./read";

interface Shown { frame: VideoSample; at: number }

// Further ahead than this it is quicker to start again from there.
const mostSkipped = 2;
// Going back, this much before is decoded with it.
const back = 0.5;
const rounding = 0.0005;

export class FrameReader {
  private run: AsyncGenerator<Shown> | null = null;
  private current: Shown | null = null;
  private next: Shown | null = null;
  private earlier: Shown[] = [];
  constructor(private readonly video: Video) {}

  // The frame showing at a time. It belongs to the reader, which closes it.
  async at(time: number): Promise<VideoSample> {
    const t = Math.min(Math.max(0, time), Math.max(0, this.video.duration - rounding));
    const kept = this.earlier.findLast((s) => s.at <= t + rounding);
    if (kept && (!this.current || t < this.current.at - rounding)) return kept.frame;
    const now = this.current;
    if (!now || t < now.at - rounding || t > now.at + mostSkipped) {
      const goingBack = !!now && t < now.at && now.at - t < back;
      await this.start(goingBack ? Math.max(0, t - back) : t);
      while (goingBack && this.next && this.next.at <= t + rounding) {
        this.earlier.push(this.current!);
        this.current = this.next;
        this.next = await this.pull();
      }
      if (goingBack) return this.current!.frame;
    }
    while (this.next && this.next.at <= t + rounding) {
      this.current?.frame.close();
      this.current = this.next;
      this.next = await this.pull();
    }
    return this.current!.frame;
  }

  private async start(time: number) {
    this.close();
    this.run = this.video.from(time);
    this.current = await this.pull();
    if (!this.current) this.current = { frame: await this.video.frameAt(time), at: time };
    this.next = await this.pull();
  }

  private async pull(): Promise<Shown | null> {
    const { value, done } = await this.run!.next();
    return done ? null : value;
  }

  close() {
    void this.run?.return(undefined);
    for (const shown of [this.current, this.next, ...this.earlier]) shown?.frame.close();
    this.run = this.current = this.next = null;
    this.earlier = [];
  }
}
