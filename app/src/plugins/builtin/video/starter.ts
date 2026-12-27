// A short clip to start from: an evening landscape that slowly comes closer, and a title over it.
import { makeCanvas } from "../canvas/makeCanvas";
import type { VideoData } from "./data";
import { plainLook, plainTitle, type Look, type Region } from "./model";

const [width, height] = [1920, 1080];
const seconds = 6;
const skies = [["#1b1f4b", "#b4487a", "#ffb56b"], ["#0b2b40", "#2f7f86", "#f6d28b"], ["#241a3a", "#6a4c93", "#ff9f80"]];

function landscape(): Promise<Blob> {
  const [top, middle, low] = skies[Math.floor(Math.random() * skies.length)]!;
  const canvas = makeCanvas(width, height);
  const c = canvas.getContext("2d")!;
  const sky = c.createLinearGradient(0, 0, 0, height * 0.75);
  sky.addColorStop(0, top!);
  sky.addColorStop(0.55, middle!);
  sky.addColorStop(1, low!);
  c.fillStyle = sky;
  c.fillRect(0, 0, width, height);
  c.fillStyle = "#ffffff"; /* lint-allow: stars in the picture */
  for (let i = 0; i < 90; i++) {
    c.globalAlpha = Math.random() * 0.7;
    c.fillRect(Math.random() * width, Math.random() * height * 0.4, 2, 2);
  }
  c.globalAlpha = 1;
  const [x, y] = [width * (0.3 + Math.random() * 0.4), height * 0.56];
  const light = c.createRadialGradient(x, y, 30, x, y, 420);
  light.addColorStop(0, "rgba(255, 244, 214, 1)"); /* lint-allow: the sun in the picture */
  light.addColorStop(0.2, "rgba(255, 226, 170, 0.55)"); /* lint-allow: its glow */
  light.addColorStop(1, "rgba(255, 226, 170, 0)"); /* lint-allow: its glow */
  c.fillStyle = light;
  c.fillRect(0, 0, width, height);
  // Hills from the farthest to the nearest, each darker.
  for (const [i, base] of [0.62, 0.72, 0.84].entries()) {
    const phase = Math.random() * 6;
    c.beginPath();
    c.moveTo(0, height);
    for (let at = 0; at <= width; at += 12)
      c.lineTo(at, height * base - Math.sin(at / (330 - i * 60) + phase) * (55 - i * 8) - Math.sin(at / 140 + phase * 2) * 18);
    c.lineTo(width, height);
    c.fillStyle = `hsl(250 35% ${22 - i * 7}%)`; /* lint-allow: hills in the picture */
    c.fill();
  }
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("The picture couldn't be made."))), "image/png"));
}

const plain = { offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], steady: null };

export async function addTitledClip(video: VideoData, importFiles: (files: File[]) => Promise<number[]>): Promise<number | null> {
  const [clipId] = await importFiles([new File([await landscape()], "Evening.png", { type: "image/png" })]);
  if (clipId === undefined) return null;
  const id = await video.addTimeline({ name: "My first video", width, height, fps: 30, background: "#000000", bpm: 120, gain: 1, effects: [] });
  const [above, below] = video.tracksOf(id);
  const closer: Look = { ...plainLook, fit: "fill", keys: { scale: [{ t: 0, v: 1, ease: "smooth" }, { t: seconds, v: 1.15, ease: "smooth" }] } };
  const fades: Look = { ...plainLook, title: { ...plainTitle, text: "Your title", size: height / 9 },
    keys: { opacity: [{ t: 0, v: 0, ease: "smooth" }, { t: 0.8, v: 1, ease: "smooth" }, { t: 4.2, v: 1, ease: "smooth" }, { t: 5, v: 0, ease: "smooth" }] } };
  const regions: Omit<Region, "id">[] = [
    { ...plain, timelineId: id, trackId: below!.id, kind: "clip", clipId, start: 0, length: seconds, look: closer },
    { ...plain, timelineId: id, trackId: above!.id, kind: "title", clipId: 0, start: 0.5, length: 5, look: fades },
  ];
  await video.editRegions("Add a clip and a title", "add", { added: regions });
  return id;
}
