// The Animate tab: the picture's layers played as the frames of an animation, and exported as a video, an animated
// picture, a sprite sheet or one image a frame.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { zipSync } from "fflate";
import { Icon } from "../../../theme/icons";
import { rangeFill } from "../../../ui/range";
import { flourish } from "../../../ui/flourish";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import { Checkbox } from "../../../ui/Checkbox";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelContext } from "../../types";
import { encodeApng, encodeGif, type AnimationFrames } from "../canvas/animatedImage";
import { encodeWebp } from "../canvas/animatedWebp";
import { exportVideo } from "../media/video/write";
import { NumberField, Section } from "../design/fields";
import { withKey } from "./keys";
import { frameLayers, playOrder, roleOf, sheetColumns, showsIn, type FrameRole } from "./frames";
import type { Layer } from "./model";
import { units } from "./layerTree";
import { makeCanvas, pngBlob, type PaintDoc } from "./raster";
import { isVideo, videoFormats, type VideoFormat, type AnimateStore } from "./animateSettings";

const sizes = [1, 2, 4, 8].map((value) => ({ value, label: value === 1 ? "Picture's size" : `${value} times larger` }));
const largestSide = { video: 4096, sheet: 16384, other: 8192 };
// Animated pictures are made from all their frames at once.
const mostBytes = 1.5 * 1024 ** 3;
const previewSide = 640;

export function AnimateSection(props: {
  ctx: ChannelContext; doc: PaintDoc; layers: Layer[]; version: number; onActiveLayer(id: number): void;
  // Whether the tab is the one shown: nothing plays behind another.
  shown: boolean; video: AnimateStore; fail(e: unknown): void;
}) {
  const settings = props.video.settings;
  const set = props.video.set;
  const setRole = (id: number, role: FrameRole) => set({
    held: [...settings.held.filter((x) => x !== id), ...(role === "held" ? [id] : [])],
    left: [...settings.left.filter((x) => x !== id), ...(role === "left" ? [id] : [])],
  });

  // A group, or a layer with those clipped to it, is one frame.
  const parts = createMemo(() => units(props.layers));
  const frames = createMemo(() => frameLayers(parts(), settings));
  const order = createMemo(() => playOrder(frames().length, settings.pingPong));
  // Where it is in `order`.
  const [at, setAt] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const step = () => Math.min(at(), Math.max(0, order().length - 1));
  const frame = () => frames()[order()[step()] ?? -1];
  const pixelArt = () => props.doc.file.pixelArt;

  const draw = (canvas: HTMLCanvasElement, layer: Layer, background: string | null) => {
    const c = canvas.getContext("2d")!;
    c.setTransform(canvas.width / props.doc.w, 0, 0, canvas.height / props.doc.h, 0, 0);
    c.imageSmoothingEnabled = !pixelArt();
    c.imageSmoothingQuality = "high";
    props.doc.composite(c, null, !!background, (l) => showsIn(l, layer.id, settings));
    if (!background || props.doc.file.background) return;
    c.save();
    c.globalCompositeOperation = "destination-over";
    c.fillStyle = background;
    c.fillRect(0, 0, props.doc.w, props.doc.h);
    c.restore();
  };
  const backdrop = () => (settings.background && props.doc.file.background) || null;

  let preview!: HTMLCanvasElement;
  createEffect(() => {
    void props.version;
    const layer = frame();
    const background = backdrop();
    void [settings.held, settings.left, settings.hidden];
    if (!props.shown || !preview) return;
    const scale = Math.min(1, previewSide / Math.max(props.doc.w, props.doc.h));
    const w = Math.max(1, Math.round(props.doc.w * scale));
    const h = Math.max(1, Math.round(props.doc.h * scale));
    if (preview.width !== w || preview.height !== h) Object.assign(preview, { width: w, height: h });
    if (layer) draw(preview, layer, background);
    else preview.getContext("2d")!.clearRect(0, 0, w, h);
  });

  createEffect(on(() => [playing() && props.shown && props.ctx.active() && order().length > 1, settings.fps] as const, ([run, fps]) => {
    if (!run) return;
    const timer = setInterval(() => {
      if (step() < order().length - 1) return setAt(step() + 1);
      if (settings.loop) setAt(0);
      else setPlaying(false);
    }, 1000 / fps);
    onCleanup(() => clearInterval(timer));
  }));
  const toggle = () => {
    if (!playing() && step() === order().length - 1) setAt(0);
    setPlaying(!playing());
  };

  const [exporting, setExporting] = createSignal<{ stop: AbortController; share: number } | null>(null);
  onCleanup(() => exporting()?.stop.abort());

  // `give` gets the finished file: saved, or sent to another channel.
  const exportIt = async (give: (blob: Blob, name: string) => void) => {
    const current = exporting();
    if (current) return current.stop.abort();
    const stop = new AbortController();
    const { format } = settings;
    const list = order().map((i) => frames()[i]!);
    const w = props.doc.w * settings.size;
    const h = props.doc.h * settings.size;
    const name = props.doc.file.name;
    const progress = (share: number) => setExporting({ stop, share });
    // A frame's break, so the bar moves and Stop can be pressed.
    const pause = async () => {
      await new Promise((done) => setTimeout(done));
      stop.signal.throwIfAborted();
    };
    progress(0);
    try {
      const columns = sheetColumns(frames().length, settings.columns);
      const rows = Math.ceil(frames().length / columns);
      const [fullW, fullH] = format === "sheet" ? [w * columns, h * rows] : [w, h];
      const most = isVideo(format) ? largestSide.video : format === "sheet" ? largestSide.sheet : largestSide.other;
      if (Math.max(fullW, fullH) > most) throw new Error(`That would be ${fullW} by ${fullH} pixels; the most is ${most} on a side. Pick a smaller size.`);
      const canvas = makeCanvas(w, h);
      if (isVideo(format)) {
        const background = props.doc.file.background || "#ffffff";
        const blob = await exportVideo(format, canvas, { fps: settings.fps, count: list.length * settings.times, signal: stop.signal, onProgress: progress },
          (i) => draw(canvas, list[i % list.length]!, background));
        stop.signal.throwIfAborted();
        give(blob, `${name}.${format}`);
      } else if (format === "sheet") {
        // Each frame once: what plays the sheet goes back by itself.
        const sheet = makeCanvas(fullW, fullH);
        for (const [i, layer] of frames().entries()) {
          draw(canvas, layer, backdrop());
          sheet.getContext("2d")!.drawImage(canvas, (i % columns) * w, Math.floor(i / columns) * h);
          progress((i + 1) / frames().length);
          await pause();
        }
        give(await pngBlob(sheet), `${name} ${columns}x${rows}.png`);
      } else if (format === "frames") {
        const files: Record<string, Uint8Array> = {};
        const digits = String(list.length).length;
        for (const [i, layer] of list.entries()) {
          draw(canvas, layer, backdrop());
          files[`${name} ${String(i + 1).padStart(digits, "0")}.png`] = new Uint8Array(await (await pngBlob(canvas)).arrayBuffer());
          progress((i + 1) / list.length);
          await pause();
        }
        give(new Blob([zipSync(files, { level: 0 }) as BlobPart], { type: "application/zip" }), `${name} frames.zip`);
      } else {
        if (w * h * 4 * list.length > mostBytes) throw new Error("That is too large for an animated picture: pick a smaller size, or export a video.");
        const made: AnimationFrames = { width: w, height: h, frames: [], delay: 1000 / settings.fps, loop: settings.loop };
        for (const [i, layer] of list.entries()) {
          draw(canvas, layer, backdrop());
          made.frames.push(canvas.getContext("2d")!.getImageData(0, 0, w, h).data);
          progress(((i + 1) / list.length) * 0.9);
          await pause();
        }
        const blob = format === "awebp" ? await encodeWebp(made) : format === "gif" ? encodeGif(made) : encodeApng(made);
        stop.signal.throwIfAborted();
        give(blob, `${name}.${format === "awebp" ? "webp" : format === "gif" ? "gif" : "png"}`);
      }
      flourish(props.ctx.playSound, null);
    } catch (e) {
      if (!stop.signal.aborted) props.fail(e);
    } finally {
      setExporting(null);
    }
  };

  // In the order they play, with the layers outside the frames where they are in the picture.
  const rows = () => (settings.order === "up" ? parts() : [...parts()].reverse());
  const numberOf = (l: Layer) => frames().findIndex((f) => f.id === l.id) + 1;
  const isImage = () => settings.format === "awebp" || settings.format === "gif" || settings.format === "apng";

  return (
    <>
      <Section title="Animation">
        <div class="paint-video">
          <div class="paint-video-preview">
            <canvas ref={preview} classList={{ pixelated: pixelArt() }} role="img" aria-label="The animation" />
          </div>
          <div class="paint-video-controls">
            <button class="icon-button" title={playing() ? "Pause" : "Play"} aria-label={playing() ? "Pause" : "Play"} disabled={order().length < 2} onClick={toggle}>
              <Icon name={playing() ? "pause" : "play"} />
            </button>
            <input type="range" min={0} max={Math.max(0, order().length - 1)} step={1} value={step()} aria-label="Frame" disabled={order().length < 2}
              style={rangeFill(step(), 0, Math.max(0, order().length - 1))}
              onInput={(e) => {
                setPlaying(false);
                setAt(Number(e.currentTarget.value));
              }} />
            <span class="paint-hint">{order().length ? step() + 1 : 0}/{order().length}</span>
          </div>
          <Show when={frames().length < 2}>
            <p class="paint-hint">Each layer or group is a frame: add one for each.{parts().some((l) => !l.visible) && !settings.hidden ? " Hidden layers are left out." : ""}</p>
          </Show>
          <div class="paint-generate-numbers">
            <NumberField label="FPS" title="Frames each second" value={settings.fps} min={1} max={60} decimals={0} onCommit={(fps) => set({ fps })} />
          </div>
          <Select label="Which layer plays first" value={settings.order} onChange={(next) => set({ order: next })}
            options={[{ value: "up" as const, label: "From the bottom layer up" }, { value: "down" as const, label: "From the top layer down" }]} />
          <Checkbox label="Loop" checked={settings.loop} onChange={(loop) => set({ loop })} />
          <Checkbox label="Play back and forth" checked={settings.pingPong} onChange={(pingPong) => set({ pingPong })} />
          <Checkbox label="Use hidden layers too" checked={settings.hidden} onChange={(hidden) => set({ hidden })} />
          <Show when={props.doc.file.background}>
            <Checkbox label="Background color" checked={settings.background} onChange={(background) => set({ background })} />
          </Show>
        </div>
      </Section>
      <Section title="Onion skin">
        <div class="paint-video">
          <Checkbox label="Show the frames around this one" title={withKey("Faintly over the picture, which then shows only the frame of the layer in use", "onion")}
            checked={settings.onion} onChange={(onion) => set({ onion })} />
          <Show when={settings.onion}>
            <div class="paint-generate-numbers">
              <NumberField label="Before" title="How many earlier frames to show, in red" value={settings.onionBefore} min={0} max={5} decimals={0} onCommit={(onionBefore) => set({ onionBefore })} />
              <NumberField label="After" title="How many later frames to show, in blue" value={settings.onionAfter} min={0} max={5} decimals={0} onCommit={(onionAfter) => set({ onionAfter })} />
              <NumberField label="%" title="How strongly the nearest ones show (%)" value={settings.onionOpacity} min={0.05} max={1} scale={100} decimals={0} onCommit={(onionOpacity) => set({ onionOpacity })} />
            </div>
          </Show>
        </div>
      </Section>
      <Section title="Frames">
        <div class="paint-video-frames" role="list">
          <For each={rows()}>
            {(l) => {
              const role = () => (l.visible || settings.hidden ? roleOf(l, settings) : "left");
              return (
                <div class="paint-video-frame" role="listitem" classList={{ on: frame()?.id === l.id, out: role() === "left" }}>
                  <button class="paint-video-frame-name" title="Show this frame, and paint on its layer" onClick={() => {
                    props.onActiveLayer(l.id);
                    if (!numberOf(l)) return;
                    setPlaying(false);
                    setAt(numberOf(l) - 1);
                  }}>
                    <span class="paint-video-number">{role() === "held" ? "All" : numberOf(l) || ""}</span>
                    <span class="paint-layer-name">{l.name}</span>
                  </button>
                  <button class="icon-button" classList={{ on: role() === "held" }} aria-pressed={role() === "held"} disabled={!l.visible && !settings.hidden}
                    title={role() === "held" ? "In every frame: click to make it a frame" : "Show it in every frame (a background)"}
                    aria-label="In every frame" onClick={() => setRole(l.id, role() === "held" ? "frame" : "held")}>
                    <Icon name="pin" size={14} />
                  </button>
                  <button class="icon-button" aria-pressed={role() === "left"} disabled={!l.visible && !settings.hidden}
                    title={!l.visible && !settings.hidden ? "The layer is hidden" : role() === "left" ? "Use it in the animation" : "Leave it out of the animation"}
                    aria-label="Leave it out of the animation" onClick={() => setRole(l.id, role() === "left" ? "frame" : "left")}>
                    <Icon name={role() === "left" ? "hidden" : "visible"} size={14} />
                  </button>
                </div>
              );
            }}
          </For>
        </div>
      </Section>
      <Section title="Export">
        <div class="paint-video">
          <Select<VideoFormat> label="Export as" value={settings.format} options={[...videoFormats]} onChange={(format) => set({ format })} />
          <Select<number> label="Size" value={settings.size} options={sizes} onChange={(size) => set({ size })} />
          <div class="paint-generate-numbers">
            <Show when={isVideo(settings.format)}>
              <NumberField label="Times" title="How many times the video plays the animation through" value={settings.times} min={1} max={100} decimals={0} onCommit={(times) => set({ times })} />
            </Show>
            <Show when={settings.format === "sheet"}>
              <NumberField label="Columns" title="Frames in a row (empty: about square)" value={settings.columns || null} min={1} max={100} decimals={0}
                placeholder={String(sheetColumns(Math.max(1, frames().length), 0))} onCommit={(columns) => set({ columns })} onClear={() => set({ columns: 0 })} />
            </Show>
          </div>
          <Show when={isVideo(settings.format) && !props.doc.file.background}>
            <p class="paint-hint">MP4 and WebM files get a white background here. Every other format stays transparent.</p>
          </Show>
          <Show when={isImage() && !settings.loop}><p class="paint-hint">Plays once: Loop is off.</p></Show>
          <button class="mw-button primary mw-box paint-generate-run" disabled={!frames().length} onClick={() => void exportIt(saveBlob)}>
            <Show when={exporting()} fallback={<Icon name="download" size={15} />}><span class="mw-spinner" /></Show>
            {exporting() ? "Stop" : "Export"}
          </button>
          <Show when={!exporting() && (isVideo(settings.format) || isImage())}>
            <button class="mw-button mw-box paint-generate-run" disabled={!frames().length} title="Make it and send it to another channel, such as a post in Socials"
              onClick={() => void exportIt((blob, name) => props.ctx.share({ kind: "files", files: [{ file: new File([blob], name, { type: blob.type }) }], title: props.doc.file.name }))}>
              <Icon name="share-to" size={15} />Send to...
            </button>
          </Show>
          <Show when={exporting()}>{(e) => <ProgressBar value={e().share} label="Exporting the animation" />}</Show>
        </div>
      </Section>
    </>
  );
}
