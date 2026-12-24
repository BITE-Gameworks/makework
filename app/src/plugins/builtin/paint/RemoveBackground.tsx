// Removing the background of the layer in use (background.ts): by its shape, by the backdrop's color, or with the
// cut-out model on this device while image AI is on. Changing a setting right after does it again from the layer as it
// was, so the outline can be tuned by eye.
import { Show, createResource, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import ColorPicker from "../../../ui/ColorPicker";
import Select from "../../../ui/Select";
import { Checkbox } from "../../../ui/Checkbox";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { withoutBackground } from "./background";
import type { GenerationHooks } from "./GeneratePanel";
import { makeCanvas } from "./raster";
import { hexOf } from "../media/image/keyout";

type Method = "shape" | "color" | "auto";
interface RemovalSettings { method: Method; color: string; tolerance: number; softness: number; fromEdges: boolean; keepColors: boolean; grow: number; feather: number; smooth: number; holes: boolean }

const storageKey = "paint.removeBackground";
const defaults: RemovalSettings = { method: "shape", color: "", tolerance: 12, softness: 10, fromEdges: true, keepColors: false, grow: 0, feather: 0, smooth: 2, holes: false };
const [settings, setSettings] = createStore<RemovalSettings>({ ...defaults, ...readJson<Partial<RemovalSettings>>(storageKey, {}) });
const set = <K extends keyof RemovalSettings>(key: K, value: RemovalSettings[K]) => {
  setSettings(key, value);
  writeJson(storageKey, { ...settings });
};
const bytesOf = (canvas: HTMLCanvasElement) => new Uint32Array(canvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export function RemoveBackgroundSection(props: { ctx: ChannelContext; generation: GenerationHooks; canEdit: boolean; pixelArt: boolean; fail(e: unknown): void }) {
  const aiOn = () => !!props.ctx.ai?.on("image");
  const cutout = () => props.ctx.ai!.cutout;
  const method = (): Method => (settings.method === "auto" && !aiOn() ? "shape" : settings.method);
  const [plan] = createResource(() => aiOn() && method() === "auto", () => cutout().plan());
  const [download, setDownload] = createSignal<{ share: number; stop: AbortController } | null>(null);
  // The color the edges had last time, shown while no color is picked.
  const [found, setFound] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  const fetchModel = async () => {
    const stop = new AbortController();
    setDownload({ share: 0, stop });
    try {
      await cutout().download((share) => setDownload({ share, stop }), stop.signal);
    } catch (e) {
      if (!stop.signal.aborted) props.fail(e);
    } finally {
      setDownload(null);
    }
  };

  // The last removal: the layer before it, and after, to tell whether it still is as the removal left it.
  let last: { before: HTMLCanvasElement; after: HTMLCanvasElement; name: string } | null = null;
  const untouched = () => {
    const layer = props.generation.layer();
    if (!last || !layer || layer.name !== last.name || layer.pixels.width !== last.after.width || layer.pixels.height !== last.after.height) return false;
    const [now, left] = [bytesOf(layer.pixels), bytesOf(last.after)];
    return now.every((v, i) => v === left[i]);
  };
  // Keeps a setting, and removes the background again with it when that was the last thing done.
  const tune = <K extends keyof RemovalSettings>(key: K, value: RemovalSettings[K]) => {
    set(key, value);
    if (method() !== "auto" && !busy() && untouched()) void remove(last!.before);
    else if (last && !untouched()) last = null;
  };

  const remove = async (from?: HTMLCanvasElement) => {
    const layer = props.generation.layer();
    if (!layer) return props.fail(new Error("Pick a layer that isn't locked."));
    setBusy(true);
    try {
      await new Promise(requestAnimationFrame);
      const edge = { grow: settings.grow, feather: settings.feather };
      const before = makeCanvas(layer.pixels.width, layer.pixels.height);
      before.getContext("2d")!.drawImage(from ?? layer.pixels, 0, 0);
      const picked = method();
      const how = picked === "auto" ? { method: picked, edge }
        : picked === "shape" ? {
          method: picked, tolerance: settings.tolerance, smooth: props.pixelArt ? 0 : settings.smooth, grow: settings.grow, feather: settings.feather,
          holes: settings.holes, hard: props.pixelArt,
        } : { method: "color" as const, color: settings.color || undefined, tolerance: settings.tolerance, softness: settings.softness, fromEdges: settings.fromEdges, keepColors: settings.keepColors, edge };
      const { canvas, color } = await withoutBackground(before, how, (rgba) => cutout().mask(rgba));
      if (color) setFound(hexOf(color));
      await props.generation.replaceLayer(canvas, "Remove background", "paint-eraser");
      const now = props.generation.layer();
      const after = makeCanvas(before.width, before.height);
      if (now) after.getContext("2d")!.drawImage(now.pixels, 0, 0);
      last = now ? { before, after, name: now.name } : null;
    } catch (e) {
      props.fail(e);
    } finally {
      setBusy(false);
    }
  };

  const ready = () => method() !== "auto" || cutout().downloaded();
  return (
    <Section title="Remove background">
      <div class="paint-generate">
        <Select<Method> label="How" value={method()} onChange={(m) => tune("method", m)} options={[
          { value: "shape", label: "By its shape" },
          { value: "color", label: "By the backdrop's color" },
          ...(aiOn() ? [{ value: "auto" as const, label: "Find the subject", detail: "AI" }] : []),
        ]} />
        <Show when={method() === "auto" && !cutout().downloaded()}>
          <Show when={download()} fallback={
            <Show when={plan.state === "ready"}>
              <Show when={plan()} fallback={<p class="design-hint">Finding the subject needs a graphics card the app can use (WebGPU). Remove it by its shape instead.</p>}>
                {(p) => (
                  <>
                    <p class="design-hint">Runs on this device's graphics card, once its model is downloaded.</p>
                    <button class="mw-button mw-box" onClick={() => void fetchModel()}><Icon name="download" size={15} /> Download it ({mb(p().size)})</button>
                  </>
                )}
              </Show>
            </Show>
          }>
            {(d) => (
              <div class="paint-download">
                <ProgressBar value={d().share} label="Downloading the cut-out model" />
                <button class="mw-button mw-box" onClick={() => d().stop.abort()}>Stop</button>
              </div>
            )}
          </Show>
        </Show>
        <Show when={method() === "shape"}>
          <div class="design-grid">
            <NumberField label="Tolerance" title="How different from the backdrop a color may be and still go" min={0} max={100} step={1} decimals={0}
              value={settings.tolerance} onCommit={(v) => tune("tolerance", v)} />
            <Show when={!props.pixelArt}>
              <NumberField label="Smooth" title="Pixels the outline is smoothed over; more loses thin parts" min={0} max={30} step={1} decimals={0}
                suffix=" px" value={settings.smooth} onCommit={(v) => tune("smooth", Math.round(v))} />
            </Show>
          </div>
          <Checkbox label="Also where it shows through" checked={settings.holes} onChange={(on) => tune("holes", on)} />
        </Show>
        <Show when={method() === "color"}>
          <div class="paint-background">
            <ColorPicker class="paint-swatch small mw-box" value={settings.color || found() || "#00ff00"} label="Backdrop color"
              style={{ "--swatch": settings.color || found() || "transparent" }} onPick={(c) => tune("color", c)} />
            <span class="muted">{settings.color ? settings.color : "The color along the edges"}</span>
            <Show when={settings.color}>
              <button class="icon-button" title="Use the color along the edges" aria-label="Use the color along the edges" onClick={() => tune("color", "")}>
                <Icon name="undo" size={14} />
              </button>
            </Show>
          </div>
          <div class="design-grid">
            <NumberField label="Tolerance" title="How different from the backdrop a color may be and still go" min={0} max={100} step={1} decimals={0}
              value={settings.tolerance} onCommit={(v) => tune("tolerance", v)} />
            <NumberField label="Blend" title="How gradually colors near the backdrop's fade out" min={0} max={100} step={1} decimals={0}
              value={settings.softness} onCommit={(v) => tune("softness", v)} />
          </div>
          <Checkbox label="Only the backdrop around the subject" checked={settings.fromEdges} onChange={(on) => tune("fromEdges", on)} />
          <Checkbox label="Keep colors as they are" checked={settings.keepColors} onChange={(on) => tune("keepColors", on)} />
        </Show>
        <div class="design-grid">
          <NumberField label="Grow" title="Pixels the outline moves: below 0 shrinks it, cutting off a leftover rim, above 0 takes back too much taken" min={-20} max={20} step={1} decimals={0}
            suffix=" px" value={settings.grow} onCommit={(v) => tune("grow", Math.round(v))}
            button={{ label: "No change to the edge", icon: "undo", onClick: () => tune("grow", 0), disabled: settings.grow === 0 }} />
          <NumberField label="Feather" title="Pixels the edge fades over" min={0} max={20} step={1} decimals={0}
            suffix=" px" value={settings.feather} onCommit={(v) => tune("feather", Math.round(v))}
            button={{ label: "A hard edge", icon: "undo", onClick: () => tune("feather", 0), disabled: settings.feather === 0 }} />
        </div>
        <button class="mw-button mw-box paint-generate-run" disabled={!props.canEdit || !ready() || busy()} onClick={() => void remove()}
          title="Clears the background of the layer in use; changing a setting after does it again, and undo brings it back">
          <Show when={busy()} fallback={<Icon name="paint-eraser" size={15} />}><span class="mw-spinner" /></Show>
          Remove from {props.generation.layer()?.name ?? "the layer"}
        </button>
      </div>
    </Section>
  );
}
