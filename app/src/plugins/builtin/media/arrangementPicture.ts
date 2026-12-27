// A timeline as a small picture: its tracks as rows, with what is on them.
import { makeCanvas } from "../canvas/makeCanvas";
import type { Region } from "./regions";

export function arrangementPicture(tracks: { id: number; color: string }[], regions: Region[], end: number): HTMLCanvasElement | null {
  if (!tracks.length || end <= 0) return null;
  const canvas = makeCanvas(160, 90);
  const c = canvas.getContext("2d")!;
  const row = Math.min(18, canvas.height / tracks.length);
  for (const [i, track] of tracks.entries()) {
    c.fillStyle = track.color;
    for (const r of regions) if (r.trackId === track.id)
      c.fillRect((r.start / end) * canvas.width, i * row + 1, Math.max(1, (r.length / end) * canvas.width - 1), Math.max(1, row - 2));
  }
  return canvas;
}
