// The settings of the tool in use, and of symmetry while it is on, at the top of the side panel.
import { For, Match, Show, Switch as Choose, createEffect, createSignal, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import { Checkbox } from "../../../ui/Checkbox";
import FontField from "../canvas/FontField";
import { ColorField, NumberField, Section } from "../design/fields";
import type { GradientKind } from "../media/image/gradient";
import { withKey } from "./keys";
import type { SelectMode } from "./selection";
import SliderField from "./SliderField";
import type { SymmetrySettings } from "./symmetry";
import { textArt, textLooks, noEffects, type TextBend, type TextEffects, type TextFill } from "./textArt";
import { brushSlot, maskTool, retouchTools, saveToolsSoon, setToolSettings, toolSettings, tools, useColor, type RetouchTool, type Tool } from "./tools";
import { toneRanges } from "./tone";
import { warpModes } from "./warp";

export const maxBrush = 1000;

// What the panel does in the open picture.
export interface ToolHooks {
  pixelArt: boolean;
  selection: {
    any: boolean;
    all(): void; layer(): void; feather(px: number): void; invert(): void; clear(): void;
    // Below 0 shrinks.
    grow(by: number): void;
  };
  // `place`: the box of what is being moved (lifted pixels, or the text or shape in use), before turning.
  move: { place: (Place & { kind: "pixels" | "text" | "shape" | "picture" }) | null; lift(): void; change(to: Partial<Place>): void; flip(across: boolean): void; apply(): void; cancel(): void };
  // `locked`: what the layer in use still is, so nothing can be painted on it.
  object: {
    // What the layer in use still is, when that keeps it from being painted on.
    locked: string | null; rasterize(): void; revert(): void; edit(): void;
    // The file in another channel that the layer's picture is from.
    link: { from: string; gone: boolean; follows: boolean; setFollows(on: boolean): void; show(): void } | null;
  };
  clone: { ready: boolean };
  mask: { any: boolean; clear(): void; busy: string | null };
  text: { typing: boolean; wraps: boolean; fit(): void; done(): void; cancel(): void };
}
interface Place { x: number; y: number; w: number; h: number; angle: number }

const symmetryModes = [
  { value: "across" as const, label: "Left and right" }, { value: "updown" as const, label: "Top and bottom" },
  { value: "both" as const, label: "All four quarters" }, { value: "radial" as const, label: "Around a point" },
];
const selectModes: { value: SelectMode; label: string }[] = [
  { value: "new", label: "New selection" }, { value: "add", label: "Add to the selection" },
  { value: "take", label: "Take from it" }, { value: "both", label: "Keep where both are" },
];
const maskModes = [
  { value: "paint" as const, label: "Paint" }, { value: "click" as const, label: "Click objects" }, { value: "box" as const, label: "Box around an object" },
];
const gradientKinds: { value: GradientKind; label: string }[] = [
  { value: "linear", label: "Straight" }, { value: "mirror", label: "Both ways" }, { value: "radial", label: "Round" }, { value: "cone", label: "Around the start" },
];
const pickerSizes = [{ value: 0, label: "One pixel" }, { value: 1, label: "3 by 3 average" }, { value: 2, label: "5 by 5 average" }, { value: 5, label: "11 by 11 average" }];
const fills: { value: TextFill; label: string }[] = [
  { value: "color", label: "One color" }, { value: "gradient", label: "Gradient" }, { value: "metal", label: "Metal" },
  { value: "rainbow", label: "Rainbow" }, { value: "none", label: "Hollow (outline only)" },
];
const bends: { value: TextBend; label: string }[] = [
  { value: "none", label: "Straight" }, { value: "arc", label: "Arc or circle" }, { value: "wave", label: "Wave" },
  { value: "bulge", label: "Bulge or pinch" }, { value: "grow", label: "Grow along the line" },
];

const isRetouch = (t: Tool): t is RetouchTool => (retouchTools as readonly Tool[]).includes(t);

// Every change is kept on this device.
const set = (change: () => void) => {
  change();
  saveToolsSoon();
};
const setText = (changes: Partial<typeof toolSettings.text>) => set(() => setToolSettings("text", changes));
const setSymmetry = (changes: Partial<SymmetrySettings>) => set(() => setToolSettings("symmetry", changes));

export function ToolSection(props: { hooks: ToolHooks }) {
  const tool = () => toolSettings.tool;
  const about = () => (tool() === "mask" ? maskTool : tools.find((t) => t.id === tool())!);
  return (
    <Section title={about().label}>
      <div class="paint-video">
        <Show when={props.hooks.object.locked && paintsPixels.includes(tool())}>
          <div class="paint-tool-notice">
            <span>This layer is still {props.hooks.object.locked}. Make pixels of it to use this tool; you can go back later.</span>
            <button class="mw-button mw-box" onClick={() => props.hooks.object.rasterize()}>Rasterize</button>
          </div>
        </Show>
        <Choose>
          <Match when={tool() === "brush" || tool() === "eraser"}><BrushOptions pixelArt={props.hooks.pixelArt} /></Match>
          <Match when={tool() === "line" || tool() === "rect" || tool() === "ellipse"}><ShapeOptions move={props.hooks.move} /></Match>
          <Match when={tool() === "fill"}><FillOptions /></Match>
          <Match when={tool() === "picker"}>
            <Select<number> label="How much to pick from" value={toolSettings.picker.around} options={pickerSizes} onChange={(around) => set(() => setToolSettings("picker", { around }))} />
            <Checkbox label="All layers" title="The color as seen, not just this layer's" checked={toolSettings.picker.sampleAll} onChange={(sampleAll) => set(() => setToolSettings("picker", { sampleAll }))} />
            <Hint>Click to pick a color. Alt-click picks with the brush too.</Hint>
          </Match>
          <Match when={tool() === "select" || tool() === "lasso" || tool() === "wand"}><SelectOptions selection={props.hooks.selection} /></Match>
          <Match when={tool() === "gradient"}><GradientOptions pixelArt={props.hooks.pixelArt} /></Match>
          <Match when={tool() === "move"}><MoveOptions move={props.hooks.move} /></Match>
          <Match when={isRetouch(tool())}><RetouchOptions ready={props.hooks.clone.ready} /></Match>
          <Match when={tool() === "mask"}><MaskOptions mask={props.hooks.mask} /></Match>
          <Match when={tool() === "text"}><TextOptions hooks={props.hooks.text} move={props.hooks.move} pixelArt={props.hooks.pixelArt} /></Match>
          <Match when={tool() === "hand"}><Hint>Drag to look around. With any tool: hold Space, or use the wheel (Ctrl to zoom).</Hint></Match>
        </Choose>
      </div>
    </Section>
  );
}

const paintsPixels: Tool[] = ["brush", "eraser", "fill", "gradient", ...retouchTools];

const Hint = (props: { children: JSX.Element }) => <p class="paint-hint">{props.children}</p>;

const Opacity = (props: { value: number; onChange(v: number): void }) => (
  <SliderField label="Opacity" title="How opaque it is (%)" value={props.value} min={0} max={1} scale={100} suffix="%" onChange={props.onChange} />
);

function BrushOptions(props: { pixelArt: boolean }) {
  const slot = () => brushSlot(toolSettings.tool === "eraser" ? "eraser" : "brush", props.pixelArt);
  return <>
    <SliderField label="Size" title="Size in pixels ([ and ], or hold F and move)" value={toolSettings[slot()].size} min={1} max={maxBrush} suffix="px" curved
      onChange={(size) => set(() => setToolSettings(slot(), { size }))} />
    <Opacity value={toolSettings[slot()].opacity} onChange={(opacity) => set(() => setToolSettings(slot(), { opacity }))} />
    <SliderField label="Steady" title="Smooth lines: the brush is pulled along on a string this long, in pixels of the screen" value={toolSettings.steady} min={0} max={200} suffix="px"
      onChange={(v) => set(() => setToolSettings("steady", v))} />
  </>;
}

function ShapeOptions(props: { move: ToolHooks["move"] }) {
  const s = () => toolSettings.shape;
  const change = (changes: Partial<typeof toolSettings.shape>) => set(() => setToolSettings("shape", changes));
  const line = () => toolSettings.tool === "line";
  return <>
    <Show when={!line()}>
      <Checkbox label="Filled" checked={s().fill} onChange={(fill) => change({ fill, outline: s().outline || !fill })} />
      <Checkbox label="Outlined" checked={s().outline} onChange={(outline) => change({ outline, fill: s().fill || !outline })} />
      <Show when={s().fill && s().outline}>
        <Checkbox label="Outline in the second color" checked={s().twoColors} onChange={(twoColors) => change({ twoColors })} />
      </Show>
    </Show>
    <Show when={line() || s().outline}>
      <SliderField label="Width" title="Width of the line in pixels" value={s().width} min={1} max={500} suffix="px" curved onChange={(width) => change({ width })} />
    </Show>
    <Show when={toolSettings.tool === "rect"}>
      <SliderField label="Corners" title="How round the corners are, in pixels" value={s().corners} min={0} max={500} suffix="px" curved onChange={(corners) => change({ corners })} />
    </Show>
    <Opacity value={s().opacity} onChange={(opacity) => change({ opacity })} />
    <Checkbox label="Keep editable" title="Each shape gets its own layer and can still be moved, resized and changed. Off: it is painted on the layer in use." checked={s().editable} onChange={(editable) => change({ editable })} />
    <Show when={props.move.place}><PlaceFields move={props.move} /></Show>
    <Hint>{line() ? "Shift: straight and diagonal lines." : "Shift: the same width and height."}</Hint>
  </>;
}

const Tolerance = (props: { value: number; onChange(v: number): void }) => (
  <SliderField label="Tolerance" title="How different a color can be and still count (0 to 255)" value={props.value} min={0} max={255} onChange={props.onChange} />
);

function FillOptions() {
  const change = (changes: Partial<typeof toolSettings.fill>) => set(() => setToolSettings("fill", changes));
  return <>
    <Tolerance value={toolSettings.fill.tolerance} onChange={(tolerance) => change({ tolerance })} />
    <SliderField label="Grow" title="Fill this many pixels further, to reach under soft lines" value={toolSettings.fill.grow} min={0} max={20} suffix="px" onChange={(grow) => change({ grow })} />
    <Opacity value={toolSettings.fill.opacity} onChange={(opacity) => change({ opacity })} />
    <Checkbox label="Touching only" title="Fill only the area around the click, not every pixel of that color" checked={toolSettings.fill.contiguous} onChange={(contiguous) => change({ contiguous })} />
    <Checkbox label="All layers" title="Find the area in the whole picture, not just this layer" checked={toolSettings.fill.sampleAll} onChange={(sampleAll) => change({ sampleAll })} />
  </>;
}

function GradientOptions(props: { pixelArt: boolean }) {
  const change = (changes: Partial<typeof toolSettings.gradient>) => set(() => setToolSettings("gradient", changes));
  return <>
    <Select label="Gradient" value={toolSettings.gradient.kind} options={gradientKinds} onChange={(kind) => change({ kind })} />
    <Opacity value={toolSettings.gradient.opacity} onChange={(opacity) => change({ opacity })} />
    <Checkbox label="Fade out" title="To nothing instead of the second color" checked={toolSettings.gradient.clear} onChange={(clear) => change({ clear })} />
    <Show when={props.pixelArt}>
      <Checkbox label="Dither" title="Only the two colors, in a pattern of pixels" checked={toolSettings.gradient.dither} onChange={(dither) => change({ dither })} />
    </Show>
    <Hint>Drag from the first color to the second. X swaps them.</Hint>
  </>;
}

function SelectOptions(props: { selection: ToolHooks["selection"] }) {
  const [growBy, setGrowBy] = createSignal(4);
  const wand = (changes: Partial<typeof toolSettings.wand>) => set(() => setToolSettings("wand", changes));
  const tool = () => toolSettings.tool;
  return <>
    <Select label="What a new selection does" value={toolSettings.select.mode} options={selectModes} onChange={(mode) => set(() => setToolSettings("select", { mode }))} />
    <Show when={tool() === "wand"}>
      <Tolerance value={toolSettings.wand.tolerance} onChange={(tolerance) => wand({ tolerance })} />
      <Checkbox label="Touching only" title="Select only the area around the click, not every pixel of that color" checked={toolSettings.wand.contiguous} onChange={(contiguous) => wand({ contiguous })} />
      <Checkbox label="All layers" title="Find the color in the whole picture, not just this layer" checked={toolSettings.wand.sampleAll} onChange={(sampleAll) => wand({ sampleAll })} />
    </Show>
    <SliderField label="Feather" title="How many pixels the selection's edge fades over" value={toolSettings.select.feather} min={0} max={250} suffix="px" curved
      onChange={(feather) => {
        set(() => setToolSettings("select", { feather }));
        props.selection.feather(feather);
      }} />
    <div class="paint-tool-buttons">
      <button class="mw-button mw-box" title={withKey("Select the whole picture", "select-all")} onClick={() => props.selection.all()}>All</button>
      <button class="mw-button mw-box" title="Select what is painted on this layer" onClick={() => props.selection.layer()}>Layer</button>
      <button class="mw-button mw-box" disabled={!props.selection.any} title={withKey("Select everything else", "invert-selection")} onClick={() => props.selection.invert()}>Invert</button>
      <button class="mw-button mw-box" disabled={!props.selection.any} title={withKey("Deselect", "deselect")} onClick={() => props.selection.clear()}>None</button>
    </div>
    <Show when={props.selection.any}>
      <div class="paint-tool-row">
        <NumberField label="By" title="How many pixels to grow or shrink the selection" value={growBy()} min={1} max={500} decimals={0} suffix="px" onCommit={setGrowBy} />
        <button class="mw-button mw-box" onClick={() => props.selection.grow(growBy())}>Grow</button>
        <button class="mw-button mw-box" onClick={() => props.selection.grow(-growBy())}>Shrink</button>
      </div>
    </Show>
    <Hint>
      {tool() === "select" ? "Drag a rectangle (Shift: a square)." : tool() === "lasso" ? "Draw around what to select." : "Click a color to select it."}
      {" "}Painting stays inside the selection. Shift adds to it, Alt takes away.
    </Hint>
  </>;
}

const degrees = 180 / Math.PI;

function MoveOptions(props: { move: ToolHooks["move"] }) {
  return (
    <Show when={props.move.place} fallback={<>
      <button class="mw-button mw-box" onClick={() => props.move.lift()}>Transform</button>
      <Hint>Drag to move the selection, or the whole layer. Transform sets its size and angle.</Hint>
    </>}>
      {(place) => <>
        <PlaceFields move={props.move} />
        <Show when={place().kind === "pixels"} fallback={<Hint>{place().kind === "text" ? "Drag a side to set where lines wrap, a corner for the size. Double-click to type." : place().kind === "picture" ? "Drag a corner to resize (Shift: change the proportions), a side to stretch." : "Drag a side or corner to resize (Shift: keep the proportions)."}</Hint>}>
          <Finish apply="Apply" title={withKey("Put it down", "apply")} onApply={() => props.move.apply()} onCancel={() => props.move.cancel()} />
        </Show>
      </>}
    </Show>
  );
}

// Where what is being moved is, how large and how far turned.
function PlaceFields(props: { move: ToolHooks["move"] }) {
  const [together, setTogether] = createSignal(true);
  const p = () => props.move.place ?? { x: 0, y: 0, w: 1, h: 1, angle: 0, kind: "pixels" as const };
  const isText = () => p().kind === "text";
  const resize = (w: number, h: number) => props.move.change(isText() ? { w } : { w, h });
  return <>
    <div class="paint-field-grid">
      <NumberField label="X" title="Left side in pixels" value={p().x} decimals={0} onPreview={(x) => props.move.change({ x })} onCommit={(x) => props.move.change({ x })} />
      <NumberField label="Y" title="Top in pixels" value={p().y} decimals={0} onPreview={(y) => props.move.change({ y })} onCommit={(y) => props.move.change({ y })} />
      <NumberField label="W" title={isText() ? "Width of the text box, where lines wrap" : "Width in pixels"} value={p().w} min={1} decimals={0}
        onCommit={(w) => resize(w, together() ? (p().h * w) / Math.max(1, p().w) : p().h)} />
      <Show when={!isText()}>
        <NumberField label="H" title="Height in pixels" value={p().h} min={1} decimals={0} onCommit={(h) => resize(together() ? (p().w * h) / Math.max(1, p().h) : p().w, h)} />
      </Show>
    </div>
    <Show when={!isText()}><Checkbox label="Keep the ratio" checked={together()} onChange={setTogether} /></Show>
    <SliderField label="Angle" title="Turned by this many degrees" value={Math.round((((p().angle * degrees + 180) % 360) + 360) % 360 - 180)} min={-180} max={180} suffix="°"
      onChange={(v) => props.move.change({ angle: v / degrees })} />
    <div class="paint-tool-row">
      <button class="icon-button" title="Flip left and right" aria-label="Flip left and right" onClick={() => props.move.flip(true)}><Icon name="flip-h" /></button>
      <button class="icon-button" title="Flip top and bottom" aria-label="Flip top and bottom" onClick={() => props.move.flip(false)}><Icon name="flip-v" /></button>
      <button class="icon-button" title="Turn a quarter" aria-label="Turn a quarter" onClick={() => props.move.change({ angle: p().angle + Math.PI / 2 })}><Icon name="rotate" /></button>
    </div>
  </>;
}

const Finish = (props: { apply: string; title: string; onApply(): void; onCancel(): void }) => (
  <div class="paint-tool-buttons">
    <button class="mw-button primary mw-box" title={props.title} onClick={() => props.onApply()}>{props.apply}</button>
    <button class="mw-button mw-box" onClick={() => props.onCancel()}>Cancel</button>
  </div>
);

function RetouchOptions(props: { ready: boolean }) {
  // The last one while another tool's options take this one's place.
  const tool = () => (isRetouch(toolSettings.tool) ? toolSettings.tool : "smudge");
  const copies = () => tool() === "clone" || tool() === "heal";
  return <>
    <Show when={tool() === "warp"}>
      <Select label="Warp" value={toolSettings.warpMode} options={[...warpModes]} onChange={(mode) => set(() => setToolSettings("warpMode", mode))} />
    </Show>
    <SliderField label="Size" title="Size in pixels ([ and ], or hold F and move)" value={toolSettings[tool()].size} min={1} max={maxBrush} suffix="px" curved
      onChange={(size) => set(() => setToolSettings(tool(), { size }))} />
    <SliderField label="Strength" title="How much each dab changes (%)" value={toolSettings[tool()].strength} min={0.01} max={1} scale={100} suffix="%"
      onChange={(strength) => set(() => setToolSettings(tool(), { strength }))} />
    <Show when={tool() === "sharpen"}>
      <SliderField label="Detail" title="How wide the details are that it brings out, in pixels: small for grain and hair, large for soft edges" value={toolSettings.sharpenDetail} min={0.5} max={10} step={0.5} decimals={1} suffix="px"
        onChange={(detail) => set(() => setToolSettings("sharpenDetail", detail))} />
    </Show>
    <Show when={tool() === "dodge" || tool() === "burn"}>
      <Select label="Change mostly" value={toolSettings.tone.range} options={[...toneRanges]} onChange={(range) => set(() => setToolSettings("tone", { range }))} />
      <Checkbox label="Keep the colors" title="Changes only how light they are. Off: lightened colors wash out and darkened ones get stronger." checked={toolSettings.tone.keepColor}
        onChange={(keepColor) => set(() => setToolSettings("tone", { keepColor }))} />
      <Hint>{tool() === "dodge" ? "Lightens where you paint, more with each pass. Hold Alt to darken." : "Darkens where you paint, more with each pass. Hold Alt to lighten."}</Hint>
    </Show>
    <Show when={copies()}>
      <Checkbox label="All layers" title="Copy from the whole picture, not just this layer" checked={toolSettings.cloneAll} onChange={(on) => set(() => setToolSettings("cloneAll", on))} />
      <Checkbox label="Keep the distance" title="The next stroke goes on from beside the brush, for painting one area in several strokes. Off: every stroke starts at the point you picked."
        checked={toolSettings.cloneFollows} onChange={(on) => set(() => setToolSettings("cloneFollows", on))} />
      <Hint>
        {props.ready ? "Paint to copy from the cross. Alt-click somewhere else to move it." : "Alt-click where to copy from, then paint."}
        {tool() === "heal" ? " The color is matched to what is around when you let go." : ""}
      </Hint>
    </Show>
  </>;
}

function MaskOptions(props: { mask: ToolHooks["mask"] }) {
  const change = (changes: Partial<typeof toolSettings.mask>) => set(() => setToolSettings("mask", changes));
  return <>
    <Select label="How to mask" value={toolSettings.mask.mode} options={maskModes} onChange={(mode) => change({ mode })} />
    <Show when={toolSettings.mask.mode === "paint"}>
      <SliderField label="Size" title="Mask brush size in pixels ([ and ], or hold F and move)" value={toolSettings.mask.size} min={1} max={maxBrush} suffix="px" curved onChange={(size) => change({ size })} />
      <Checkbox label="Erase" title="Take parts away from the mask (or hold Alt)" checked={toolSettings.mask.erase} onChange={(erase) => change({ erase })} />
    </Show>
    <button class="mw-button mw-box" disabled={!props.mask.any} onClick={() => props.mask.clear()}>Clear mask</button>
    <Show when={props.mask.busy} fallback={<Hint>
      {toolSettings.mask.mode === "click"
        ? "Click the object; right-click (or Alt) what to leave out; click a point or Ctrl + Z to take it back. Enter: the next object, Escape: undo this one."
        : toolSettings.mask.mode === "box" ? "Drag a box around the object."
          : "Paint where image generation may change the picture. Without a mask, the selection is used."}
    </Hint>}>
      <p class="paint-hint"><span class="mw-spinner" /> {props.mask.busy}</p>
    </Show>
  </>;
}

export function SymmetrySection() {
  const s = () => toolSettings.symmetry;
  return (
    <Section title="Symmetry" actions={
      <button class="icon-button" title={withKey("Turn symmetry off", "symmetry")} aria-label="Turn symmetry off" onClick={() => setSymmetry({ on: false })}><Icon name="close" size={14} /></button>
    }>
      <div class="paint-video">
        <Select label="Symmetry" value={s().mode} options={symmetryModes} onChange={(mode) => setSymmetry({ mode })} />
        <Show when={s().mode === "radial"}>
          <SliderField label="Copies" title="How many times a stroke is painted around the center" value={s().count} min={2} max={64} onChange={(count) => setSymmetry({ count })} />
          <Checkbox label="Mirrored" title="Each copy mirrored too, like a kaleidoscope" checked={s().mirror} onChange={(mirror) => setSymmetry({ mirror })} />
        </Show>
        <Show when={s().x !== 0.5 || s().y !== 0.5}>
          <button class="mw-button mw-box" onClick={() => setSymmetry({ x: 0.5, y: 0.5 })}>Back to the middle</button>
        </Show>
        <Hint>Drag the line by its handle to move it. Works with the brush, eraser and shapes.</Hint>
      </div>
    </Section>
  );
}

function TextOptions(props: { hooks: ToolHooks["text"]; move: ToolHooks["move"]; pixelArt: boolean }) {
  const s = () => toolSettings.text;
  const toggles = [
    ["bold", "format-bold", "Bold"], ["italic", "format-italic", "Italic"], ["underline", "format-underline", "Underline"], ["strike", "format-strike", "Strikethrough"],
  ] as const;
  const aligns = [["left", "text-left", "Align left"], ["center", "text-center", "Center"], ["right", "text-right", "Align right"]] as const;
  return <>
    <FontField value={s().font} onCommit={(font) => setText({ font })} />
    <div class="paint-tool-row">
      <For each={toggles}>{([key, icon, label]) => (
        <button class="icon-button" classList={{ on: s()[key] }} title={label} aria-label={label} aria-pressed={s()[key]} onClick={() => setText({ [key]: !s()[key] })}><Icon name={icon} /></button>
      )}</For>
      <span class="design-spacer" />
      <For each={aligns}>{([align, icon, label]) => (
        <button class="icon-button" classList={{ on: s().align === align }} title={label} aria-label={label} aria-pressed={s().align === align} onClick={() => setText({ align })}><Icon name={icon} /></button>
      )}</For>
    </div>
    <Show when={s().underline || s().strike}>
      <Checkbox label="A line for each word" title="Off: one line from the first word to the last" checked={s().lineWords} onChange={(lineWords) => setText({ lineWords })} />
    </Show>
    <SliderField label="Size" title="Text size in pixels" value={s().size} min={4} max={1000} suffix="px" curved onChange={(size) => setText({ size })} />
    <Opacity value={s().opacity} onChange={(opacity) => setText({ opacity })} />
    <div class="paint-field-grid">
      <NumberField label="Line" title="Line height, times the size" value={s().lineHeight} min={0.5} max={4} step={0.05} onPreview={(lineHeight) => setText({ lineHeight })} onCommit={(lineHeight) => setText({ lineHeight })} />
      <NumberField label="Letters" title="Space between letters (% of the size)" value={s().spacing} min={-0.2} max={2} scale={100} decimals={0} suffix="%" onPreview={(spacing) => setText({ spacing })} onCommit={(spacing) => setText({ spacing })} />
    </div>
    <Checkbox label="Keep editable" title="Each text gets its own layer and can still be typed in, moved and changed. Off: it is painted on the layer in use." checked={s().editable} onChange={(editable) => setText({ editable })} />
    <Show when={props.hooks.typing}>
      <Finish apply="Done" title="Ctrl + Enter, or a click outside the text" onApply={() => props.hooks.done()} onCancel={() => props.hooks.cancel()} />
    </Show>
    <Show when={props.move.place} fallback={<Hint>Click in the picture to type, or drag a box for the lines to wrap and align in. Click a text to edit it.</Hint>}>
      <Show when={props.hooks.wraps} fallback={<Hint>The box is as wide as the text. Drag one of its sides to make room to align in.</Hint>}>
        <button class="mw-button mw-box" onClick={() => props.hooks.fit()}>Fit the box to the text</button>
      </Show>
      <Group title="Position"><PlaceFields move={props.move} /></Group>
    </Show>
    <TextEffectOptions pixelArt={props.pixelArt} />
  </>;
}

const changedFrom = (e: Partial<TextEffects>) => JSON.stringify({ ...noEffects, ...e });

function TextEffectOptions(props: { pixelArt: boolean }) {
  const s = () => toolSettings.text;
  const current = () => JSON.stringify(Object.fromEntries(Object.keys(noEffects).map((key) => [key, s()[key as keyof TextEffects]])));
  const share = (label: string, title: string, key: keyof TextEffects, max: number, min = 0) => (
    <SliderField label={label} title={title} value={s()[key] as number} min={min} max={max} scale={100} suffix="%" onChange={(v) => setText({ [key]: v })} />
  );
  const color = (key: "fillTo" | "outlineColor" | "depthColor" | "shadowColor" | "glowColor") => (
    <ColorField color={s()[key]} onPreview={(c) => setText({ [key]: c })} onCommit={(c) => setText({ [key]: c })} />
  );
  return <>
    <Group title="Styles" open>
      <div class="paint-text-looks">
        <For each={textLooks}>
          {(look) => (
            <button class="paint-text-look mw-box" classList={{ on: changedFrom(look.effects) === current() }} title={look.name} aria-label={look.name}
              onClick={() => {
                setText({ ...noEffects, ...look.effects });
                if (look.color) useColor(look.color);
              }}>
              <LookPreview color={look.color} effects={look.effects} />
              <span>{look.name}</span>
            </button>
          )}
        </For>
      </div>
    </Group>
    <Group title="Advanced">
      <Part title="Fill">
        <Select label="Fill" value={s().fill} options={fills} onChange={(fill) => setText({ fill, ...(fill === "none" && !s().outline ? { outline: 0.04 } : {}) })} />
        <Show when={s().fill === "gradient"}>{color("fillTo")}</Show>
        {share("Bevel", "Light and shade on the letters' edges; below 0 presses them in (%)", "bevel", 1, -1)}
      </Part>
      <Part title="Outline">
        {share("Width", "Outline width (% of the size)", "outline", 0.3)}
        <Show when={s().outline > 0}>
          {share("Join", "Fill gaps between letters up to this wide, so one line goes around each word (% of the text size)", "outlineJoin", 0.5)}
          {color("outlineColor")}
        </Show>
      </Part>
      <Part title="3D">
        {share("Depth", "How far the letters go back (% of the size)", "depth", 2)}
        <Show when={s().depth > 0}>
          <SliderField label="Direction" title="Where the letters go back to (degrees; 90 is down)" value={s().depthAngle} min={-180} max={180} suffix="°" onChange={(depthAngle) => setText({ depthAngle })} />
          {share("Perspective", "How much smaller they get on the way back (%)", "depthTaper", 0.9)}
          {color("depthColor")}
        </Show>
      </Part>
      <Part title="Shadow">
        {share("Strength", "How dark the shadow is (%)", "shadow", 1)}
        <Show when={s().shadow > 0}>
          {share("Right", "How far right it falls (% of the size)", "shadowX", 1, -1)}
          {share("Down", "How far down it falls (% of the size)", "shadowY", 1, -1)}
          {share("Blur", "How soft it is (% of the size)", "shadowBlur", 0.5)}
          {color("shadowColor")}
        </Show>
      </Part>
      <Part title="Glow">
        {share("Size", "How far the light reaches (% of the size)", "glow", 0.5)}
        <Show when={s().glow > 0}>{color("glowColor")}</Show>
      </Part>
      <Part title="Shape">
        <Select label="Bend" value={s().bend} options={bends} onChange={(bend) => setText({ bend })} />
        <Show when={s().bend !== "none"}>{share("Amount", "How much it bends; below 0 the other way (%)", "bendAmount", 1, -1)}</Show>
      </Part>
      <Show when={props.pixelArt}><Hint>In pixel art, soft effects turn into whole pixels.</Hint></Show>
    </Group>
  </>;
}

function Group(props: { title: string; open?: boolean; children: JSX.Element }) {
  const [open, setOpen] = createSignal(!!props.open);
  return <div>
    <button class="mw-button mw-box paint-wide" aria-expanded={open()} onClick={() => setOpen(!open())}>
      <Icon name={open() ? "expanded" : "collapsed"} size={14} /> {props.title}
    </button>
    <Show when={open()}><div class="paint-video paint-tool-group">{props.children}</div></Show>
  </div>;
}

const Part = (props: { title: string; children: JSX.Element }) => (
  <div class="paint-video"><span class="paint-tool-part">{props.title}</span>{props.children}</div>
);

// A look on a sample in the font chosen.
function LookPreview(props: { color?: string; effects: Partial<TextEffects> }) {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const { font, bold, italic } = toolSettings.text;
    const color = props.color ?? toolSettings.color;
    const c = canvas.getContext("2d")!;
    c.clearRect(0, 0, canvas.width, canvas.height);
    const art = textArt("Abc", {
      ...toolSettings.text, ...noEffects, ...props.effects, font, bold, italic, underline: false, strike: false, size: 34, align: "center", lineHeight: 1.25, spacing: 0, opacity: 1,
    }, color, { x: 0, y: 0, w: canvas.width, h: canvas.height }, { matrix: [1, 0, 0, 1, 0, 12], width: canvas.width });
    if (art) c.drawImage(art.canvas, art.x, art.y);
  });
  return <canvas ref={canvas} width={132} height={66} aria-hidden="true" />;
}
