// The brush browser (a side panel): the built-in brushes and those installed in the channel, and installing more,
// from image files and GIMP brushes, or from any icon found online, which becomes the brush's tip.
import { addBrush, removeBrush } from "./data";
import { For, Show, createSignal } from "solid-js";
import { userMessage } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import IconSearch from "../../../ui/IconSearch";
import type { ChannelContext } from "../../types";
import { BrushPreview } from "./BrushPreview";
import { parseAbr, parseGbr, type BrushImage } from "./brushFiles";
import { defaultSettings, maskFromImage, type Brush, type BrushSettings } from "./brushes";
import type { InstalledBrush } from "./model";
import { makeCanvas } from "./raster";

// How an installed tip paints at first: a texture stroke, or one stamp after another (icons).
const textureSettings: Partial<BrushSettings> = { tip: "image", spacing: 0.15, angleJitter: 0.1, pressureFlow: true, minSize: 0.4 };
const stampSettings: Partial<BrushSettings> = { tip: "image", spacing: 1.1, pressureSize: false, smoothing: 0.3 };

export default function BrushBrowser(props: {
  ctx: ChannelContext;
  brushes: Brush[];
  installed: InstalledBrush[];
  canEdit: boolean;
  chosen: string;
  onChoose(key: string): void;
  onError(message: string): void;
}) {
  const [query, setQuery] = createSignal("");
  const [tab, setTab] = createSignal<"brushes" | "icons">("brushes");
  const [busy, setBusy] = createSignal(false);
  const [chosen, setChosen] = createSignal(props.chosen);
  let picker!: HTMLInputElement;
  const matching = (list: Brush[]) => list.filter((b) => b.name.toLowerCase().includes(query().trim().toLowerCase()));
  const builtIn = () => matching(props.brushes.filter((b) => b.key.startsWith("builtin:")));
  const installed = () => matching(props.brushes.filter((b) => b.key.startsWith("installed:")));
  const choose = (key: string) => {
    setChosen(key);
    props.onChoose(key);
  };

  const install = async (name: string, mask: HTMLCanvasElement, settings: Partial<BrushSettings>, source: string) => {
    const { id } = await addBrush(props.ctx.api, props.ctx.channel.id, {
      name, tip: mask.toDataURL("image/png"), settings: JSON.stringify({ ...defaultSettings, ...settings }), source,
    });
    choose(`installed:${id}`);
  };

  const installImage = async (brush: BrushImage, source: string) => {
    const image = makeCanvas(brush.width, brush.height);
    const data = new ImageData(brush.width, brush.height);
    brush.alpha.forEach((a, i) => (data.data[i * 4 + 3] = a));
    image.getContext("2d")!.putImageData(data, 0, 0);
    await install(brush.name, maskFromImage(image, brush.width, brush.height), { ...textureSettings, spacing: brush.spacing }, source);
  };

  const fromFiles = async (files: File[]) => {
    setBusy(true);
    try {
      for (const file of files) {
        const name = file.name.replace(/\.[^.]+$/, "");
        if (/\.gbr$/i.test(file.name)) {
          await installImage(parseGbr(new Uint8Array(await file.arrayBuffer())), `GIMP brush ${file.name}`);
        } else if (/\.abr$/i.test(file.name)) {
          for (const brush of parseAbr(new Uint8Array(await file.arrayBuffer()), name)) await installImage(brush, `Photoshop brush ${file.name}`);
        } else if (/^image\//.test(file.type)) {
          const bitmap = await createImageBitmap(file);
          await install(name, maskFromImage(bitmap, bitmap.width, bitmap.height), textureSettings, `Image ${file.name}`);
        } else throw new Error(`${file.name}: brushes come from images (PNG, JPEG, WebP), GIMP brushes (.gbr) or Photoshop brushes (.abr).`);
      }
    } catch (e) {
      props.onError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const fromIcon = async (name: string, svg: string) => {
    setBusy(true);
    try {
      const black = svg.replace(/currentColor/g, "#000");
      const image = new Image();
      image.src = `data:image/svg+xml,${encodeURIComponent(black)}`;
      await image.decode();
      const c = makeCanvas(256, 256);
      c.getContext("2d")!.drawImage(image, 0, 0, 256, 256);
      await install(name.split(":").pop()!.replace(/-/g, " "), maskFromImage(c, 256, 256), stampSettings, `Icon ${name} (iconify.design)`);
      setTab("brushes");
    } catch (e) {
      props.onError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const uninstall = (b: Brush) => void removeBrush(props.ctx.api, b.installedId!).catch((e) => props.onError(userMessage(e)));

  const grid = (list: Brush[], removable: boolean) => (
    <div class="paint-brush-grid">
      <For each={list}>
        {(b) => (
          <div class="paint-brush-card mw-box" classList={{ on: b.key === chosen() }}>
            <button class="paint-brush-pick" title={`Use ${b.name}`} aria-pressed={b.key === chosen()} onClick={() => choose(b.key)}>
              <BrushPreview brush={b} />
              <span>{b.name}</span>
            </button>
            <Show when={removable && props.canEdit}>
              <button class="icon-button" title="Uninstall from the channel" aria-label={`Uninstall ${b.name}`} onClick={() => uninstall(b)}><Icon name="delete" size={14} /></button>
            </Show>
          </div>
        )}
      </For>
    </div>
  );

  return (
    <div class="paint-brush-browser">
      <div class="design-paint">
        <button class="mw-button mw-box" classList={{ primary: tab() === "brushes" }} onClick={() => setTab("brushes")}>Brushes</button>
        <button class="mw-button mw-box" classList={{ primary: tab() === "icons" }} onClick={() => setTab("icons")} disabled={!props.canEdit}
          title="Find a shape online to paint with">From icons</button>
        <button class="mw-button mw-box" disabled={!props.canEdit || busy()} onClick={() => picker.click()}
          title="Install brushes from images (dark or opaque parts paint), GIMP brushes (.gbr) or Photoshop brushes (.abr)">
          <Icon name="upload" size={14} /> From files
        </button>
        <input ref={picker} type="file" multiple hidden accept="image/*,.gbr,.abr"
          onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void fromFiles(files); }} />
      </div>
      <Show when={tab() === "brushes"} fallback={
        <IconSearch canEdit={props.canEdit} pickLabel="Install" onPick={(name, svg) => void fromIcon(name, svg)}
          readOnlyHint="Installing brushes needs the Edit content permission." />
      }>
        <input class="mw-input mw-box" type="search" placeholder="Find a brush" aria-label="Find a brush" value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)} />
        <h4 class="paint-browser-heading">Built in</h4>
        {grid(builtIn(), false)}
        <h4 class="paint-browser-heading">Installed in #{props.ctx.channel.name}</h4>
        <Show when={installed().length} fallback={<p class="design-hint">None yet. Install brushes from files or icons: everyone in the channel gets them.</p>}>
          {grid(installed(), true)}
        </Show>
      </Show>
    </div>
  );
}
