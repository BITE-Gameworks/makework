import { For, Show, createSignal, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import { createProgressive } from "../../../ui/progressive";
import Select from "../../../ui/Select";
import { addToAtlas, makeAtlas, setAnimation, setAtlas } from "./actions";
import { atlasLayout, atlasSources } from "./atlas";
import { layers, type Editor } from "./editor";
import { animationPixels } from "./export";
import { NumberField, Section } from "./fields";
import { newAnimation, type Atlas, type AtlasLayout, type DesignNode, type Playback, type SpriteAnimation } from "./model";

const layoutOptions: { value: AtlasLayout; label: string }[] = [{ value: "grid", label: "Grid" }, { value: "packed", label: "Packed" }];
const playbackOptions: { value: Playback; label: string }[] = [
  { value: "loop", label: "Loop" }, { value: "ping-pong", label: "Ping-pong" }, { value: "once", label: "Once" },
];
const previewLimit = 4096;
// A preview stops by itself, so nothing keeps drawing in a panel nobody watches.
const previewMs = 10_000;

// Atlases: making one of the selected layers, adding layers to one, and its packing.
export function AtlasSection(props: { editor: Editor }) {
  const ed = props.editor;
  const selected = () => ed.topSelected().map((id) => ed.node(id)!).filter(Boolean);
  const atlases = () => selected().filter((n) => n.props.atlas);
  const one = () => (selected().length === 1 && atlases().length === 1 ? atlases()[0] : undefined);
  const target = () => (selected().length > 1 && atlases().length === 1 ? atlases()[0] : undefined);
  const others = () => selected().filter((n) => n.id !== target()?.id).map((n) => n.id);
  return (
    <Section title="Atlas" actions={
      <Show when={atlases().length === 0}>
        <button class="icon-button" title="Pack into a new atlas" aria-label="Pack into a new atlas" onClick={() => void makeAtlas(ed)}>
          <Icon name="add" />
        </button>
      </Show>
    }>
      <Show when={target()}>
        {(atlas) => (
          <div class="design-button-row">
            <button class="mw-button mw-box" onClick={() => addToAtlas(ed, atlas().id, others())}>
              Add {layers(others().length)} to {atlas().name}
            </button>
          </div>
        )}
      </Show>
      <Show when={one()}>{(atlas) => <AtlasSettings editor={ed} atlas={atlas()} />}</Show>
    </Section>
  );
}

function AtlasSettings(props: { editor: Editor; atlas: DesignNode }) {
  const ed = props.editor;
  const settings = () => props.atlas.props.atlas!;
  const edit = (part: Partial<Atlas>, label: string) =>
    setAtlas(ed, props.atlas.id, { ...settings(), ...part }, label);
  const layout = () => atlasLayout(ed, props.atlas.id);
  const sources = createProgressive(() => atlasSources(ed, props.atlas.id), { from: "start", first: 50 });
  return (
    <>
      <div class="design-paint">
        <Select<AtlasLayout> class="design-grow" label="Packing" value={settings().layout} options={layoutOptions}
          onChange={(layout) => edit({ layout }, layout === "grid" ? "Pack in a grid" : "Pack tightly")} />
        <button class="icon-button" title="Stop being an atlas" aria-label="Stop being an atlas"
          onClick={() => setAtlas(ed, props.atlas.id, null, `Turn ${props.atlas.name} into a frame`)}>
          <Icon name="remove" />
        </button>
      </div>
      <div class="design-grid">
        <Show when={settings().layout === "grid"}>
          <NumberField label="Cols" title="Columns (0 for automatic)" min={0} step={1} decimals={0} value={settings().columns}
            onCommit={(columns) => edit({ columns: Math.round(columns) }, "Atlas columns")} />
          <NumberField label="Rows" title="Rows, when columns are automatic (0 for automatic)" min={0} step={1} decimals={0} value={settings().rows}
            onCommit={(rows) => edit({ rows: Math.round(rows) }, "Atlas rows")} />
        </Show>
        <NumberField label="Pad" title="Padding around each layer" min={0} step={1} decimals={0} value={settings().padding}
          onCommit={(padding) => edit({ padding: Math.round(padding) }, "Atlas padding")} />
      </div>
      <label class="design-check">
        <input type="checkbox" checked={settings().powerOfTwo}
          onChange={(e) => edit({ powerOfTwo: e.currentTarget.checked }, e.currentTarget.checked ? "Power of two atlas" : "Atlas of any size")} />
        Power of two size
      </label>
      <Show when={layout()}>
        {(l) => <p class="design-note">{l().width} x {l().height} px, {layers(l().sprites.length)}</p>}
      </Show>
      <div class="design-atlas-sources">
        <For each={sources.shown()}>
          {(id) => (
            <div class="design-component-row">
              <button class="design-component-name" title="Select this layer" onClick={() => ed.select([id])}>{ed.node(id)?.name || "Untitled"}</button>
              <button class="icon-button" title="Take out of the atlas" aria-label="Take out of the atlas"
                onClick={() => edit({ sources: settings().sources.filter((s) => s !== id) }, `Take ${ed.node(id)?.name ?? "layer"} out of ${props.atlas.name}`)}>
                <Icon name="remove" />
              </button>
            </div>
          )}
        </For>
      </div>
    </>
  );
}

// A layer played as frames: an atlas's layers, or the layer cut into a grid (a sprite sheet).
export function AnimationSection(props: { editor: Editor }) {
  const ed = props.editor;
  const one = () => (ed.topSelected().length === 1 ? ed.node(ed.topSelected()[0]) : undefined);
  const animation = () => one()?.props.animation ?? null;
  return (
    <Show when={one()}>
      {(n) => (
        <Section title="Animation" actions={
          <Show when={animation()} fallback={
            <button class="icon-button" title="Play as frames" aria-label="Play as frames"
              onClick={() => setAnimation(ed, n().id, newAnimation(), `Animate ${n().name}`)}>
              <Icon name="add" />
            </button>
          }>
            <button class="icon-button" title="Stop animating" aria-label="Stop animating"
              onClick={() => setAnimation(ed, n().id, null, `Stop animating ${n().name}`)}>
              <Icon name="remove" />
            </button>
          </Show>
        }>
          <Show when={animation()}>
            {(a) => {
              const edit = (part: Partial<SpriteAnimation>, label: string) => setAnimation(ed, n().id, { ...a(), ...part }, label);
              return (
                <>
                  <div class="design-grid">
                    <Show when={!n().props.atlas}>
                      <NumberField label="Cols" title="Columns of frames" min={1} step={1} decimals={0} value={a().columns}
                        onCommit={(columns) => edit({ columns: Math.round(columns) }, "Animation columns")} />
                      <NumberField label="Rows" title="Rows of frames" min={1} step={1} decimals={0} value={a().rows}
                        onCommit={(rows) => edit({ rows: Math.round(rows) }, "Animation rows")} />
                    </Show>
                    <NumberField label="Frames" title="Frames played (0 for all)" min={0} step={1} decimals={0} value={a().count}
                      onCommit={(count) => edit({ count: Math.round(count) }, "Animation frames")} />
                    <NumberField label="FPS" title="Frames per second" min={1} max={60} step={1} decimals={0} value={a().fps}
                      onCommit={(fps) => edit({ fps }, "Animation speed")} />
                  </div>
                  <div class="design-paint">
                    <Select<Playback> class="design-grow" label="Playback" value={a().playback} options={playbackOptions}
                      onChange={(playback) => edit({ playback }, "Animation playback")} />
                  </div>
                  <AnimationPreview editor={ed} id={n().id} />
                </>
              );
            }}
          </Show>
        </Section>
      )}
    </Show>
  );
}

function AnimationPreview(props: { editor: Editor; id: number }) {
  const [playing, setPlaying] = createSignal(false);
  const [shown, setShown] = createSignal(false);
  let canvas!: HTMLCanvasElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;
  const stop = () => {
    run++;
    clearTimeout(timer);
    setPlaying(false);
  };
  const play = async () => {
    const mine = ++run;
    setPlaying(true);
    try {
      const n = props.editor.node(props.id);
      const scale = n ? Math.min(1, previewLimit / Math.max(1, n.width, n.height)) : 1;
      const pixels = await animationPixels(props.editor, props.id, scale);
      if (mine !== run || !pixels) return stop();
      setShown(true);
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      const ctx = canvas.getContext("2d")!;
      const frames = pixels.frames.map((data) => new ImageData(new Uint8ClampedArray(data), pixels.width, pixels.height));
      const end = Date.now() + previewMs;
      let i = 0;
      const step = () => {
        if (mine !== run) return;
        ctx.putImageData(frames[i], 0, 0);
        i++;
        if (i === frames.length && !pixels.loop) return stop();
        i %= frames.length;
        if (Date.now() > end) return stop();
        timer = setTimeout(step, pixels.delay);
      };
      step();
    } catch (e) {
      stop();
      props.editor.setError(e instanceof Error ? e.message : String(e));
    }
  };
  onCleanup(stop);
  return (
    <div class="design-animation-preview">
      <canvas ref={canvas} class="design-animation-frame mw-box mw-fade-in" classList={{ hidden: !shown() }} width={1} height={1} aria-label="Animation preview" />
      <button class="icon-button" title={playing() ? "Stop" : "Play"} aria-label={playing() ? "Stop" : "Play"}
        onClick={() => (playing() ? stop() : void play())}>
        <Icon name={playing() ? "stop" : "play"} />
      </button>
    </div>
  );
}
