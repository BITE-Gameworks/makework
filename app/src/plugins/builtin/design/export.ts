// Exporting layers as files. Every format starts from an SVG written from the layer data (not the screen), so
// exports look the same at any zoom; PNG, JPG and WEBP draw that SVG onto a canvas, PDF holds a JPG of it.
import type { MadeFile } from "../../types";
import { drawSvg, encodeAnimation, extensionOf, isAnimated, saveExports, svgFile, type AnimatedFormat } from "../canvas/export";
import { animationFrames, atlasData, atlasLayout, exportBox, playOrder, spriteShift } from "./atlas";
import type { Editor } from "./editor";
import { meshMarkup, meshPieces, meshPoints } from "./mesh";
import {
  compose, identity, localTransform, svgGradient, type Change, type DesignNode, type Effect, type ExportSetting, type Paint, type Resolve, type Rigid,
} from "./model";
import { playedAnimation, poseChanges } from "./pose";
import type { RigAnimation } from "./rig";
import { dashArray, effectFilter, fillInset, fontStyle, maskShape, outlinePath, tintedSvg } from "./render";

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const num = (v: number) => String(Math.round(v * 1000) / 1000);
// Text as base64 of its UTF-8 bytes (btoa alone takes Latin-1 only).
const utf8Base64 = (text: string) => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCodePoint(byte);
  return btoa(binary);
};

export interface SvgSource {
  node(id: number): DesignNode | undefined;
  world(id: number): { origin: { x: number; y: number }; angle: number };
  children(parent: number | null): number[];
  resolve: Resolve;
  // An image layer's stored content, null when this device doesn't have it (its thumb is used then).
  image(url: string): Promise<Blob | null>;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("The file couldn't be read."));
    reader.readAsDataURL(blob);
  });
}

// One layer and everything in it as SVG, in the page's coordinates.
class SvgWriter {
  private readonly defs: string[] = [];
  private next = 0;
  // Atlases being written, so atlases showing each other stop.
  private readonly atlases = new Set<number>();

  // `bend`: mesh images drawn as their rig poses them, else as the plain picture. `hrefs`: pictures as data URLs, shared
  // by the frames of one animation so each is read once.
  constructor(private readonly ed: SvgSource, private readonly resolve: Resolve, private readonly bend = true,
    private readonly hrefs = new Map<string, Promise<string | null>>()) {}

  private href(url: string): Promise<string | null> {
    let href = this.hrefs.get(url);
    if (!href) {
      href = this.ed.image(url).then((blob) => (blob ? blobToDataUrl(blob) : null));
      this.hrefs.set(url, href);
    }
    return href;
  }

  defsText() {
    return this.defs.join("");
  }

  private id(prefix: string) {
    return `${prefix}${++this.next}`;
  }

  private paint(color: string, ref: number | null | undefined, opacity: number, kind: "fill" | "stroke") {
    const value = this.resolve({ color, ref });
    return `${kind}="${value}"${opacity < 1 ? ` ${kind}-opacity="${num(opacity)}"` : ""}`;
  }

  // A fill in the layer's own w x h box: its color, or its gradient added to the defs.
  private fill(f: Paint, n: DesignNode) {
    if (!f.gradient) return this.paint(f.color, f.ref, f.opacity, "fill");
    const id = this.id("grad");
    this.defs.push(svgGradient(f.gradient, id, n.width, n.height, f.opacity));
    return `fill="url(#${id})"`;
  }

  private filter(effects: Effect[]): string {
    const id = this.id("fx");
    const filter = effectFilter(effects, this.resolve, id);
    if (!filter) return "";
    this.defs.push(filter);
    return ` filter="url(#${id})"`;
  }

  private text(n: DesignNode): string {
    const t = n.props.textStyle;
    const style = fontStyle(t);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `${t.italic ? "italic " : ""}${t.weight} ${t.size}px ${style["font-family"]}`;
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${t.letterSpacing}px`;
    const m = ctx.measureText("Hg");
    const ascent = m.fontBoundingBoxAscent;
    const natural = ascent + m.fontBoundingBoxDescent;
    const lineHeight = t.lineHeight > 0 ? t.lineHeight * t.size : natural;
    // Wrapped the way the box wraps it: by words at the width, unless it grows sideways.
    const lines: string[] = [];
    for (const paragraph of n.props.text.split("\n")) {
      if (n.props.sizing === "width") {
        lines.push(paragraph);
        continue;
      }
      let line = "";
      for (const word of paragraph.split(/(?<=\s)/)) {
        if (line && ctx.measureText(line + word).width > n.width + 0.5) {
          lines.push(line.trimEnd());
          line = word;
        } else line += word;
      }
      lines.push(line);
    }
    const total = lines.length * lineHeight;
    const free = n.props.sizing === "fixed" ? n.height - total : 0;
    const top = { top: 0, middle: free / 2, bottom: free }[t.verticalAlign];
    const x = { left: 0, center: n.width / 2, right: n.width }[t.align];
    const anchor = { left: "start", center: "middle", right: "end" }[t.align];
    const fill = n.props.fills.find((f) => f.visible);
    const stroke = n.props.strokes.find((s) => s.visible && s.width > 0);
    const attrs = [
      `font-family="${esc(`${t.family}, sans-serif`)}"`, `font-size="${num(t.size)}"`, `font-weight="${t.weight}"`,
      t.italic ? `font-style="italic"` : "",
      t.underline || t.strike ? `text-decoration="${[t.underline && "underline", t.strike && "line-through"].filter(Boolean).join(" ")}"` : "", t.letterSpacing ? `letter-spacing="${num(t.letterSpacing)}"` : "",
      `text-anchor="${anchor}"`, `xml:space="preserve"`,
      fill ? this.fill(fill, n) : `fill="none"`,
      stroke ? `${this.paint(stroke.color, stroke.ref, stroke.opacity, "stroke")} stroke-width="${num(stroke.width)}" paint-order="stroke"` : "",
    ].filter(Boolean).join(" ");
    const spans = lines.map((line, i) =>
      `<tspan x="${num(x)}" y="${num(top + i * lineHeight + (lineHeight - natural) / 2 + ascent)}">${esc(line)}</tspan>`);
    return `<text ${attrs}>${spans.join("")}</text>`;
  }

  async node(id: number, transform: string): Promise<string> {
    const n = this.ed.node(id);
    if (!n?.props.visible) return "";
    const p = n.props;
    const out: string[] = [];
    const outline = outlinePath(n, 0);
    // Fills listed top first are drawn bottom first.
    const inset = fillInset(n);
    const filled = inset > 0 ? outlinePath(n, -inset) : outline;
    if (n.kind !== "text" && n.kind !== "line" && n.kind !== "group")
      for (const f of [...p.fills].reverse().filter((f) => f.visible))
        out.push(`<path d="${filled}" ${this.fill(f, n)}/>`);
    let clip = "";
    if (n.kind === "image" || n.kind === "svg" || (n.kind === "frame" && p.clip)) {
      const cid = this.id("clip");
      this.defs.push(`<clipPath id="${cid}"><path d="${outline}"/></clipPath>`);
      clip = ` clip-path="url(#${cid})"`;
    }
    if (n.kind === "image" && n.url) {
      const href = (await this.href(n.url)) ?? n.thumb;
      const points = p.mesh && this.bend ? meshPoints({
        node: (k) => (k === null ? undefined : this.ed.node(k)), world: (k) => (k === null ? identity : this.ed.world(k)),
      }, id) : null;
      if (href && points && p.mesh) out.push(meshMarkup(meshPieces(p.mesh, points, n.width, n.height), esc(href), n.width, n.height, this.id("mesh")));
      else if (href) out.push(`<image href="${href}" width="${num(n.width)}" height="${num(n.height)}" preserveAspectRatio="xMidYMid slice"${clip}/>`);
    }
    if (n.kind === "svg" && p.svg)
      out.push(`<image href="data:image/svg+xml;base64,${utf8Base64(tintedSvg(n, this.ed.resolve))}" width="${num(n.width)}" height="${num(n.height)}"${clip}/>`);
    if (n.kind === "text") out.push(this.text(n));
    if (n.kind === "frame" && p.atlas && !this.atlases.has(id)) {
      this.atlases.add(id);
      const sprites: string[] = [];
      for (const sprite of atlasLayout(this.ed, id)?.sprites ?? []) {
        const shift = spriteShift(this.ed, sprite);
        const t = this.ed.world(sprite.id);
        sprites.push(await this.node(sprite.id, `translate(${num(shift.x + t.origin.x)} ${num(shift.y + t.origin.y)}) rotate(${num(t.angle)})`));
      }
      this.atlases.delete(id);
      out.push(`<g${clip}>${sprites.join("")}</g>`);
    }
    if (n.kind === "frame" || n.kind === "group") {
      // Layers above a mask are drawn inside its clip, up to the next mask.
      const kids: string[] = [];
      let run: string[] = [];
      let masked = "";
      const endRun = () => {
        kids.push(masked ? `<g${masked}>${run.join("")}</g>` : run.join(""));
        run = [];
      };
      for (const c of this.ed.children(id)) {
        const k = this.ed.node(c)!;
        if (k.props.mask && k.props.visible) {
          endRun();
          const mid = this.id("mask");
          const shape = maskShape(k);
          this.defs.push(`<clipPath id="${mid}"><path d="${shape.d}" transform="${shape.transform}"/></clipPath>`);
          masked = ` clip-path="url(#${mid})"`;
          continue;
        }
        run.push(await this.node(c, `translate(${num(k.x + k.width / 2)} ${num(k.y + k.height / 2)}) rotate(${num(k.rotation)}) translate(${num(-k.width / 2)} ${num(-k.height / 2)})`));
      }
      endRun();
      out.push(`<g${clip}>${kids.join("")}</g>`);
    }
    if (n.kind !== "text" && n.kind !== "group")
      for (const s of [...p.strokes].reverse().filter((s) => s.visible && s.width > 0)) {
        const offset = n.kind === "line" || s.align === "center" ? 0 : s.align === "inside" ? -s.width / 2 : s.width / 2;
        const dash = dashArray(s);
        out.push(`<path d="${outlinePath(n, offset)}" fill="none" ${this.paint(s.color, s.ref, s.opacity, "stroke")} stroke-width="${num(s.width)}"`
          + `${dash ? ` stroke-dasharray="${dash}"` : ""}${s.cap && s.cap !== "butt" ? ` stroke-linecap="${s.cap}"` : ""}/>`);
      }
    const opacity = p.opacity < 1 ? ` opacity="${num(p.opacity)}"` : "";
    return `<g transform="${transform}"${opacity}${this.filter(p.effects)}>${out.join("")}</g>`;
  }

  // The layer alone, on a canvas the size of its box on the page plus room for strokes and shadows. `offset`: where
  // the layer's own top left is on it, when it isn't turned.
  async document(id: number): Promise<{ svg: string; width: number; height: number; offset: { x: number; y: number } }> {
    const t = this.ed.world(id);
    const box = exportBox(this.ed, id);
    const left = box.left;
    const top = box.top;
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const body = await this.node(id, `translate(${num(t.origin.x)} ${num(t.origin.y)}) rotate(${num(t.angle)})`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="${num(left)} ${num(top)} ${num(width)} ${num(height)}">` +
      `<defs>${this.defs.join("")}</defs>${body}</svg>`;
    return { svg, width, height, offset: { x: t.origin.x - left, y: t.origin.y - top } };
  }
}

export const exportSvg = (ed: SvgSource, id: number, hrefs?: Map<string, Promise<string | null>>) =>
  new SvgWriter(ed, ed.resolve, true, hrefs).document(id);

// One layer alone in its own unturned box (w x h), as a part of a rig for another program to place and bend.
export async function partSvg(ed: SvgSource, id: number): Promise<{ svg: string; width: number; height: number }> {
  const n = ed.node(id)!;
  const writer = new SvgWriter(ed, ed.resolve, false);
  const body = await writer.node(id, "translate(0 0)");
  const [width, height] = [Math.max(1, n.width), Math.max(1, n.height)];
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}"><defs>${writer.defsText()}</defs>${body}</svg>`, width, height };
}

export interface AnimationPixels {
  width: number;
  height: number;
  frames: Uint8ClampedArray[];
  delay: number;
  loop: boolean;
}

// A layer's animation as pixels `scale` times its size, every frame on a canvas the size of the largest, centered.
export async function animationPixels(ed: SvgSource, id: number, scale: number): Promise<AnimationPixels | null> {
  const a = ed.node(id)?.props.animation;
  const rects = animationFrames(ed, id);
  if (!a || rects.length === 0) return null;
  const { svg, offset } = await exportSvg(ed, id);
  const sheet = await drawSvg(svg, scale);
  const width = Math.max(1, Math.round(Math.max(...rects.map((r) => r.width)) * scale));
  const height = Math.max(1, Math.round(Math.max(...rects.map((r) => r.height)) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const frames = rects.map((r) => {
    const w = r.width * scale;
    const h = r.height * scale;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(sheet, (r.x + offset.x) * scale, (r.y + offset.y) * scale, w, h, Math.round((width - w) / 2), Math.round((height - h) / 2), w, h);
    return ctx.getImageData(0, 0, width, height).data;
  });
  const order = playOrder(frames.length, a.playback);
  return { width, height, frames: order.map((i) => frames[i]), delay: 1000 / Math.max(0.1, a.fps), loop: a.playback !== "once" };
}

// The document with changes over its layers (a rig's pose).
export function withChanges(base: SvgSource, changes: Map<number, Change>): SvgSource {
  const node = (id: number) => {
    const n = base.node(id);
    const c = changes.get(id);
    return n && c ? { ...n, ...c } : n;
  };
  const world = (id: number | null): Rigid => {
    const n = id === null ? undefined : node(id);
    return n ? compose(world(n.parentId), localTransform(n)) : identity;
  };
  return { ...base, node, world };
}

// A rigged frame playing one of its animations as pixels `scale` times its size, a frame every 1 / fps seconds.
export async function rigAnimationPixels(ed: SvgSource, id: number, scale: number, animation?: string | null,
  params: Record<string, number> = {}): Promise<AnimationPixels | null> {
  const rig = ed.node(id)?.props.rig;
  const a = rig?.animations?.find((x) => x.id === animation || x.name === animation) ?? playedAnimation(rig) ?? rig?.animations?.[0];
  if (!rig || !a) return null;
  const look = {
    node: (k: number | null) => (k === null ? undefined : ed.node(k)), children: ed.children,
    world: (k: number | null) => (k === null ? identity : ed.world(k)),
  };
  const canvases: HTMLCanvasElement[] = [];
  const hrefs = new Map<string, Promise<string | null>>();
  for (const time of rigFrameTimes(a)) {
    const { svg } = await exportSvg(withChanges(ed, poseChanges(look, id, { animation: a.id, time, params })), id, hrefs);
    canvases.push(await drawSvg(svg, scale));
  }
  const width = Math.max(...canvases.map((c) => c.width));
  const height = Math.max(...canvases.map((c) => c.height));
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d", { willReadFrequently: true })!;
  const frames = canvases.map((c) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(c, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  });
  return { width, height, frames, delay: 1000 / a.fps, loop: a.loop };
}

// The moments of a rig animation frames are drawn at: every 1 / fps seconds, the end too unless it loops.
export function rigFrameTimes(a: RigAnimation): number[] {
  const count = Math.max(1, Math.round(a.length * a.fps));
  return Array.from({ length: a.loop ? count : count + 1 }, (_, i) => Math.min(a.length, i / a.fps));
}

async function animatedFile(ed: SvgSource, id: number, setting: ExportSetting & { format: AnimatedFormat }, name: string) {
  const pixels = ed.node(id)?.props.rig?.animations?.length
    ? await rigAnimationPixels(ed, id, setting.scale, setting.animation)
    : await animationPixels(ed, id, setting.scale);
  if (!pixels) return null;
  const suffix = setting.suffix || (setting.scale !== 1 ? `@${setting.scale}x` : "");
  return { name: `${name}${suffix}.${extensionOf(setting.format)}`, blob: await encodeAnimation(setting.format, pixels) };
}

export async function exportFile(ed: SvgSource, id: number, setting: ExportSetting): Promise<{ name: string; blob: Blob }> {
  const n = ed.node(id);
  if (!n) throw new Error(`Layer ${id} no longer exists.`);
  const name = n.name || "Layer";
  if (isAnimated(setting.format)) {
    const file = await animatedFile(ed, id, { ...setting, format: setting.format }, name);
    if (file) return file;
  }
  const { svg, width, height } = await exportSvg(ed, id);
  return svgFile(svg, width, height, name, setting);
}

// An atlas's sprite places for each of its image exports, named like the image.
export function atlasFiles(ed: SvgSource, id: number, images: { name: string; setting: ExportSetting }[]): { name: string; blob: Blob }[] {
  const layout = atlasLayout(ed, id);
  if (!layout) return [];
  return images.filter((image) => ["png", "jpg", "webp"].includes(image.setting.format)).map((image) => ({
    name: `${image.name.slice(0, image.name.lastIndexOf("."))}.json`,
    blob: new Blob([atlasData(layout, (s) => ed.node(s)?.name || "Layer", image.name, image.setting.scale)], { type: "application/json" }),
  }));
}

// A layer as a picture; `how` is the export setting as JSON, "" for a PNG.
export async function pictureFile(ed: SvgSource, id: number, how: string): Promise<File> {
  const { name, blob } = await exportFile(ed, id, { format: "png", scale: 1, suffix: "", ...JSON.parse(how || "{}") as Partial<ExportSetting> });
  return new File([blob], name, { type: blob.type });
}

// Pictures of the layers to send to another channel: each with its export settings that make a picture, else as a PNG.
export async function pictureFiles(ed: SvgSource, ids: number[], channelId: number): Promise<MadeFile[]> {
  const files: MadeFile[] = [];
  for (const id of ids) {
    const settings = (ed.node(id)?.props.exports ?? []).filter((s) => s.format !== "svg" && s.format !== "pdf");
    for (const setting of settings.length ? settings : [{ format: "png" as const, scale: 1, suffix: "" }]) {
      const { format, scale, suffix, animation } = setting as ExportSetting;
      const how = JSON.stringify({ format, scale, suffix, animation });
      files.push({ file: await pictureFile(ed, id, how), from: { channelId, itemId: id, how } });
    }
  }
  return files;
}

// Exports each layer with each of its settings: one file is saved as it is, several go into one .zip.
export async function exportLayers(ed: Editor, ids: number[]): Promise<void> {
  const files: { name: string; blob: Blob }[] = [];
  for (const id of ids) {
    const images: { name: string; setting: ExportSetting }[] = [];
    for (const setting of ed.node(id)?.props.exports ?? []) {
      const file = await exportFile(ed, id, setting);
      files.push(file);
      images.push({ name: file.name, setting });
    }
    files.push(...atlasFiles(ed, id, images));
  }
  await saveExports(files, ids.length === 1 ? ed.node(ids[0])?.name || "Export" : "Export");
}
