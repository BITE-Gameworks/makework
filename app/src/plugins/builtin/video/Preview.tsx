// The timeline's picture at the cursor, with handles on the picked region.
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import { makeCanvas } from "../canvas/makeCanvas";
import { FrameReader } from "../media/video/reader";
import { openVideo, type Video } from "../media/video/read";
import type { Compositor, Project } from "./compositor";
import { fitScale } from "./compositor";
import { naturalSize, withValue } from "./editing";
import type { LookEdit } from "./look";
import { lookAt, localTime, movingIn, type Look, type Region, type Timeline } from "./model";

const qualities = [{ value: 1, label: "Full" }, { value: 0.5, label: "Half" }, { value: 0.25, label: "Quarter" }];
const cornerSigns = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
const snapPixels = 6;

export interface PreviewControls {
  // What is shown now, null before the first picture.
  frame(): HTMLCanvasElement | null;
  fullscreen(): void;
  // Plays the span out of a video made of it, until something in it changes.
  useRendered(video: Blob, from: number, to: number): Promise<void>;
}

export default function Preview(props: {
  project: Project; compositor: Compositor; timeline: Timeline; cursor: number; end: number; playing: boolean;
  // Changes when the picture may have, and whether the files it shows are here.
  signature: string; ready: string;
  edit: LookEdit; masking: boolean;
  controls(controls: PreviewControls): void;
  onDrawn(canvas: HTMLCanvasElement): void;
  onPick(time: number, point: { x: number; y: number }): void;
  onError(e: unknown): void;
}) {
  let stage!: HTMLDivElement;
  let shown!: HTMLCanvasElement;
  const back = makeCanvas(1, 1);
  const [room, setRoom] = createSignal({ w: 0, h: 0 });
  const [quality, setQuality] = createSignal(1);
  const [rendered, setRendered] = createSignal<{ from: number; to: number; signature: string; video: Video; reader: FrameReader } | null>(null);
  let drawn = false;
  let gone = false;

  onMount(() => {
    const observer = new ResizeObserver(() => setRoom({ w: stage.clientWidth, h: stage.clientHeight }));
    observer.observe(stage);
    onCleanup(() => observer.disconnect());
  });
  // Pixels of the page for one of the timeline.
  const scale = createMemo(() => Math.max(0.01, Math.min(room().w / props.timeline.width, room().h / props.timeline.height)));
  const size = createMemo(() => {
    const share = Math.min(1, scale() * devicePixelRatio) * quality();
    return { w: Math.max(2, Math.round(props.timeline.width * share)), h: Math.max(2, Math.round(props.timeline.height * share)) };
  }, undefined, { equals: (a, b) => a.w === b.w && a.h === b.h });

  const frameTime = () => {
    const { fps } = props.timeline;
    const last = Math.max(0, Math.round(props.end * fps) - 1);
    return Math.min(last, Math.floor(props.cursor * fps + 1e-4)) / fps;
  };
  let busy = false;
  let again = false;
  async function draw() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        const { w, h } = size();
        if (back.width !== w || back.height !== h) Object.assign(back, { width: w, height: h });
        const time = frameTime();
        const made = rendered();
        if (made && made.signature === props.signature && time >= made.from && time < made.to) (await made.reader.at(time - made.from)).draw(back.getContext("2d")!, 0, 0, w, h);
        else await props.compositor.draw(back, props.timeline.id, time);
        if (gone) return;
        if (shown.width !== w || shown.height !== h) Object.assign(shown, { width: w, height: h });
        shown.getContext("2d")!.drawImage(back, 0, 0);
        drawn = true;
        props.onDrawn(shown);
      } while (again);
    } catch (e) {
      if (!gone) props.onError(e);
    } finally {
      busy = false;
    }
  }
  createEffect(on([frameTime, size, () => props.signature, () => props.ready, rendered], () => { if (room().w) void untrack(draw); }));
  const forget = () => { const made = rendered(); made?.reader.close(); made?.video.close(); };
  onCleanup(() => { gone = true; forget(); });

  const fullscreen = () => void (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()).catch(props.onError);
  props.controls({
    frame: () => (drawn ? shown : null), fullscreen,
    async useRendered(blob, from, to) {
      const { signature } = props;
      const video = await openVideo(blob);
      forget();
      setRendered({ from, to, signature, video, reader: new FrameReader(video) });
    },
  });

  // The picked region while the cursor is in it.
  const held = createMemo(() => {
    const [r, more] = props.edit.regions();
    if (!r || more || props.playing || !props.edit.canEdit() || props.cursor < r.start || props.cursor >= r.start + r.length || movingIn(r, props.cursor) || (r.kind === "adjust" && !props.masking)) return null;
    const natural = naturalSize(props.project, r, props.timeline);
    if (!natural) return null;
    const look = lookAt(r.look, localTime(r, props.cursor));
    const fit = r.kind === "adjust" ? 1 : fitScale(look, natural, props.timeline);
    return { r, look, w: natural.w * fit, h: natural.h * fit };
  });
  const placed = (look: Look, r: Region) => (r.kind === "adjust" ? { ...look, x: 0, y: 0, scale: 1, angle: 0, flipX: false, flipY: false } : look);

  // Follows a drag; `change` gives values for how far the pointer has gone, in the timeline's pixels.
  function drag(e: PointerEvent, label: string, change: (move: { dx: number; dy: number }, at: { x: number; y: number }, m: PointerEvent) => Record<string, number>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const middle = shown.getBoundingClientRect();
    const [x0, y0] = [e.clientX, e.clientY];
    let last: Record<string, number> | null = null;
    const apply = (values: Record<string, number>) => (look: Look, u: number) => Object.entries(values).reduce((l, [name, value]) => withValue(l, name, value, u), look);
    const move = (m: PointerEvent) => {
      if (!last && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
      last = change({ dx: (m.clientX - x0) / scale(), dy: (m.clientY - y0) / scale() },
        { x: (m.clientX - middle.left - middle.width / 2) / scale(), y: (m.clientY - middle.top - middle.height / 2) / scale() }, m);
      props.edit.show(apply(last));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (last) props.edit.set(apply(last), label);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  const near = (v: number) => (Math.abs(v) < snapPixels / scale() ? 0 : v);
  const whole = (v: number) => Math.round(v * 100) / 100;

  const moveRegion = (e: PointerEvent, look: Look) => {
    const { x, y } = look;
    drag(e, "Move", ({ dx, dy }, _, m) => ({ x: whole(m.altKey ? x + dx : near(x + dx)), y: whole(m.altKey ? y + dy : near(y + dy)) }));
  };
  const scaleRegion = (e: PointerEvent, look: Look) => {
    const { x, y, scale: before } = look;
    const box = shown.getBoundingClientRect();
    const from = Math.max(4, Math.hypot((e.clientX - box.left - box.width / 2) / scale() - x, (e.clientY - box.top - box.height / 2) / scale() - y));
    drag(e, "Scale", (_, at) => ({ scale: Math.max(0.01, Math.round((before * Math.hypot(at.x - x, at.y - y) / from) * 1000) / 1000) }));
  };
  const turnRegion = (e: PointerEvent, look: Look) => {
    const { x, y } = look;
    drag(e, "Rotate", (_, at, m) => {
      const angle = (Math.atan2(at.y - y, at.x - x) * 180) / Math.PI + 90;
      const turned = m.shiftKey ? Math.round(angle / 15) * 15 : Math.round(angle * 10) / 10;
      return { angle: turned > 180 ? turned - 360 : turned };
    });
  };
  // A move on the page as shares of the picture under it, which may be turned and flipped.
  const inPicture = (look: Look, w: number, h: number, { dx, dy }: { dx: number; dy: number }) => {
    const a = (-look.angle * Math.PI) / 180;
    return { x: ((dx * Math.cos(a) - dy * Math.sin(a)) / (w * look.scale)) * (look.flipX ? -1 : 1), y: ((dx * Math.sin(a) + dy * Math.cos(a)) / (h * look.scale)) * (look.flipY ? -1 : 1) };
  };
  const moveMask = (e: PointerEvent, look: Look, w: number, h: number) => {
    const { x, y } = look.mask!;
    drag(e, "Move mask", (by) => { const d = inPicture(look, w, h, by); return { "mask.x": x + d.x, "mask.y": y + d.y }; });
  };
  const sizeMask = (e: PointerEvent, look: Look, w: number, h: number, [sx, sy]: readonly [number, number]) => {
    const { w: mw, h: mh } = look.mask!;
    drag(e, "Resize mask", (by) => { const d = inPicture(look, w, h, by); return { "mask.w": Math.max(0.01, mw + d.x * sx * 2), "mask.h": Math.max(0.01, mh + d.y * sy * 2) }; });
  };

  return (
    <div class="video-preview">
      <div class="video-stage" ref={stage} onDblClick={fullscreen}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const box = shown.getBoundingClientRect();
          props.onPick(props.cursor, { x: (e.clientX - box.left - box.width / 2) / scale(), y: (e.clientY - box.top - box.height / 2) / scale() });
        }}>
        <canvas ref={shown} style={{ width: `${props.timeline.width * scale()}px`, height: `${props.timeline.height * scale()}px` }} />
        <Show when={held()}>{(h) => {
          const look = () => placed(h().look, h().r);
          const px = (v: number) => `${v * scale()}px`;
          return (
            <div class="video-handles" classList={{ masking: props.masking }} style={{
              width: px(h().w * look().scale), height: px(h().h * look().scale),
              transform: `translate(-50%, -50%) translate(${px(look().x)}, ${px(look().y)}) rotate(${look().angle}deg)`,
            }} onPointerDown={(e) => { if (!props.masking) moveRegion(e, look()); }}>
              <Show when={props.masking && look().mask} fallback={<>
                {cornerSigns.map(([x, y]) => <span class="video-handle" style={{ left: x < 0 ? "0" : "100%", top: y < 0 ? "0" : "100%" }} onPointerDown={(e) => scaleRegion(e, look())} />)}
                <span class="video-handle turn" title="Rotate (Shift: steps of 15 degrees)" onPointerDown={(e) => turnRegion(e, look())} />
              </>}>{(mask) =>
                <div class="video-flip" style={{ transform: `scale(${look().flipX ? -1 : 1}, ${look().flipY ? -1 : 1})` }}>
                  <div class="video-mask" classList={{ round: mask().shape === "ellipse" }} onPointerDown={(e) => moveMask(e, look(), h().w, h().h)} style={{
                    left: `${mask().x * 100}%`, top: `${mask().y * 100}%`, width: `${mask().w * 100}%`, height: `${mask().h * 100}%`,
                    transform: `translate(-50%, -50%) rotate(${mask().angle}deg)`,
                  }}>
                    {cornerSigns.map((signs) => <span class="video-handle" style={{ left: signs[0] < 0 ? "0" : "100%", top: signs[1] < 0 ? "0" : "100%" }}
                      onPointerDown={(e) => sizeMask(e, look(), h().w, h().h, signs)} />)}
                  </div>
                </div>
              }</Show>
            </div>
          );
        }}</Show>
      </div>
      <div class="video-preview-bar">
        <span class="media-hint">{props.timeline.width}x{props.timeline.height}, {props.timeline.fps} fps{rendered()?.signature === props.signature ? ", part rendered" : ""}</span>
        <Select label="Preview quality" value={quality()} options={qualities} onChange={setQuality} />
        <button class="icon-button" title="Full screen (F)" aria-label="Full screen" onClick={fullscreen}><Icon name="fullscreen" size={15} /></button>
      </div>
    </div>
  );
}
