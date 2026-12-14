// New project, and a project's size: its size, its resolution (pixels per unit of size) and its background.
import { For, Show, createSignal } from "solid-js";
import ColorPicker from "../../../ui/ColorPicker";
import Dialog from "../../../ui/Dialog";
import { focusWhenShown } from "../../../ui/focus";
import { Checkbox } from "../../../ui/Checkbox";
import { Icon } from "../../../theme/icons";
import { NumberField } from "../design/fields";
import { pixelSize, type PaintFile } from "./model";

export interface ProjectValues {
  name: string;
  width: number;
  height: number;
  scale: number;
  background: string;
  pixelArt: boolean;
  how: "resample" | "canvas";
}

const presets: { label: string; width: number; height: number; scale: number; pixelArt: boolean }[] = [
  { label: "Square 1024", width: 1024, height: 1024, scale: 1, pixelArt: false },
  { label: "Screen 1920 x 1080", width: 1920, height: 1080, scale: 1, pixelArt: false },
  { label: "Sharp screen (2x)", width: 1920, height: 1080, scale: 2, pixelArt: false },
  { label: "Pixel art 16", width: 256, height: 256, scale: 1 / 16, pixelArt: true },
  { label: "Pixel art 32", width: 512, height: 512, scale: 1 / 16, pixelArt: true },
  { label: "Pixel art 64", width: 512, height: 512, scale: 1 / 8, pixelArt: true },
];

const resolutions = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 4];
const fraction = (s: number) => (s >= 1 ? `${s} px per unit` : `1 px per ${Math.round(1 / s)} units`);

export default function ProjectDialog(props: {
  open: boolean;
  file?: PaintFile;          // the project being resized; a new one otherwise
  name?: string;
  onSave(values: ProjectValues): void;
  onClose(): void;
}) {
  const f = props.file;
  const [name, setName] = createSignal(props.name ?? "Untitled");
  const [width, setWidth] = createSignal(f?.width ?? 1024);
  const [height, setHeight] = createSignal(f?.height ?? 1024);
  const [scale, setScale] = createSignal(f?.scale ?? 1);
  const [background, setBackground] = createSignal(f ? f.background : "#ffffff");
  const [pixelArt, setPixelArt] = createSignal(f?.pixelArt ?? false);
  const [how, setHow] = createSignal<"resample" | "canvas">("resample");
  const [linked, setLinked] = createSignal(true);
  const pixels = () => pixelSize({ width: width(), height: height(), scale: scale() });
  const tooBig = () => pixels().w > 8192 || pixels().h > 8192;
  const setW = (v: number) => {
    if (linked() && f && how() === "resample") setHeight(Math.round((v / width()) * height() * 1000) / 1000);
    setWidth(v);
  };
  const setH = (v: number) => {
    if (linked() && f && how() === "resample") setWidth(Math.round((v / height()) * width() * 1000) / 1000);
    setHeight(v);
  };
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    if (tooBig() || (!f && !name().trim())) return;
    props.onSave({ name: name().trim(), width: width(), height: height(), scale: scale(), background: background(), pixelArt: pixelArt(), how: how() });
  };
  return (
    <Dialog open={props.open} title={f ? `Size of ${f.name}` : "New picture"} onClose={props.onClose}>
      <form class="paint-dialog" onSubmit={save}>
        <Show when={!f}>
          <input class="mw-input mw-box" value={name()} aria-label="Name" placeholder="Name" maxLength={255} ref={focusWhenShown}
            onInput={(e) => setName(e.currentTarget.value)} />
          <div class="paint-presets">
            <For each={presets}>
              {(p) => (
                <button type="button" class="mw-button mw-box" onClick={() => {
                  setWidth(p.width); setHeight(p.height); setScale(p.scale); setPixelArt(p.pixelArt);
                  if (p.pixelArt) setBackground("");
                }}>{p.label}</button>
              )}
            </For>
          </div>
        </Show>
        <Show when={f}>
          <div class="paint-presets">
            <button type="button" class="mw-button mw-box" classList={{ primary: how() === "resample" }} onClick={() => setHow("resample")}
              title="The picture scales to the new size and resolution">Scale the picture</button>
            <button type="button" class="mw-button mw-box" classList={{ primary: how() === "canvas" }}
              onClick={() => { setHow("canvas"); setScale(f!.scale); }}
              title="The picture keeps its pixels: the frame grows or crops around its middle">Crop or extend</button>
          </div>
        </Show>
        <div class="paint-field-grid" classList={{ linkable: !!f && how() === "resample" }}>
          <NumberField label="W" title="Width" value={width()} min={0.01} max={100000} decimals={2} onCommit={setW} />
          <Show when={f && how() === "resample"}>
            <button type="button" class="icon-button" classList={{ on: linked() }} aria-pressed={linked()}
              title={linked() ? "Keeps its proportions: click to set width and height apart" : "Width and height apart: click to keep proportions"}
              aria-label="Keep proportions" onClick={() => setLinked(!linked())}>
              <Icon name={linked() ? "link" : "design-detach"} size={14} />
            </button>
          </Show>
          <NumberField label="H" title="Height" value={height()} min={0.01} max={100000} decimals={2} onCommit={setH} />
        </div>
        <Show when={!f || how() === "resample"}>
          <div class="paint-label" id="paint-resolution">Resolution: pixels per unit of size</div>
          <div class="paint-presets" role="group" aria-labelledby="paint-resolution">
            <For each={resolutions}>
              {(r) => <button type="button" class="mw-button mw-box" classList={{ primary: Math.abs(r - scale()) < 1e-9 }} onClick={() => setScale(r)}
                aria-pressed={Math.abs(r - scale()) < 1e-9} title={fraction(r)}>{r >= 1 ? `${r}x` : `1/${Math.round(1 / r)}`}</button>}
            </For>
          </div>
        </Show>
        <p class="design-hint" classList={{ warning: tooBig() }}>
          {pixels().w} x {pixels().h} pixels ({fraction(scale())}){tooBig() ? ": at most 8192 on a side." : ""}
        </p>
        <Show when={!f}>
          <div class="design-paint">
            <Checkbox label="Transparent" checked={!background()} onChange={(on) => setBackground(on ? "" : "#ffffff")} />
            <Show when={background()}>
              <ColorPicker class="paint-swatch mw-box" value={background()} label="Background" style={{ "--swatch": background() }} onPick={setBackground} />
            </Show>
          </div>
          <Checkbox label="Pixel art: hard pixels and pixel brushes" checked={pixelArt()} onChange={setPixelArt} />
        </Show>
        <div class="add-channel-row">
          <button type="submit" class="mw-button primary mw-box" disabled={tooBig()}>{f ? "Apply" : "Create"}</button>
          <button type="button" class="mw-button mw-box" onClick={props.onClose}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}
