// The panels beside a project: colors and palettes, the brush, the layers and the background.
import { RemoveBackgroundSection } from "./RemoveBackground";
import { For, Index, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { detailedMessage, userMessage } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import ColorPicker, { ColorPanel } from "../../../ui/ColorPicker";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import Dialog from "../../../ui/Dialog";
import Collapse from "../../../ui/Collapse";
import { Checkbox } from "../../../ui/Checkbox";
import TabUnderline from "../../../ui/TabUnderline";
import { readJson, writeJson } from "../../../core/storage";
import { solidMount } from "../../solid";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { AdjustSection, EffectsSection, type AdjustHooks } from "./AdjustPanel";
import { modifiers, type ModifierParameters } from "./modifiers";
import SliderField from "./SliderField";
import BrushBrowser from "./BrushBrowser";
import { SplitLayersSection } from "./SplitLayers";
import { FindPictureSection, GenerateSection, UpscaleSection, type GenerationHooks } from "./GeneratePanel";
import { BrushPreview } from "./BrushPreview";
import { isPixelTip, type Brush, type BrushSettings } from "./brushes";
import { addBrush, addPalette, paintBlends, removePalette, setBrush, setFile, setPalette } from "./data";
import { isObject, type InstalledBrush, type Layer, type PaintFile, type Palette } from "./model";
import { builtInPalettes, colorsOfPixels, extractPalette, parsePalette, toGpl } from "../media/image/palettes";
import { creditLine } from "../../../core/credits";
import { CreditsDialog } from "../../../ui/Credits";
import { layerCredits } from "./credits";
import type { LayerOps } from "./layerOps";
import { kindOf, parseObject } from "./objects";
import { maskOf, ownerOf } from "./layerTree";
import { withKey } from "./keys";
import { makeCanvas, type PaintDoc } from "./raster";
import { AnimateSection } from "./AnimatePanel";
import type { AnimateStore } from "./animateSettings";
import { brushSlot, saveToolsSoon, setToolSettings, toolSettings, swapColors, useColor, type Tool } from "./tools";
import { SymmetrySection, ToolSection, type ToolHooks } from "./ToolPanel";

const brushPanel = "paint-brushes";
// Groups closed in the layers panel, until the app is closed.
const [closedGroups, setClosedGroups] = createSignal<readonly number[]>([]);

export function PaintPanels(props: {
  relight(): void;
  ctx: ChannelContext;
  file: PaintFile;
  doc: PaintDoc;
  layers: Layer[];
  activeLayer: number | null;
  onActiveLayer(id: number): void;
  // The layer whose name is being edited.
  renamingLayer: number | null;
  onRenamingLayer(id: number | null): void;
  version: number;
  brushes: Brush[];
  installed: InstalledBrush[];
  palettes: Palette[];
  canEdit: boolean;
  ops: LayerOps;
  generation: GenerationHooks;
  adjust: AdjustHooks;
  tool: ToolHooks;
  video: AnimateStore;
  // What is selected as a picture, null when nothing is.
  selectedArea(): HTMLCanvasElement | null;
  onError(message: string): void;
}) {
  const fail = (e: unknown) => props.onError(userMessage(e));
  const [extracting, setExtracting] = createSignal(false);
  const [colorCount, setColorCount] = createSignal(16);
  const openPalette = () => setExtracting(true);
  const extract = async () => {
    setExtracting(false);
    await fromPicture(props, colorCount());
    chooseTab("paint");
  };
  const failGenerating = (e: unknown) => props.onError(detailedMessage(e));
  const ai = () => !!props.ctx.ai?.on("image");
  return (
    <div class="design-side-column paint-panels">
      <Dialog open={extracting()} title="Extract palette" onClose={() => setExtracting(false)}>
        <NumberField label="Colors" title="Number of colors" min={1} max={256} decimals={0} value={colorCount()}
          onCommit={(n) => setColorCount(Math.round(n))} />
        <p class="design-hint">Similar colors are grouped and sorted by how much of the picture they cover. Pictures with fewer colors keep their original colors.</p>
        <div class="design-paint">
          <button class="mw-button primary mw-box" onClick={() => void extract().catch(fail)}>Extract</button>
          <button class="mw-button mw-box" onClick={() => setExtracting(false)}>Cancel</button>
        </div>
      </Dialog>
      <nav class="settings-tabs design-tabs" aria-label="Panels">
        <For each={panelTabs}>
          {(t) => (
            <button class="settings-tab" classList={{ active: tab() === t.id }} aria-current={tab() === t.id} onClick={() => chooseTab(t.id)}>{t.label}</button>
          )}
        </For>
        <TabUnderline active={tab()} />
      </nav>
      <div class="paint-hint paint-active-layer">Active layer · <strong>{props.layers.find((l) => l.id === props.activeLayer)?.name ?? "None"}</strong></div>
      {/* All stay mounted, so a picture being made carries on while another tab is shown. */}
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "image"}>
        <Show when={masking()}><ToolSection hooks={props.tool} /></Show>
        <Show when={ai()}>
          <GenerateSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
        </Show>
        <Show when={props.ctx.pictures?.on("photos")}>
          <FindPictureSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={fail} />
        </Show>
        <AdjustSection adjust={props.adjust} canEdit={props.canEdit} shown={tab() === "image"} fail={fail}
          canAdjust={props.layers.some((l) => l.id === props.activeLayer && l.kind === "layer" && !isObject(l))} />
        <UpscaleSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
        <SplitLayersSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
        <RemoveBackgroundSection ctx={props.ctx} pixelArt={props.doc.file.pixelArt} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
      </div>
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "effects"}>
        <Show when={props.activeLayer} keyed fallback={<p class="paint-hint">Pick a layer to preview effects.</p>}>
          {(id) => {
            const layer = () => props.layers.find((l) => l.id === id);
            const reason = () => {
              const l = layer();
              if (!props.canEdit || !l || l.kind !== "layer" || isObject(l)) return "Pick an editable layer to preview effects.";
              if (l.locked) return "Unlock this layer to preview effects.";
              if (!l.visible) return "Show this layer to preview effects.";
            };
            return <EffectsSection layers={props.layers.filter((l) => l.kind === "layer" && l.id !== id && !isObject(l))}
              palettes={[...props.palettes, ...builtInPalettes.map((p, i) => ({ ...p, id: -1 - i }))]} canExtract={props.canEdit} extract={openPalette}
              draftKey={JSON.stringify(["paint.effects", props.ctx.workspace.id, props.ctx.channel.id, props.doc.file.id, id])}
              shown={tab() === "effects"} adjust={props.adjust} effects={props.ctx.imageEffects?.()} fail={fail}
              disabled={!!reason()} reason={reason()} />;
          }}
        </Show>
      </div>
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "animate"}>
        <AnimateSection ctx={props.ctx} doc={props.doc} layers={props.layers} version={props.version}
          onActiveLayer={props.onActiveLayer} shown={tab() === "animate"} video={props.video} fail={failGenerating} />
      </div>
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "paint"}>
        <Show when={!masking()}><ToolSection hooks={props.tool} /></Show>
        <Show when={toolSettings.tool === "brush"}><BrushModifiers relight={props.relight} /></Show>
        <Show when={toolSettings.symmetry.on}><SymmetrySection /></Show>
        {/* Hidden rather than gone, so they keep what is open in them. */}
        <div hidden={!paintsColor.includes(toolSettings.tool)}><ColorSection {...props} fail={fail} extract={openPalette} /></div>
        <div hidden={toolSettings.tool !== "brush" && toolSettings.tool !== "eraser"}><BrushSection {...props} fail={fail} /></div>
        <LayersSection {...props} fail={fail} />
        <BackgroundSection {...props} fail={fail} />
      </div>
    </div>
  );
}

type PanelProps = Parameters<typeof PaintPanels>[0] & { fail(e: unknown): void };

type PanelTab = "paint" | "image" | "effects" | "animate";
const panelTabs: { id: PanelTab; label: string }[] = [{ id: "paint", label: "Paint" }, { id: "image", label: "Image" }, { id: "effects", label: "Effects" }, { id: "animate", label: "Animate" }];
const tabKey = "paint.panelTab";
const [tab, setTab] = createSignal<PanelTab>(panelTabs.find((t) => t.id === readJson<string>(tabKey, "paint"))?.id ?? "paint");
const chooseTab = (id: PanelTab) => {
  setTab(id);
  writeJson(tabKey, id);
};

// The tools that use the color; the others leave the color section out.
const paintsColor: Tool[] = ["brush", "line", "rect", "ellipse", "fill", "gradient", "picker", "text"];
const masking = () => toolSettings.tool === "mask";
// The tab with the settings of a tool: the mask belongs to image generation.
export const showToolTab = (t: Tool) => chooseTab(t === "mask" ? "image" : "paint");

async function fromPicture(props: Parameters<typeof PaintPanels>[0], count: number) {
  const api = props.ctx.api;
  const c = makeCanvas(props.doc.w, props.doc.h);
  props.doc.composite(c.getContext("2d")!, null, false);
  const colors = extractPalette(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, count);
  if (!colors.length) return props.onError("The picture is empty.");
  const { id } = await addPalette(api, props.ctx.channel.id, `${props.file.name} colors`, colors);
  await setFile(api, props.file.id, { palette_id: id });
}

function ColorSection(props: PanelProps & { extract(): void }) {
  const api = props.ctx.api;
  // Built-in palettes have negative ids; the channel's are its rows.
  const all = () => [...props.palettes, ...builtInPalettes.map((p, i) => ({ id: -1 - i, name: p.name, colors: p.colors }))];
  const shown = () => all().find((p) => p.id === props.file.paletteId) ?? all()[0];
  let picker!: HTMLInputElement;
  const importFiles = async (files: File[]) => {
    let last: number | null = null;
    for (const file of files) {
      try {
        const parsed = /^image\//.test(file.type) ? await imagePalette(file) : parsePalette(file.name, new Uint8Array(await file.arrayBuffer()));
        if (!parsed.colors.length) throw new Error(`No colors found in ${file.name}.`);
        last = (await addPalette(api, props.ctx.channel.id, parsed.name, parsed.colors)).id;
      } catch (e) {
        props.fail(e);
      }
    }
    if (last !== null) await setFile(api, props.file.id, { palette_id: last }).catch(props.fail);
  };
  // Built-in palettes stay as they are: adding to one makes the channel its own copy.
  const addColor = async () => {
    const p = shown();
    const colors = [...(p?.colors ?? []).filter((c) => c !== toolSettings.color), toolSettings.color];
    if (p && p.id > 0) return setPalette(api, p.id, { colors });
    const { id } = await addPalette(api, props.ctx.channel.id, p ? `${p.name} copy` : "Palette", colors);
    await setFile(api, props.file.id, { palette_id: id });
  };
  const removeColor = (color: string) => {
    const p = shown();
    if (p && p.id > 0) void setPalette(api, p.id, { colors: p.colors.filter((c) => c !== color) }).catch(props.fail);
  };
  return (
    <Section title="Color">
      <div class="paint-colors">
        <div class="paint-color-pair">
          <span class="paint-swatch primary mw-box" title="Color" style={{ "--swatch": toolSettings.color }} />
          <button class="paint-swatch secondary mw-box" title="Second color: click or X to swap" aria-label="Swap colors" style={{ "--swatch": toolSettings.secondary }}
            onClick={swapColors} />
        </div>
        <Show when={toolSettings.recent.length}>
          <div class="paint-recent" aria-label="Recent colors">
            <For each={toolSettings.recent}>{(c) => <button class="paint-chip" style={{ background: c }} title={c} aria-label={c} onClick={() => useColor(c)} />}</For>
          </div>
        </Show>
      </div>
      <ColorPanel class="paint-color-panel" value={toolSettings.color} onPick={useColor} />
      <div class="design-paint">
        <Select class="design-grow" label="Palette" value={shown()?.id ?? null} search={all().length > 8}
          options={all().map((p) => ({ value: p.id, label: p.name, detail: `${p.colors.length}` }))}
          onChange={(id) => void setFile(api, props.file.id, { palette_id: id }).catch(props.fail)} />
        <button class="icon-button" title="Import palettes (.gpl, .pal, .hex, .txt, .ase, .aco, or an image)" aria-label="Import palettes"
          disabled={!props.canEdit} onClick={() => picker.click()}><Icon name="upload" /></button>
        <input ref={picker} type="file" multiple hidden accept=".gpl,.pal,.hex,.txt,.ase,.aco,.css,image/*"
          onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void importFiles(files); }} />
        <button class="icon-button" title="Download this palette (.gpl)" aria-label="Download palette" disabled={!shown()}
          onClick={() => saveBlob(new Blob([toGpl(shown()!)], { type: "text/plain" }), `${shown()!.name}.gpl`)}><Icon name="download" /></button>
      </div>
      <div class="paint-palette" role="listbox" aria-label="Palette colors">
        <Index each={shown()?.colors ?? []}>
          {(c) => <button class="paint-chip" classList={{ on: c() === toolSettings.color }} style={{ background: c() }} title={c()} aria-label={c()}
            onClick={(e) => (e.altKey ? removeColor(c()) : useColor(c()))}
            onContextMenu={(e) => { e.preventDefault(); setToolSettings("secondary", c()); saveToolsSoon(); }} />}
        </Index>
        <button class="paint-chip add" title="Add the color to the palette" aria-label="Add color" disabled={!props.canEdit}
          onClick={() => void addColor().catch(props.fail)}><Icon name="add" size={12} /></button>
      </div>
      <div class="design-paint">
        <button class="mw-button mw-box design-grow" disabled={!props.canEdit} onClick={props.extract}>Palette from the picture</button>
        <Show when={shown() && shown()!.id > 0}>
          <button class="icon-button" title="Delete this palette" aria-label="Delete palette" disabled={!props.canEdit}
            onClick={() => void removePalette(api, shown()!.id).catch(props.fail)}><Icon name="remove" /></button>
        </Show>
      </div>
    </Section>
  );
}

async function imagePalette(file: File) {
  const bitmap = await createImageBitmap(file);
  const c = makeCanvas(bitmap.width, bitmap.height);
  c.getContext("2d")!.drawImage(bitmap, 0, 0);
  const colors = colorsOfPixels(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, 1024);
  if (!colors) throw new Error(`${file.name} has too many colors to be a palette.`);
  return { name: file.name.replace(/\.[^.]+$/, ""), colors };
}

function BrushSection(props: PanelProps) {
  const ctx = props.ctx;
  const tool = () => (toolSettings.tool === "eraser" ? "eraser" : "brush");
  const slot = () => brushSlot(tool(), props.file.pixelArt);
  const current = () => props.brushes.find((b) => b.key === toolSettings[slot()].key) ?? props.brushes[0];
  const choose = (key: string) => {
    setToolSettings(slot(), "key", key);
    const b = props.brushes.find((x) => x.key === key);
    if (b && isPixelTip(b.settings) !== props.file.pixelArt && props.file.pixelArt) setToolSettings(slot(), "size", 1);
    saveToolsSoon();
  };
  const browse = () => ctx.toggleSidePanel(brushPanel, "Brushes", solidMount(() => (
    <BrushBrowser ctx={ctx} brushes={props.brushes} installed={props.installed} canEdit={props.canEdit} chosen={toolSettings[slot()].key}
      onChoose={choose} onError={props.onError} />
  )));
  const [open, setOpen] = createSignal(false);
  const installed = () => props.installed.find((b) => `installed:${b.id}` === current().key);
  const change = (patch: Partial<BrushSettings>) => {
    const b = installed();
    if (!b) return;
    void setBrush(ctx.api, b.id, { settings: JSON.stringify({ ...current().settings, ...patch }) }).catch(props.fail);
  };
  const copy = async () => {
    const b = current();
    const { id } = await addBrush(ctx.api, ctx.channel.id, {
      name: `${b.name} copy`, tip: b.tipUrl ?? "", settings: JSON.stringify(b.settings), source: `Copy of ${b.name}`,
    });
    choose(`installed:${id}`);
    setOpen(true);
  };
  return (
    <Section title={tool() === "eraser" ? "Eraser tips" : "Brushes"} actions={
      <button class="icon-button" classList={{ on: ctx.isSidePanelOpen(brushPanel) }} title="Browse and install brushes" aria-label="Brushes"
        onClick={browse}><Icon name="paint-brush" /></button>
    }>
      <div class="paint-brush-list" role="listbox" aria-label="Brushes">
        <For each={props.brushes.filter((b) => isPixelTip(b.settings) === props.file.pixelArt || b.key === current().key)}>
          {(b) => (
            <button class="mw-list-row paint-brush-item" classList={{ on: b.key === current().key }} role="option" aria-selected={b.key === current().key}
              title={b.name} onClick={() => choose(b.key)}>
              <BrushPreview brush={b} />
              <span>{b.name}</span>
            </button>
          )}
        </For>
      </div>
      <button class="mw-button mw-box paint-wide" onClick={() => setOpen(!open())} aria-expanded={open()}>
        <Icon name={open() ? "expanded" : "collapsed"} size={14} /> Brush settings
      </button>
      <Show when={open()}>
        <Show when={installed()} fallback={
          <p class="design-hint">Built-in brush tips are read-only. <button class="mw-link-button paint-link" disabled={!props.canEdit} onClick={() => void copy().catch(props.fail)}>Make a copy</button> to change one.</p>
        }>
          <BrushSettingsFields settings={current().settings} disabled={!props.canEdit} onChange={change} />
        </Show>
      </Show>
    </Section>
  );
}

function BrushModifiers(props: { relight(): void }) {
  const settings = toolSettings.modifiers;
  const slider = (key: keyof ModifierParameters, label: string, title: string, min = 0, max = 1) => (
    <SliderField label={label} title={title} value={settings[key]} min={min} max={max} scale={key === "capacity" || key === "lightAngle" ? 1 : 100}
      suffix={key === "capacity" ? "×" : key === "lightAngle" ? "°" : "%"} onChange={(value) => {
      setToolSettings("modifiers", key, value);
      saveToolsSoon();
    }} />
  );
  return (
    <Section title="Modifiers">
      <div class="paint-modifiers">
        <For each={modifiers}>
          {(m) => <>
            <div class="paint-modifier">
              <Icon name={m.icon} size={16} />
              <Checkbox label={m.label} checked={settings[m.key]} onChange={(on) => {
                setToolSettings("modifiers", m.key, on);
                saveToolsSoon();
              }} />
            </div>
            <Collapse open={settings[m.key]}>
              <div class="paint-brush-settings">
                {m.key === "mix" && slider("mixStrength", "Mix strength", "How strongly the brush mixes with existing pigment")}
                {m.key === "mix" && slider("drag", "Drag", "Carry color from the layer along the stroke")}
                {m.key === "reservoir" && slider("capacity", "Capacity", "Travel in brush widths before running out. Lift to refill.", 1, 100)}
                {m.key === "dynamics" && <>
                  {slider("hue", "Hue", "Hue variation up to half a turn")}
                  {slider("saturation", "Saturation", "Saturation variation")}
                  {slider("brightness", "Brightness", "Brightness variation")}
                  <Checkbox label="Vary each dab" checked={settings.perDab} onChange={(on) => {
                    setToolSettings("modifiers", "perDab", on);
                    saveToolsSoon();
                  }} />
                </>}
                {m.key === "impasto" && <>
                  {slider("thickness", "Thickness", "Height deposited with each stroke")}
                  {slider("lightAngle", "Light angle", "Direction of the light on raised paint", 0, 360)}
                  <button class="mw-button mw-box" onClick={props.relight} title="Relight Impasto painted on this layer during this session">Relight layer</button>
                </>}
                {m.key === "canvas" && slider("dryBrush", "Dry brush", "Skip valleys at low pressure or paint load")}
                {m.key === "wet" && <>
                  {slider("granulation", "Granulation", "Settle pigment into paper grain")}
                  {slider("bloom", "Bloom", "Push pigment outward when fresh water hits damp paper")}
                  {slider("edgeDarkening", "Dark edges", "Bind pigment at wash boundaries")}
                  {slider("water", "Water load", "Water deposited with each brush mark", 0.1, 2)}
                  {slider("pickup", "Color pickup", "How much color moving water picks up from the active layer")}
                </>}
                {m.key === "drip" && slider("gravityStrength", "Gravity", "How strongly gravity pulls paint down", 0, 2)}
                {m.key === "canvas" && slider("textureStrength", "Texture", "How much the canvas weave affects paint and flow")}
              </div>
            </Collapse>
          </>}
        </For>
      </div>
    </Section>
  );
}

function BrushSettingsFields(props: { settings: BrushSettings; disabled: boolean; onChange(patch: Partial<BrushSettings>): void }) {
  const s = () => props.settings;
  const n = (label: string, title: string, key: keyof BrushSettings, o: { min: number; max: number; scale?: number; suffix?: string; decimals?: number }) => (
    <NumberField label={label} title={title} value={(s()[key] as number) ?? 0} min={o.min} max={o.max} scale={o.scale} suffix={o.suffix} decimals={o.decimals ?? 0}
      onCommit={(v) => props.onChange({ [key]: v })} />
  );
  return (
    <div class="paint-brush-settings" classList={{ disabled: props.disabled }}>
      <Checkbox label="Pressure: size" checked={s().pressureSize} disabled={props.disabled} onChange={(on) => props.onChange({ pressureSize: on })} />
      <Checkbox label="Pressure: opacity" checked={s().pressureFlow} disabled={props.disabled} onChange={(on) => props.onChange({ pressureFlow: on })} />
      <div class="paint-field-grid">
        {n("Min", "Size at the lightest pressure (%)", "minSize", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Flow", "Each dab's opacity (%)", "flow", { min: 0.01, max: 1, scale: 100, suffix: "%" })}
        {n("Spacing", "Space between dabs (% of the size)", "spacing", { min: 0.01, max: 3, scale: 100, suffix: "%" })}
        {n("Hard", "Hardness of a round tip (%)", "hardness", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Angle", "Tip angle", "angle", { min: -180, max: 180, suffix: "°" })}
        {n("Round", "Roundness of the tip (%)", "roundness", { min: 0.05, max: 1, scale: 100, suffix: "%" })}
        {n("Jitter", "Random size changes (%)", "sizeJitter", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Scatter", "Dabs spread off the line (% of the size)", "scatter", { min: 0, max: 3, scale: 100, suffix: "%" })}
        {s().tip === "spray" && <>
          {n("Speed", "Scatter smaller droplets at speed", "spraySpeed", { min: 0, max: 1, scale: 100, suffix: "%" })}
          {n("Pressure", "Tighten spray under pressure", "sprayPressure", { min: 0, max: 1, scale: 100, suffix: "%" })}
        </>}
        {s().tip === "bristle" && n("Bend", "Bend and spread bristles on turns", "bend", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Spin", "Random tip rotation (% of a turn)", "angleJitter", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Steady", "Smoothing: the stroke trails the pointer (%)", "smoothing", { min: 0, max: 0.95, scale: 100, suffix: "%" })}
      </div>
      <Checkbox label="Follow the stroke's direction" checked={s().followDirection} disabled={props.disabled} onChange={(on) => props.onChange({ followDirection: on })} />
    </div>
  );
}

// Shows under every layer; empty is transparent.
function BackgroundSection(props: PanelProps) {
  const pick = (background: string) => void setFile(props.ctx.api, props.file.id, { background }).then(() => props.doc.onEdit?.(), props.fail);
  return (
    <Section title="Background">
      <div class="paint-background">
        <ColorPicker class={`paint-swatch small mw-box${props.file.background ? "" : " transparent"}`} value={props.file.background || "#ffffff"}
          label="Background" style={{ "--swatch": props.file.background || "transparent" }} disabled={!props.canEdit} onPick={pick} />
        <span class="muted">{props.file.background ? props.file.background : "Transparent"}</span>
        <Show when={props.file.background}>
          <button class="icon-button" title="Transparent background" aria-label="Transparent background" disabled={!props.canEdit} onClick={() => pick("")}>
            <Icon name="remove" size={14} />
          </button>
        </Show>
      </div>
    </Section>
  );
}

function LayersSection(props: PanelProps) {
  const byId = createMemo(() => new Map(props.layers.map((l) => [l.id, l])));
  const groupsOf = (l: Layer): Layer[] => {
    const group = l.parentId === null ? undefined : byId().get(l.parentId);
    return group ? [group, ...groupsOf(group)] : [];
  };
  // Top first, each group above what is in it; masks show beside what they mask.
  const topFirst = () => props.layers.filter((l) => l.kind !== "mask" && !groupsOf(l).some((g) => closedGroups().includes(g.id))).reverse();
  const active = () => props.layers.find((l) => l.id === props.activeLayer) ?? null;
  const renaming = () => props.renamingLayer;
  const setRenaming = (id: number | null) => props.onRenamingLayer(id);

  const [crediting, setCrediting] = createSignal<Layer | null>(null);
  const { change, add, duplicate, remove, move, moveNextTo, below, mergeDown, group, ungroup, addMask, applyMask, canRasterize, canRevert } = props.ops;
  // The layer in use, or the one whose mask is.
  const owner = () => ownerOf(props.layers, active());
  const maskHere = () => owner() && maskOf(props.layers, owner()!.id);
  // Dragging a layer by its handle onto another puts it above or below that one.
  const [dragging, setDragging] = createSignal<Layer | null>(null);
  const [drop, setDrop] = createSignal<{ id: number; where: "above" | "below" | "inside" } | null>(null);
  const blends = paintBlends.map((b) => ({ value: b, label: b[0].toUpperCase() + b.slice(1).replace("-", " ") }));

  return (
    <Section title="Layers" actions={<>
      <button class="icon-button" title="Add layer" aria-label="Add layer" disabled={!props.canEdit} onClick={() => void add().catch(props.fail)}><Icon name="add" /></button>
      <button class="icon-button" title={withKey(owner()?.kind === "group" ? "Ungroup" : "Group: puts the layer in a new group, to drag others into", "group")}
        aria-label={owner()?.kind === "group" ? "Ungroup" : "Group"} classList={{ on: owner()?.kind === "group" }} disabled={!props.canEdit}
        onClick={() => void (owner()?.kind === "group" ? ungroup() : group()).catch(props.fail)}><Icon name="folder" /></button>
      <button class="icon-button" title="Duplicate layer" aria-label="Duplicate layer" disabled={!props.canEdit || !active()} onClick={() => void duplicate().catch(props.fail)}><Icon name="copy" /></button>
      <button class="icon-button" title={withKey(owner()?.kind === "group" ? "Merge the group into one layer" : "Merge down", "merge-down")} aria-label="Merge down"
        disabled={!props.canEdit || (owner()?.kind !== "group" && !below())} onClick={() => void mergeDown().catch(props.fail)}><Icon name="sort-down" /></button>
      <button class="icon-button" title={active()?.kind === "mask" ? "Delete mask" : "Delete layer"} aria-label={active()?.kind === "mask" ? "Delete mask" : "Delete layer"} disabled={!props.canEdit || !active()} onClick={() => void remove().catch(props.fail)}><Icon name="delete" /></button>
    </>}>
      <div class="paint-layers" role="listbox" aria-label="Layers">
        <For each={topFirst()}>
          {(l) => (
            <div class="paint-layer" role="option" aria-selected={l.id === owner()?.id}
              style={{ "--depth": groupsOf(l).length }}
              classList={{ on: l.id === owner()?.id, hidden: !l.visible, "drop-above": drop()?.id === l.id && drop()!.where === "above",
                "drop-below": drop()?.id === l.id && drop()!.where === "below", "drop-inside": drop()?.id === l.id && drop()!.where === "inside" }}
              onClick={() => props.onActiveLayer(l.id)} onDblClick={() => props.canEdit && setRenaming(l.id)}
              onDragOver={(e) => {
                const moving = dragging();
                if (!moving || moving.id === l.id) return setDrop(null);
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                const share = (e.clientY - box.top) / box.height;
                setDrop({ id: l.id, where: l.kind === "group" && share > 0.25 && (share < 0.75 || !closedGroups().includes(l.id)) ? "inside" : share < 0.5 ? "above" : "below" });
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && drop()?.id === l.id && setDrop(null)}
              onDrop={(e) => {
                e.preventDefault();
                const moving = dragging();
                const at = drop();
                setDrop(null);
                if (moving && at) moveNextTo(moving, l, at.where);
              }}>
              <button class="icon-button" title={l.visible ? "Hide" : "Show"} aria-label={l.visible ? "Hide" : "Show"} disabled={!props.canEdit}
                onClick={(e) => { e.stopPropagation(); change(l, { visible: !l.visible }, l.visible ? "Hide layer" : "Show layer"); }}>
                <Icon name={l.visible ? "visible" : "hidden"} size={14} />
              </button>
              <Show when={l.clip}><span class="paint-layer-clip" title="Clipped to the layer below"><Icon name="paint-clip" size={12} /></span></Show>
              <Show when={l.kind === "group"} fallback={
                <span class="paint-layer-picture" onDblClick={(e) => {
                  if (!isObject(l) || !props.canEdit) return;
                  e.stopPropagation();
                  props.onActiveLayer(l.id);
                  props.tool.object.edit();
                }}><LayerThumb doc={props.doc} id={l.id} version={props.version} on={l.id === props.activeLayer} /></span>
              }>
                <button class="icon-button" title={closedGroups().includes(l.id) ? "Open group" : "Close group"} aria-label={closedGroups().includes(l.id) ? "Open group" : "Close group"}
                  aria-expanded={!closedGroups().includes(l.id)} onClick={(e) => {
                    e.stopPropagation();
                    setClosedGroups((ids) => (ids.includes(l.id) ? ids.filter((id) => id !== l.id) : [...ids, l.id]));
                  }}>
                  <Icon name={closedGroups().includes(l.id) ? "collapsed" : "expanded"} size={14} />
                </button>
                <Icon name="folder" size={16} />
              </Show>
              <Show when={maskOf(props.layers, l.id)}>
                {(m) => (
                  <button class="paint-mask-button" title="Mask: click to paint on it" aria-label={`Mask of ${l.name}`} aria-pressed={m().id === props.activeLayer}
                    onClick={(e) => { e.stopPropagation(); props.onActiveLayer(m().id); }}>
                    <LayerThumb doc={props.doc} id={m().id} version={props.version} on={m().id === props.activeLayer} mask />
                  </button>
                )}
              </Show>
              <Show when={isObject(l)}>
                <span class="paint-layer-clip" title={`This is still ${kindOf(l.object)}: double-click its picture to change it`}><Icon name={{ text: "design-text", shape: "design-rect", picture: "image" }[parseObject(l.object)?.type ?? "shape"]} size={12} /></span>
              </Show>
              <Show when={renaming() === l.id} fallback={<span class="paint-layer-name">{l.name}</span>}>
                <input class="design-field-input design-grow" value={l.name} aria-label="Layer name" ref={(el) => requestAnimationFrame(() => el.select())}
                  onBlur={(e) => { setRenaming(null); const v = e.currentTarget.value.trim(); if (v && v !== l.name) change(l, { name: v }, "Rename layer"); }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setRenaming(null); }} />
              </Show>
              <Show when={l.alphaLock}><Icon name="design-opacity" size={12} /></Show>
              <button class="icon-button" title={l.locked ? "Unlock" : "Lock"} aria-label={l.locked ? "Unlock" : "Lock"} disabled={!props.canEdit}
                onClick={(e) => { e.stopPropagation(); change(l, { locked: !l.locked }, l.locked ? "Unlock layer" : "Lock layer"); }}>
                <Icon name={l.locked ? "lock" : "unlock"} size={14} />
              </button>
              <Show when={props.canEdit}>
                <button class="icon-button paint-layer-grip" draggable={true} title="Drag to move the layer" aria-label="Move layer"
                  onClick={(e) => e.stopPropagation()}
                  onDragStart={(e) => {
                    setDragging(l);
                    e.dataTransfer!.effectAllowed = "move";
                    e.dataTransfer!.setData("application/x-makework-paint-layer", String(l.id));
                    const row = e.currentTarget.closest(".paint-layer") as HTMLElement | null;
                    if (row) e.dataTransfer!.setDragImage(row, row.offsetWidth - 12, row.offsetHeight / 2);
                  }}
                  onDragEnd={() => { setDragging(null); setDrop(null); }}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    props.onActiveLayer(l.id);
                    move(e.key === "ArrowUp" ? 1 : -1);
                  }}>
                  <Icon name="grip" size={12} />
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={canRasterize() || canRevert()}>
        <div class="paint-tool-buttons">
          <Show when={owner() && isObject(owner()!)}>
            <button class="mw-button mw-box" disabled={!props.canEdit} onClick={() => props.tool.object.edit()}>Edit</button>
          </Show>
          <Show when={canRasterize()}>
            <button class="mw-button mw-box" disabled={!props.canEdit || owner()?.locked} title={owner()?.kind === "group" ? "Make one layer of the group to paint on. Its layers are kept, to go back to." : "Make pixels of it to paint on. It can be made editable again."}
              onClick={() => props.tool.object.rasterize()}>Rasterize</button>
          </Show>
          <Show when={canRevert()}>
            <button class="mw-button mw-box" disabled={!props.canEdit || owner()?.locked} title={`Back to ${owner()?.wasGroup ? "the group's layers" : "the editable original"}. What was painted on it since is lost (undo brings it back).`}
              onClick={() => props.tool.object.revert()}>{owner()?.wasGroup ? "Revert to group" : "Revert to editable"}</button>
          </Show>
        </div>
      </Show>
      <Show when={props.tool.object.link}>{(link) => <>
        <p class="paint-hint">{link().gone ? "The file it is from is gone. The last version is kept." : `From ${link().from}.`}</p>
        <Show when={!link().gone}>
          <Checkbox label="Follow new versions" checked={link().follows} disabled={!props.canEdit} onChange={link().setFollows} />
          <button class="mw-button mw-box" onClick={() => link().show()}>Show in {link().from}</button>
        </Show>
      </>}</Show>
      <Show when={active()?.kind === "mask"}><p class="paint-hint">Painting on the mask: the brush shows the layer, the eraser hides it.</p></Show>
      <Show when={owner()}>
        {(l) => (
          <div class="design-paint paint-layer-options">
            <Select class="design-grow" label="Blend" value={l().blend} options={blends} disabled={!props.canEdit}
              onChange={(blend) => change(l(), { blend }, "Change blend")} />
            <NumberField label="%" title="Layer opacity (%)" value={l().opacity} min={0} max={1} scale={100} decimals={0}
              onCommit={(v) => change(l(), { opacity: v }, "Change opacity")} />
            <button class="icon-button" classList={{ on: l().clip }} title={withKey("Clip to the layer below: shows only where that has paint", "clip")} aria-label="Clip to the layer below"
              aria-pressed={l().clip} disabled={!props.canEdit} onClick={() => change(l(), { clip: !l().clip }, l().clip ? "Stop clipping" : "Clip to the layer below")}>
              <Icon name="paint-clip" />
            </button>
            <button class="icon-button" classList={{ on: !!maskHere() }} title={maskHere() ? "Paint on the mask" : "Add a mask, from the selection if there is one"}
              aria-label={maskHere() ? "Paint on the mask" : "Add a mask"} disabled={!props.canEdit} onClick={() => void addMask(props.selectedArea()).catch(props.fail)}>
              <Icon name="paint-layer-mask" />
            </button>
            <Show when={l().kind === "layer" && !isObject(l()) && maskHere()}>
              <button class="icon-button" title="Apply the mask: clears what it hides for good" aria-label="Apply the mask" disabled={!props.canEdit}
                onClick={() => void applyMask().catch(props.fail)}><Icon name="check" /></button>
            </Show>
            <button class="icon-button" classList={{ on: l().alphaLock }} title="Paint only where the layer already has paint" aria-label="Lock transparency"
              aria-pressed={l().alphaLock} disabled={!props.canEdit} onClick={() => change(l(), { alpha_lock: !l().alphaLock }, "Lock transparency")}>
              <Icon name="design-opacity" />
            </button>
            <button class="icon-button" classList={{ on: layerCredits(l()).length > 0 }} title={creditsTitle(l())} aria-label="Credits" disabled={!props.canEdit}
              onClick={() => setCrediting({ ...l() })}><Icon name="info" /></button>
            <button class="icon-button" title="Move up" aria-label="Move up" disabled={!props.canEdit} onClick={() => move(1)}><Icon name="sort-up" /></button>
            <button class="icon-button" title="Move down" aria-label="Move down" disabled={!props.canEdit} onClick={() => move(-1)}><Icon name="sort-down" /></button>
          </div>
        )}
      </Show>
      <Show when={crediting()} keyed>{(l) =>
        <CreditsDialog name={l.name} credits={l.credits} onClose={() => setCrediting(null)} onSave={(credits) => change(l, { credits: JSON.stringify(credits) }, "Change credits")} />
      }</Show>
    </Section>
  );
}

const creditsTitle = (l: Layer) => ["Credits: who made what is on this layer", ...layerCredits(l).map((c) => creditLine(c))].join("\n");

// A small picture of a layer, redrawn when the picture changes.
function LayerThumb(props: { doc: PaintDoc; id: number; version: number; on: boolean; mask?: boolean }) {
  let el!: HTMLCanvasElement;
  const draw = () => {
    const pixels = props.doc.pixels(props.id);
    const c = el?.getContext("2d");
    if (!c) return;
    const k = Math.min(el.width / props.doc.w, el.height / props.doc.h);
    c.clearRect(0, 0, el.width, el.height);
    c.imageSmoothingEnabled = !props.doc.file.pixelArt;
    if (pixels) c.drawImage(pixels, (el.width - props.doc.w * k) / 2, (el.height - props.doc.h * k) / 2, props.doc.w * k, props.doc.h * k);
  };
  let frame = 0;
  createEffect(() => {
    void props.version;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  });
  onCleanup(() => cancelAnimationFrame(frame));
  return <canvas ref={el} class="paint-layer-thumb" classList={{ on: props.on, mask: props.mask }} width={40} height={30} />;
}
