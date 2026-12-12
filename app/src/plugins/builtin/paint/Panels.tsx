// The panels beside a project: colors and palettes, the brush, the layers and the background.
import { RemoveBackgroundSection } from "./RemoveBackground";
import { For, Index, Show, createEffect, createSignal } from "solid-js";
import { detailedMessage, userMessage } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import ColorPicker, { ColorPanel } from "../../../ui/ColorPicker";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import { Switch } from "../../../ui/Switch";
import TabUnderline from "../../../ui/TabUnderline";
import { readJson, writeJson } from "../../../core/storage";
import { solidMount } from "../../solid";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import BrushBrowser from "./BrushBrowser";
import { GenerateSection, UpscaleSection, type GenerationHooks } from "./GeneratePanel";
import { BrushPreview } from "./BrushPreview";
import { isPixelTip, type Brush, type BrushSettings } from "./brushes";
import { addBrush, addPalette, paintBlends, removePalette, setBrush, setFile, setPalette } from "./data";
import { type InstalledBrush, type Layer, type PaintFile, type Palette } from "./model";
import { builtInPalettes, colorsOfPixels, parsePalette, toGpl } from "./palettes";
import type { LayerOps } from "./layerOps";
import { makeCanvas, type PaintDoc } from "./raster";
import { brushSlot, saveToolsSoon, setToolSettings, toolSettings, swapColors, useColor } from "./tools";

const brushPanel = "paint-brushes";

export function PaintPanels(props: {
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
  onError(message: string): void;
}) {
  const fail = (e: unknown) => props.onError(userMessage(e));
  // Image generation runs on AI Nodes and nodes, whose own errors say what went wrong.
  const failGenerating = (e: unknown) => props.onError(detailedMessage(e));
  const ai = () => !!props.ctx.ai?.on("image");
  return (
    <div class="design-side-column paint-panels">
      <nav class="settings-tabs design-tabs" aria-label="Panels">
        <For each={panelTabs}>
          {(t) => (
            <button class="settings-tab" classList={{ active: tab() === t.id }} aria-current={tab() === t.id} onClick={() => chooseTab(t.id)}>{t.label}</button>
          )}
        </For>
        <TabUnderline active={tab()} />
      </nav>
      {/* Both stay mounted, so a picture being made carries on while the other tab is shown. */}
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "image"}>
        <Show when={ai()}>
          <GenerateSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
        </Show>
        <UpscaleSection ctx={props.ctx} doc={props.doc} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
        <RemoveBackgroundSection ctx={props.ctx} pixelArt={props.doc.file.pixelArt} generation={props.generation} canEdit={props.canEdit} fail={failGenerating} />
      </div>
      <div class="paint-panel-tab mw-scroll-fade" hidden={tab() !== "paint"}>
        <ColorSection {...props} fail={fail} />
        <BrushSection {...props} fail={fail} />
        <LayersSection {...props} fail={fail} />
        <BackgroundSection {...props} fail={fail} />
      </div>
    </div>
  );
}

type PanelProps = Parameters<typeof PaintPanels>[0] & { fail(e: unknown): void };

type PanelTab = "paint" | "image";
const panelTabs: { id: PanelTab; label: string }[] = [{ id: "paint", label: "Paint" }, { id: "image", label: "Image" }];
const tabKey = "paint.panelTab";
const [tab, setTab] = createSignal<PanelTab>(readJson<string>(tabKey, "paint") === "paint" ? "paint" : "image");
const chooseTab = (id: PanelTab) => {
  setTab(id);
  writeJson(tabKey, id);
};

function ColorSection(props: PanelProps) {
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
  const fromPicture = async () => {
    const c = makeCanvas(props.doc.w, props.doc.h);
    props.doc.composite(c.getContext("2d")!, null, false);
    const colors = colorsOfPixels(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, 256);
    if (!colors) return props.onError("The picture has more than 256 colors: import a palette file instead.");
    if (!colors.length) return props.onError("The picture is empty.");
    const { id } = await addPalette(api, props.ctx.channel.id, `${props.file.name} colors`, colors);
    await setFile(api, props.file.id, { palette_id: id });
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
        <button class="mw-button mw-box design-grow" disabled={!props.canEdit} onClick={() => void fromPicture().catch(props.fail)}>Palette from the picture</button>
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
    <Section title={tool() === "eraser" ? "Eraser" : "Brush"} actions={
      <button class="icon-button" classList={{ on: ctx.isSidePanelOpen(brushPanel) }} title="Browse and install brushes" aria-label="Brushes"
        onClick={browse}><Icon name="paint-brush" /></button>
    }>
      <div class="paint-brush-list" role="listbox" aria-label="Brushes">
        <For each={props.brushes.filter((b) => isPixelTip(b.settings) === props.file.pixelArt || b.key === current().key)}>
          {(b) => (
            <button class="paint-brush-item" classList={{ on: b.key === current().key }} role="option" aria-selected={b.key === current().key}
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
          <p class="design-hint">Built-in brushes stay as they are. <button class="paint-link" disabled={!props.canEdit} onClick={() => void copy().catch(props.fail)}>Make a copy</button> to change one.</p>
        }>
          <BrushSettingsFields settings={current().settings} disabled={!props.canEdit} onChange={change} />
        </Show>
      </Show>
    </Section>
  );
}

function BrushSettingsFields(props: { settings: BrushSettings; disabled: boolean; onChange(patch: Partial<BrushSettings>): void }) {
  const s = () => props.settings;
  const n = (label: string, title: string, key: keyof BrushSettings, o: { min: number; max: number; scale?: number; suffix?: string; decimals?: number }) => (
    <NumberField label={label} title={title} value={s()[key] as number} min={o.min} max={o.max} scale={o.scale} suffix={o.suffix} decimals={o.decimals ?? 0}
      onCommit={(v) => props.onChange({ [key]: v })} />
  );
  return (
    <div class="paint-brush-settings" classList={{ disabled: props.disabled }}>
      <Switch label="Pressure: size" checked={s().pressureSize} disabled={props.disabled} onChange={(on) => props.onChange({ pressureSize: on })} />
      <Switch label="Pressure: opacity" checked={s().pressureFlow} disabled={props.disabled} onChange={(on) => props.onChange({ pressureFlow: on })} />
      <div class="paint-field-grid">
        {n("Min", "Size at the lightest pressure (%)", "minSize", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Flow", "Each dab's opacity (%)", "flow", { min: 0.01, max: 1, scale: 100, suffix: "%" })}
        {n("Spacing", "Space between dabs (% of the size)", "spacing", { min: 0.01, max: 3, scale: 100, suffix: "%" })}
        {n("Hard", "Hardness of a round tip (%)", "hardness", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Angle", "Tip angle", "angle", { min: -180, max: 180, suffix: "°" })}
        {n("Round", "Roundness of the tip (%)", "roundness", { min: 0.05, max: 1, scale: 100, suffix: "%" })}
        {n("Jitter", "Random size changes (%)", "sizeJitter", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Scatter", "Dabs spread off the line (% of the size)", "scatter", { min: 0, max: 3, scale: 100, suffix: "%" })}
        {n("Spin", "Random tip rotation (% of a turn)", "angleJitter", { min: 0, max: 1, scale: 100, suffix: "%" })}
        {n("Steady", "Smoothing: the stroke trails the pointer (%)", "smoothing", { min: 0, max: 0.95, scale: 100, suffix: "%" })}
      </div>
      <Switch label="Follow the stroke's direction" checked={s().followDirection} disabled={props.disabled} onChange={(on) => props.onChange({ followDirection: on })} />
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
  const topFirst = () => [...props.layers].reverse();
  const active = () => props.layers.find((l) => l.id === props.activeLayer) ?? null;
  const renaming = () => props.renamingLayer;
  const setRenaming = (id: number | null) => props.onRenamingLayer(id);

  const { change, add, duplicate, remove, move, moveNextTo, mergeDown } = props.ops;
  // Dragging a layer by its handle onto another puts it above or below that one.
  const [dragging, setDragging] = createSignal<Layer | null>(null);
  const [drop, setDrop] = createSignal<{ id: number; where: "above" | "below" } | null>(null);
  const blends = paintBlends.map((b) => ({ value: b, label: b[0].toUpperCase() + b.slice(1).replace("-", " ") }));

  return (
    <Section title="Layers" actions={<>
      <button class="icon-button" title="Add layer" aria-label="Add layer" disabled={!props.canEdit} onClick={() => void add().catch(props.fail)}><Icon name="add" /></button>
      <button class="icon-button" title="Duplicate layer" aria-label="Duplicate layer" disabled={!props.canEdit || !active()} onClick={() => void duplicate().catch(props.fail)}><Icon name="copy" /></button>
      <button class="icon-button" title="Merge down" aria-label="Merge down" disabled={!props.canEdit || props.layers.indexOf(active()!) < 1} onClick={() => void mergeDown().catch(props.fail)}><Icon name="sort-down" /></button>
      <button class="icon-button" title="Delete layer" aria-label="Delete layer" disabled={!props.canEdit || !active()} onClick={() => void remove().catch(props.fail)}><Icon name="delete" /></button>
    </>}>
      <div class="paint-layers" role="listbox" aria-label="Layers">
        <For each={topFirst()}>
          {(l) => (
            <div class="paint-layer" role="option" aria-selected={l.id === props.activeLayer}
              classList={{ on: l.id === props.activeLayer, hidden: !l.visible, "drop-above": drop()?.id === l.id && drop()!.where === "above",
                "drop-below": drop()?.id === l.id && drop()!.where === "below" }}
              onClick={() => props.onActiveLayer(l.id)} onDblClick={() => props.canEdit && setRenaming(l.id)}
              onDragOver={(e) => {
                const moving = dragging();
                if (!moving || moving.id === l.id) return setDrop(null);
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                setDrop({ id: l.id, where: e.clientY < box.top + box.height / 2 ? "above" : "below" });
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
              <LayerThumb doc={props.doc} layer={l} version={props.version} />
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
      <Show when={active()}>
        {(l) => (
          <div class="design-paint paint-layer-options">
            <Select class="design-grow" label="Blend" value={l().blend} options={blends} disabled={!props.canEdit}
              onChange={(blend) => change(l(), { blend }, "Change blend")} />
            <NumberField label="%" title="Layer opacity (%)" value={l().opacity} min={0} max={1} scale={100} decimals={0}
              onCommit={(v) => change(l(), { opacity: v }, "Change opacity")} />
            <button class="icon-button" classList={{ on: l().alphaLock }} title="Paint only where the layer already has paint" aria-label="Lock transparency"
              aria-pressed={l().alphaLock} disabled={!props.canEdit} onClick={() => change(l(), { alpha_lock: !l().alphaLock }, "Lock transparency")}>
              <Icon name="design-opacity" />
            </button>
            <button class="icon-button" title="Move up" aria-label="Move up" disabled={!props.canEdit} onClick={() => move(1)}><Icon name="sort-up" /></button>
            <button class="icon-button" title="Move down" aria-label="Move down" disabled={!props.canEdit} onClick={() => move(-1)}><Icon name="sort-down" /></button>
          </div>
        )}
      </Show>
    </Section>
  );
}

// A small picture of a layer, redrawn when the picture changes.
function LayerThumb(props: { doc: PaintDoc; layer: Layer; version: number }) {
  let el!: HTMLCanvasElement;
  const draw = () => {
    const pixels = props.doc.pixels(props.layer.id);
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
  return <canvas ref={el} class="paint-layer-thumb" width={40} height={30} />;
}
