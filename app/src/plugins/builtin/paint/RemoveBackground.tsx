// Removing the background of the layer in use (background.ts): automatically with the cut-out model on this device
// while image AI is on, or by the backdrop's color.
import { Show, createResource, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import ColorPicker from "../../../ui/ColorPicker";
import Select from "../../../ui/Select";
import { Switch } from "../../../ui/Switch";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { withoutBackground } from "./background";
import type { GenerationHooks } from "./GeneratePanel";
import { hexOf } from "./keyout";

type Method = "auto" | "color";
interface RemovalSettings { method: Method; color: string; tolerance: number; softness: number; fromEdges: boolean; grow: number; feather: number }

const storageKey = "paint.removeBackground";
const defaults: RemovalSettings = { method: "auto", color: "", tolerance: 12, softness: 10, fromEdges: true, grow: 0, feather: 0 };
const [settings, setSettings] = createStore<RemovalSettings>({ ...defaults, ...readJson<Partial<RemovalSettings>>(storageKey, {}) });
const set = <K extends keyof RemovalSettings>(key: K, value: RemovalSettings[K]) => {
  setSettings(key, value);
  writeJson(storageKey, { ...settings });
};
const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export function RemoveBackgroundSection(props: { ctx: ChannelContext; generation: GenerationHooks; canEdit: boolean; fail(e: unknown): void }) {
  const aiOn = () => !!props.ctx.ai?.on("image");
  const cutout = () => props.ctx.ai!.cutout;
  const method = (): Method => (aiOn() ? settings.method : "color");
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

  const remove = async () => {
    const layer = props.generation.layer();
    if (!layer) return props.fail(new Error("Pick a layer that isn't locked."));
    setBusy(true);
    try {
      await new Promise(requestAnimationFrame);
      const edge = { grow: settings.grow, feather: settings.feather };
      const how = method() === "auto"
        ? { method: "auto" as const, edge }
        : { method: "color" as const, color: settings.color || undefined, tolerance: settings.tolerance, softness: settings.softness, fromEdges: settings.fromEdges, edge };
      const { canvas, color } = await withoutBackground(layer.pixels, how, (rgba) => cutout().mask(rgba));
      if (color) setFound(hexOf(color));
      await props.generation.replaceLayer(canvas, "Remove background", "paint-eraser");
    } catch (e) {
      props.fail(e);
    } finally {
      setBusy(false);
    }
  };

  const ready = () => method() === "color" || cutout().downloaded();
  return (
    <Section title="Remove background">
      <div class="paint-generate">
        <Show when={aiOn()}>
          <Select<Method> label="How" value={method()} onChange={(m) => set("method", m)} options={[
            { value: "auto", label: "Find the subject", detail: "AI" },
            { value: "color", label: "By the backdrop's color" },
          ]} />
        </Show>
        <Show when={method() === "auto" && !cutout().downloaded()}>
          <Show when={download()} fallback={
            <Show when={plan.state === "ready"}>
              <Show when={plan()} fallback={<p class="design-hint">Finding the subject needs a graphics card the app can use (WebGPU). Remove it by its color instead.</p>}>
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
        <Show when={method() === "color"}>
          <div class="paint-background">
            <ColorPicker class="paint-swatch small mw-box" value={settings.color || found() || "#00ff00"} label="Backdrop color"
              style={{ "--swatch": settings.color || found() || "transparent" }} onPick={(c) => set("color", c)} />
            <span class="muted">{settings.color ? settings.color : "The color along the edges"}</span>
            <Show when={settings.color}>
              <button class="icon-button" title="Use the color along the edges" aria-label="Use the color along the edges" onClick={() => set("color", "")}>
                <Icon name="undo" size={14} />
              </button>
            </Show>
          </div>
          <div class="design-grid">
            <NumberField label="Tolerance" title="How different from the backdrop a color may be and still go" min={0} max={100} step={1} decimals={0}
              value={settings.tolerance} onCommit={(v) => set("tolerance", v)} />
            <NumberField label="Blend" title="How gradually colors near the backdrop's fade out" min={0} max={100} step={1} decimals={0}
              value={settings.softness} onCommit={(v) => set("softness", v)} />
          </div>
          <Switch label="Only the backdrop around the subject" checked={settings.fromEdges} onChange={(on) => set("fromEdges", on)} />
        </Show>
        <div class="design-grid">
          <NumberField label="Edge" title="Pixels the edge moves: below 0 cuts off a leftover rim, above 0 takes back too much taken" min={-20} max={20} step={1} decimals={0}
            suffix=" px" value={settings.grow} onCommit={(v) => set("grow", Math.round(v))}
            button={{ label: "No change to the edge", icon: "undo", onClick: () => set("grow", 0), disabled: settings.grow === 0 }} />
          <NumberField label="Feather" title="Pixels the edge fades over" min={0} max={20} step={1} decimals={0}
            suffix=" px" value={settings.feather} onCommit={(v) => set("feather", Math.round(v))}
            button={{ label: "A hard edge", icon: "undo", onClick: () => set("feather", 0), disabled: settings.feather === 0 }} />
        </div>
        <button class="mw-button mw-box paint-generate-run" disabled={!props.canEdit || !ready() || busy()} onClick={() => void remove()}
          title="Clears the background of the layer in use; undo brings it back">
          <Show when={busy()} fallback={<Icon name="paint-eraser" size={15} />}><span class="mw-spinner" /></Show>
          Remove from {props.generation.layer()?.name ?? "the layer"}
        </button>
      </div>
    </Section>
  );
}
