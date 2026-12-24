// Draws a timeline's picture at a moment: for the preview, for a timeline used as a clip, and for export, all the same.
import type { ChannelContext, ImageEffect } from "../../types";
import { readPicture } from "../canvas/loadImage";
import { makeCanvas } from "../canvas/makeCanvas";
import { contentUrl } from "../media/content";
import { settingKind, stackedEffect, stepOf } from "../media/image/effectStack";
import { applyLut, parseCube, type Lut } from "../media/image/lut";
import { valuesAt } from "../media/keyframes";
import { levelAt, levelPoints } from "../media/regions";
import { openVideo, type Video } from "../media/video/read";
import { FrameReader } from "../media/video/reader";
import { localTime, lookAt, regionBefore, sourceTime, type Clip, type Look, type Mask, type Region, type Steady, type Timeline, type Track } from "./model";
import { drawTitle, titleSize } from "./title";

export interface Project {
  clip(id: number): Clip | undefined;
  timeline(id: number): Timeline | undefined;
  tracksOf(timelineId: number): Track[];
  regionsOf(timelineId: number): Region[];
}

const deepest = 4;

// Every clip a timeline uses, in timelines inside it and as cameras too.
export function clipsIn(project: Project, timelineId: number, depth = 0): Clip[] {
  if (depth > deepest) return [];
  const direct = project.regionsOf(timelineId).flatMap((r) => (r.kind === "clip" ? project.clip(r.clipId) ?? [] : []));
  const all = direct.flatMap((clip) => [clip, ...(clip.made.cameras ?? []).flatMap((c) => project.clip(c.clipId) ?? []),
    ...(clip.made.timelineId ? clipsIn(project, clip.made.timelineId, depth + 1) : [])]);
  return [...new Map(all.map((clip) => [clip.id, clip])).values()];
}

const pause = () => new Promise<void>((done) => setTimeout(done));
const blendOf = (blend: string) => (blend === "normal" ? "source-over" : blend) as GlobalCompositeOperation;
const smooth = (p: number) => p * p * (3 - 2 * p);

// The files clips show, opened once each.
export class Footage {
  private readonly videos = new Map<string, Promise<Video>>();
  private readonly images = new Map<string, Promise<HTMLCanvasElement>>();
  private readonly luts = new Map<string, Promise<Lut>>();
  // `original`: the files themselves instead of their small copies.
  constructor(private readonly ctx: Pick<ChannelContext, "files" | "convert">, readonly original = false, private readonly signal?: AbortSignal) {}

  private once<T>(kept: Map<string, Promise<T>>, url: string, open: (src: string) => Promise<T>): Promise<T> {
    let found = kept.get(url);
    if (!found) {
      found = contentUrl(this.ctx.files!, url, this.signal).then(open);
      kept.set(url, found);
      found.catch(() => {});
    }
    return found;
  }
  urlOf = (clip: Clip) => (this.original ? clip.url : clip.previewUrl || clip.url);
  // Whether its file is on this device; asking for it fetches it.
  here = (clip: Clip) => !!this.ctx.files!.src(this.urlOf(clip));
  video(clip: Clip) {
    const { convert } = this.ctx;
    return this.once(this.videos, this.urlOf(clip), (src) => openVideo(src, convert && (() => convert.video(src, () => {}, this.signal))));
  }
  image(clip: Clip) {
    return this.once(this.images, clip.url, async (src) => readPicture(new File([await (await fetch(src)).blob()], clip.name, { type: clip.mime })));
  }
  lut(url: string) {
    return this.once(this.luts, url, async (src) => parseCube(await (await fetch(src)).text()));
  }
  close() {
    for (const video of this.videos.values()) void video.then((v) => v.close(), () => {});
    this.videos.clear();
  }
}

interface Picture { source: HTMLCanvasElement; w: number; h: number }
// How a transition shows a region: how much of it, moved, enlarged, blurred, or cut off by a shape.
interface Entrance { alpha: number; x: number; y: number; scale: number; blur: number; clip: ((c: CanvasRenderingContext2D) => void) | null }
const plain: Entrance = { alpha: 1, x: 0, y: 0, scale: 1, blur: 0, clip: null };

export class Compositor {
  private readonly readers = new Map<string, { reader: FrameReader; video: Video; used: number }>();
  private readonly canvases = new Map<string, HTMLCanvasElement>();
  private drawing = 0;
  // `problem` hears of a clip that can't be shown, which is then left out; without it drawing fails. Clips whose files are
  // still on their way are left out too, unless the originals are used.
  constructor(private readonly project: Project, private readonly footage: Footage, private readonly effects: () => ImageEffect[], private readonly problem?: (e: unknown) => void) {}

  // Fills the canvas with the timeline at a time. One at a time: the next waits for the last.
  async draw(canvas: HTMLCanvasElement, timelineId: number, time: number) {
    this.drawing++;
    await this.timeline(canvas, timelineId, time, "", 0);
    for (const [key, { reader, used }] of this.readers) if (used !== this.drawing) {
      reader.close();
      this.readers.delete(key);
    }
  }

  close() {
    for (const { reader } of this.readers.values()) reader.close();
    this.readers.clear();
  }

  private canvas(key: string, width: number, height: number) {
    const kept = this.canvases.get(key) ?? makeCanvas(1, 1);
    this.canvases.set(key, kept);
    const [w, h] = [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))];
    if (kept.width !== w || kept.height !== h) Object.assign(kept, { width: w, height: h });
    else kept.getContext("2d")!.clearRect(0, 0, w, h);
    return kept;
  }

  private async timeline(out: HTMLCanvasElement, timelineId: number, time: number, path: string, depth: number) {
    const timeline = this.project.timeline(timelineId);
    const c = out.getContext("2d")!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, out.width, out.height);
    if (!timeline) return;
    if (!depth || timeline.background !== "transparent") {
      c.fillStyle = timeline.background === "transparent" ? "#000000" : timeline.background; /* lint-allow: drawn in the video */
      c.fillRect(0, 0, out.width, out.height);
    }
    const regions = this.project.regionsOf(timelineId);
    for (const track of [...this.project.tracksOf(timelineId)].reverse()) {
      if (track.hidden) continue;
      const showing = regions.filter((r) => r.trackId === track.id && time >= r.start - 1e-6 && time < r.start + r.length - 1e-6).sort((a, b) => a.start - b.start || a.id - b.id);
      for (const r of showing) await this.withTransition(c, timeline, regions, r, time, path, depth);
    }
  }

  private async withTransition(c: CanvasRenderingContext2D, timeline: Timeline, regions: Region[], r: Region, time: number, path: string, depth: number) {
    const { transition } = r.look;
    const p = transition && transition.length > 0 ? smooth(Math.min(1, (time - r.start) / transition.length)) : 1;
    if (!transition || p >= 1) return this.region(c, timeline, r, time, plain, path, depth);
    const before = regionBefore(regions, r);
    const { width: w, height: h } = timeline;
    const { type } = transition;
    const from = (how: Partial<Entrance> = {}) => before && this.region(c, timeline, before, time, { ...plain, ...how }, path, depth);
    const to = (how: Partial<Entrance> = {}) => this.region(c, timeline, r, time, { ...plain, ...how }, path, depth);
    const cut = (x: number, y: number, cw: number, ch: number) => (target: CanvasRenderingContext2D) => target.rect(x - w / 2, y - h / 2, cw, ch);
    switch (type) {
      case "black": case "white": {
        await (p < 0.5 ? from() : to());
        c.save();
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalAlpha = 1 - Math.abs(p * 2 - 1);
        c.fillStyle = type;
        c.fillRect(0, 0, c.canvas.width, c.canvas.height);
        return c.restore();
      }
      case "wipe-right": await from(); return to({ clip: cut(0, 0, w * p, h) });
      case "wipe-left": await from(); return to({ clip: cut(w * (1 - p), 0, w * p, h) });
      case "wipe-down": await from(); return to({ clip: cut(0, 0, w, h * p) });
      case "wipe-up": await from(); return to({ clip: cut(0, h * (1 - p), w, h * p) });
      case "push-left": await from({ x: -w * p }); return to({ x: w * (1 - p) });
      case "push-right": await from({ x: w * p }); return to({ x: -w * (1 - p) });
      case "slide-left": await from(); return to({ x: w * (1 - p) });
      case "slide-up": await from(); return to({ y: h * (1 - p) });
      case "iris": await from(); return to({ clip: (target) => target.arc(0, 0, Math.hypot(w, h) / 2 * p, 0, Math.PI * 2) });
      case "zoom": await from({ scale: 1 + p }); return to({ alpha: p, scale: 0.5 + p / 2 });
      case "blur": await from({ blur: p * h / 30 }); return to({ alpha: p, blur: (1 - p) * h / 30 });
      default: await from(); return to({ alpha: p });
    }
  }

  private async region(...work: Parameters<Compositor["place"]>) {
    try {
      await this.place(...work);
    } catch (e) {
      if (!this.problem) throw e;
      this.problem(e);
    }
  }

  private async place(c: CanvasRenderingContext2D, timeline: Timeline, r: Region, time: number, how: Entrance, path: string, depth: number) {
    const u = localTime(r, time);
    const look = lookAt(r.look, u);
    // Held at the end of a transition out of it.
    const alpha = look.opacity * how.alpha * (time < r.start + r.length ? levelAt(levelPoints({ ...r, gain: 1 }), time) : 1);
    if (alpha <= 0) return;
    const scale = c.canvas.width / timeline.width;
    const key = `${path}/${r.id}`;
    const frame = Math.round(time * timeline.fps);
    if (r.kind === "adjust") return this.adjust(c, look, u, frame, alpha, key);

    const direct = r.kind === "title" && !look.mask && !look.lut && !look.effects.some((e) => e.on);
    const picture = direct ? null : await this.picture(r, look, u, timeline, scale, key, depth);
    if (!direct && !picture) return;
    if (picture) {
      await this.change(picture.source, look, u, frame);
      if (look.mask) this.maskOut(picture.source, look.mask, key);
    }
    c.save();
    c.setTransform(scale, 0, 0, scale, c.canvas.width / 2, c.canvas.height / 2);
    if (how.clip) {
      c.beginPath();
      how.clip(c);
      c.clip();
    }
    c.globalAlpha = alpha;
    c.globalCompositeOperation = blendOf(look.blend);
    if (how.blur > 0.1) c.filter = `blur(${how.blur * scale}px)`;
    c.translate(look.x + how.x, look.y + how.y);
    c.rotate((look.angle * Math.PI) / 180);
    c.scale(look.scale * how.scale * (look.flipX ? -1 : 1), look.scale * how.scale * (look.flipY ? -1 : 1));
    c.imageSmoothingQuality = "high";
    if (!picture) drawTitle(c, look.title!, timeline);
    else {
      const fit = fitScale(look, picture, timeline);
      const [w, h] = [picture.w * fit, picture.h * fit];
      const [l, t, cw, ch] = [look.cropLeft, look.cropTop, 1 - look.cropLeft - look.cropRight, 1 - look.cropTop - look.cropBottom];
      if (cw > 0 && ch > 0) {
        if (r.steady) {
          c.beginPath();
          c.rect(-w / 2 + l * w, -h / 2 + t * h, cw * w, ch * h);
          c.clip();
          steady(c, r.steady, sourceTime(r, u, this.project.clip(r.clipId)?.duration ?? 0), w);
        }
        const { width, height } = picture.source;
        c.drawImage(picture.source, l * width, t * height, cw * width, ch * height, -w / 2 + l * w, -h / 2 + t * h, cw * w, ch * h);
      }
    }
    c.restore();
  }

  // What a region shows before it is placed, on a canvas no larger than it will be seen.
  private async picture(r: Region, look: Look, u: number, timeline: Timeline, scale: number, key: string, depth: number): Promise<Picture | null> {
    if (r.kind === "title") {
      const { w, h } = titleSize(look.title!, timeline);
      const source = this.canvas(key, w * scale * look.scale, h * scale * look.scale);
      const c = source.getContext("2d")!;
      c.setTransform(source.width / w, 0, 0, source.height / h, source.width / 2, source.height / 2);
      drawTitle(c, look.title!, timeline);
      c.setTransform(1, 0, 0, 1, 0, 0);
      return { source, w, h };
    }
    let clip = this.project.clip(r.clipId);
    if (!clip || clip.kind === "audio") return null;
    let at = clip.kind === "image" ? 0 : sourceTime(r, u, clip.duration);
    if (clip.kind === "cameras") {
      const camera = clip.made.cameras?.[look.camera] ?? clip.made.cameras?.[0];
      clip = camera && this.project.clip(camera.clipId);
      if (!clip) return null;
      at -= camera!.offset;
      if (at < 0 || at > clip.duration + 1) return null;
    }
    if (clip.kind !== "timeline" && !this.footage.original && !this.footage.here(clip)) return null;
    const nested = clip.kind === "timeline" ? this.project.timeline(clip.made.timelineId ?? 0) : null;
    if (clip.kind === "timeline" && (!nested || depth >= deepest)) return null;
    const image = clip.kind === "image" ? await this.footage.image(clip) : null;
    const video = clip.kind === "video" ? await this.footage.video(clip) : null;
    // The original's size, also when its small copy is shown.
    const [w, h] = nested ? [nested.width, nested.height] : image ? [image.width, image.height] : [clip.width || video!.width, clip.height || video!.height];
    const shown = Math.min(1, fitScale(look, { w, h }, timeline) * look.scale * scale);
    const source = this.canvas(key, w * shown, h * shown);
    const c = source.getContext("2d")!;
    if (nested) await this.timeline(source, nested.id, at, key, depth + 1);
    else if (image) {
      c.imageSmoothingQuality = "high";
      c.drawImage(image, 0, 0, source.width, source.height);
    } else (await this.frame(`${key}:${clip.id}`, video!, at)).draw(c, 0, 0, source.width, source.height);
    return { source, w, h };
  }

  private frame(key: string, video: Video, at: number) {
    let kept = this.readers.get(key);
    if (kept?.video !== video) {
      kept?.reader.close();
      kept = { reader: new FrameReader(video), video, used: 0 };
      this.readers.set(key, kept);
    }
    kept.used = this.drawing;
    return kept.reader.at(at);
  }

  // Runs a look's effects on a picture's pixels.
  private async change(canvas: HTMLCanvasElement, look: Look, u: number, frame: number) {
    const all = this.effects();
    const steps = look.effects.filter((e) => e.on).flatMap((e) => {
      const effect = all.find((x) => x.label === e.type);
      if (!effect) return [];
      const values = valuesAt(e.values, e.keys, u);
      // Grain and noise move from frame to frame.
      if (settingKind(effect).parameters?.some((p) => p.key === "seed")) values.seed = Number(values.seed ?? 0) + frame;
      return [stepOf(effect, { ...e, values })];
    });
    const effect = stackedEffect(steps);
    const lut = look.lut && look.lut.amount > 0 ? await this.footage.lut(look.lut.url) : null;
    if (!effect && !lut) return;
    const c = canvas.getContext("2d")!;
    const image = c.getImageData(0, 0, canvas.width, canvas.height);
    if (effect) {
      let since = performance.now();
      for (const _ of effect.previewSteps!(image, 1)) if (performance.now() - since > 30) {
        await pause();
        since = performance.now();
      }
    }
    if (lut) applyLut(image.data, lut, look.lut!.amount);
    c.putImageData(image, 0, 0);
  }

  private async adjust(c: CanvasRenderingContext2D, look: Look, u: number, frame: number, alpha: number, key: string) {
    const copy = this.canvas(key, c.canvas.width, c.canvas.height);
    copy.getContext("2d")!.drawImage(c.canvas, 0, 0);
    await this.change(copy, look, u, frame);
    if (look.mask) this.maskOut(copy, look.mask, key);
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = alpha;
    c.globalCompositeOperation = blendOf(look.blend);
    c.drawImage(copy, 0, 0);
    c.restore();
  }

  private maskOut(canvas: HTMLCanvasElement, mask: Mask, key: string) {
    const { width: w, height: h } = canvas;
    const shape = this.canvas(`${key}:mask`, w, h);
    const c = shape.getContext("2d")!;
    c.save();
    c.fillStyle = "white";
    const blur = mask.feather * Math.min(w, h) / 4;
    if (blur > 0.3) c.filter = `blur(${blur}px)`;
    c.translate(mask.x * w, mask.y * h);
    c.rotate((mask.angle * Math.PI) / 180);
    c.beginPath();
    if (mask.shape === "ellipse") c.ellipse(0, 0, mask.w * w / 2, mask.h * h / 2, 0, 0, Math.PI * 2);
    else c.rect(-mask.w * w / 2, -mask.h * h / 2, mask.w * w, mask.h * h);
    c.fill();
    c.restore();
    const out = canvas.getContext("2d")!;
    out.save();
    out.globalCompositeOperation = mask.invert ? "destination-out" : "destination-in";
    out.drawImage(shape, 0, 0);
    out.restore();
  }
}

// How much larger than itself a picture is shown at scale 1.
export function fitScale(look: Pick<Look, "fit">, picture: { w: number; h: number }, timeline: Pick<Timeline, "width" | "height">) {
  const [x, y] = [timeline.width / picture.w, timeline.height / picture.h];
  return look.fit === "none" ? 1 : look.fit === "fill" ? Math.max(x, y) : Math.min(x, y);
}

function steady(c: CanvasRenderingContext2D, s: Steady, time: number, w: number) {
  const i = Math.min(s.moves.length / 4 - 1, Math.max(0, Math.round((time - s.from) * s.fps))) * 4;
  const size = w / s.width;
  c.scale(s.zoom, s.zoom);
  c.translate(s.moves[i]! * size, s.moves[i + 1]! * size);
  c.rotate(s.moves[i + 2]!);
  c.scale(s.moves[i + 3]!, s.moves[i + 3]!);
}
