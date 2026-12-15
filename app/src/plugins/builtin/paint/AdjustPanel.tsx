// Color adjustments of the layer in use, tried live on the picture until applied.
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import ColorPicker from "../../../ui/ColorPicker";
import Select from "../../../ui/Select";
import { Section } from "../design/fields";
import { changesNothing, neutral, type AdjustKind, type Adjustment, type Adjustments } from "./adjust";
import type { ImageEffect } from "../../types";
import SliderField from "./SliderField";

export interface AdjustHooks {
  // Shows the layer in use as it would be; null shows it as it is.
  show(a: Adjustment | null): void;
  filter(effect: ImageEffect, amount: number): Promise<void>;
  apply(): Promise<void>;
}

const kinds: { value: AdjustKind; label: string }[] = [
  { value: "hue", label: "Hue and saturation" }, { value: "light", label: "Brightness and contrast" },
  { value: "levels", label: "Levels" }, { value: "map", label: "Gradient map" },
];

interface Field { key: string; label: string; title: string; min: number; max: number; scale?: number; decimals?: number; step?: number }
const fields: Record<AdjustKind, Field[]> = {
  hue: [
    { key: "hue", label: "Hue", title: "Turns every color around the color wheel (degrees)", min: -180, max: 180 },
    { key: "saturation", label: "Saturation", title: "How strong the colors are (%)", min: -1, max: 1, scale: 100 },
    { key: "lightness", label: "Lightness", title: "Toward black or white (%)", min: -1, max: 1, scale: 100 },
  ],
  light: [
    { key: "brightness", label: "Brightness", title: "Darker or lighter (%)", min: -1, max: 1, scale: 100 },
    { key: "contrast", label: "Contrast", title: "Closer to gray, or to black and white (%)", min: -1, max: 1, scale: 100 },
  ],
  levels: [
    { key: "black", label: "Black", title: "This and darker becomes black (0 to 255)", min: 0, max: 254 },
    { key: "gamma", label: "Middle", title: "Below 1 darkens the middle tones, above 1 lightens them", min: 0.1, max: 5, decimals: 2, step: 0.05 },
    { key: "white", label: "White", title: "This and lighter becomes white (0 to 255)", min: 1, max: 255 },
  ],
  map: [{ key: "amount", label: "Amount", title: "How much of the new colors to use (%)", min: 0, max: 1, scale: 100 }],
};

export function AdjustSection(props: { adjust: AdjustHooks; canEdit: boolean; canAdjust: boolean; shown: boolean; fail(e: unknown): void }) {
  const [kind, setKind] = createSignal<AdjustKind>("hue");
  const [values, setValues] = createStore<Adjustments>(structuredClone(neutral));
  const current = createMemo(() => ({ kind: kind(), ...values[kind()] }) as Adjustment);
  // A gradient map changes the picture at once, so it is only tried when picked here.
  const [trying, setTrying] = createSignal(false);
  const live = () => trying() && props.shown && props.canEdit;
  const set = (key: string, value: number | string) => {
    setValues(kind(), { [key]: value });
    setTrying(true);
  };
  const reset = () => {
    setTrying(false);
    setValues(structuredClone(neutral));
  };
  let frame = 0;
  createEffect(() => {
    const a = live() ? current() : null;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => props.adjust.show(a));
  });
  onCleanup(() => {
    cancelAnimationFrame(frame);
    props.adjust.show(null);
  });
  const numbers = () => values[kind()] as unknown as Record<string, number>;

  return (
    <Section title="Adjust colors">
      <div class="paint-video">
        <Select label="Adjustment" value={kind()} options={kinds} onChange={(next) => {
          reset();
          setKind(next);
          setTrying(next === "map");
        }} />
        <Show when={kind() === "map"}>
          <div class="paint-background">
            <ColorPicker class="paint-swatch small mw-box" value={values.map.shadows} label="Dark parts" style={{ "--swatch": values.map.shadows }}
              onPreview={(c) => set("shadows", c)} onPick={(c) => set("shadows", c)} />
            <span class="muted">Dark to light</span>
            <ColorPicker class="paint-swatch small mw-box" value={values.map.highlights} label="Light parts" style={{ "--swatch": values.map.highlights }}
              onPreview={(c) => set("highlights", c)} onPick={(c) => set("highlights", c)} />
          </div>
        </Show>
        <For each={fields[kind()]}>
          {(f) => (
            <SliderField label={f.label} title={f.title} value={numbers()[f.key]!} min={f.min} max={f.max} scale={f.scale} decimals={f.decimals} step={f.step}
              disabled={!props.canEdit || !props.canAdjust} onChange={(v) => set(f.key, v)} />
          )}
        </For>
        <Show when={!props.canAdjust}><p class="paint-hint">Pick a layer to adjust.</p></Show>
        <div class="design-paint">
          <button class="mw-button primary mw-box design-grow" disabled={!live() || !props.canAdjust || changesNothing(current())}
            onClick={() => void props.adjust.apply().then(reset, props.fail)}>Apply</button>
          <button class="mw-button mw-box" disabled={!trying()} onClick={reset}>Reset</button>
        </div>
      </div>
    </Section>
  );
}

export function EffectsSection(props: {
  adjust: AdjustHooks; effects?: ImageEffect[]; disabled: boolean; fail(error: unknown): void;
}) {
  const [index, setIndex] = createSignal(0);
  const [amount, setAmount] = createSignal(0.5);
  const [busy, setBusy] = createSignal(false);
  const current = () => props.effects?.[index()];
  const apply = async () => {
    const effect = current();
    if (!effect || busy()) return;
    setBusy(true);
    try {
      await props.adjust.filter(effect, amount());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Show when={props.effects?.length}>
      <Section title="Effects">
        <div class="paint-video">
          <Select label="Effect" value={index()} options={props.effects!.map(({ label }, value) => ({ label, value }))} onChange={setIndex} />
          <SliderField label="Amount" title="Strength or size (%)" min={0.01} max={1} scale={100} value={amount()} onChange={setAmount} />
          <button class="mw-button primary mw-box" disabled={props.disabled || busy() || !current()}
            onClick={() => void apply().catch(props.fail)}>Apply effect</button>
        </div>
      </Section>
    </Show>
  );
}
