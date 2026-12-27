// Color adjustments of the layer in use, tried live on the picture until applied.
import SearchField from "../../../ui/SearchField";
import { readJson, removeKey, writeJson } from "../../../core/storage";
import { defaultValues, type EffectSetting } from "../media/effectSettings";
import type { InputParameter } from "../media/EffectFields";
import EffectStack from "../media/EffectStack";
import { settingKind, stackedEffect, stepOf, type EffectStep } from "../media/image/effectStack";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import ColorPicker from "../../../ui/ColorPicker";
import Select from "../../../ui/Select";
import { Section } from "../design/fields";
import { changesNothing, neutral, type AdjustKind, type Adjustment, type Adjustments } from "../media/image/adjust";
import { ProgressBar } from "../../../ui/UploadList";
import type { EffectInputs, ImageEffect, EffectValues } from "../../types";
import SliderField from "./SliderField";
import SurpriseMe from "../media/SurpriseMe";
import { pictureMixes } from "../media/surprise";
import { createTryOut } from "../../../ui/tryOut";

export interface AdjustHooks {
  // Shows the layer in use as it would be; null shows it as it is.
  show(a: Adjustment | null): void;
  layerPixels(id: number): ImageData | undefined;
  previewEffect(effect: ImageEffect | undefined, amount: number, values?: EffectValues): void;
  progress(): number | null;
  effectReady(): boolean;
  applyEffect(): Promise<void>;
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

// Drafts from before effects had one format in every channel.
interface OldDraft { label: string; values: EffectValues; amount: number; visible: boolean }
const readDraft = (d: EffectSetting | OldDraft): EffectSetting =>
  ("type" in d ? d : { type: d.label, on: d.visible, values: { ...d.values, amount: d.amount } });

export function EffectsSection(props: {
  layers: { id: number; name: string }[];
  palettes: { id: number; name: string; colors: string[] }[];
  draftKey: string; reason?: string;
  extract(): void; canExtract: boolean; adjust: AdjustHooks; effects?: ImageEffect[]; shown: boolean; disabled: boolean; fail(error: unknown): void;
}) {
  const [category, setCategory] = createSignal("All");
  const [stack, setStack] = createSignal(readJson<(EffectSetting | OldDraft)[]>(props.draftKey, []).map(readDraft));
  const effects = createMemo(() => new Map((props.effects ?? []).map((effect) => [effect.label, { effect, kind: settingKind(effect) }])));
  const resolve = (item: EffectSetting) => effects().get(item.type)?.effect;
  const missing = () => stack().some((item) => {
    if (!item.on) return false;
    const effect = resolve(item);
    return !effect || effect.parameters?.some((field) => {
      const id = Number(item.values[field.key]);
      if (!id) return false;
      if (field.type === "layer") return !props.layers.some((l) => l.id === id);
      if (field.type === "palette") return !props.palettes.some((p) => p.id === id && p.colors.length);
      return false;
    });
  });
  const inputs = ({ effect, values }: EffectStep) => {
    const result: EffectInputs = { layers: {}, palettes: {} };
    for (const field of effect.parameters ?? []) {
      const id = Number(values[field.key]);
      if (!id) continue;
      if (field.type === "layer") {
        const pixels = props.adjust.layerPixels(id);
        if (!pixels) throw new Error("The selected layer is unavailable.");
        result.layers[field.key] = pixels;
      } else if (field.type === "palette") {
        const palette = props.palettes.find((p) => p.id === id);
        if (palette) result.palettes[field.key] = [...palette.colors];
      }
    }
    return result;
  };
  // The stack as it was before a setting was dragged or tried.
  let beforePreview: EffectSetting[] | null = null;
  const updateStack = (items: EffectSetting[]) => {
    setStack(items);
    if (items.length) writeJson(props.draftKey, items);
    else removeKey(props.draftKey);
  };
  const inputOptions = ({ type }: InputParameter) => [
    { value: 0, label: type === "layer" ? "Current input" : "Extract from image" },
    ...(type === "layer" ? props.layers : props.palettes.filter((p) => p.colors.length)).map(({ id, name }) => ({ label: name, value: id })),
  ];
  const categories = createMemo(() => [...new Set((props.effects ?? []).map((effect) => effect.category ?? "Other"))]);
  const [search, setSearch] = createSignal("");
  const [recent, setRecent] = createSignal(readJson<string[]>("paint.recentEffects", []));
  const sample = (canvas: HTMLCanvasElement, effect: ImageEffect) => {
    const ctx = canvas.getContext("2d")!;
    const gradient = ctx.createLinearGradient(0, 0, 48, 24);
    gradient.addColorStop(0, "#172741");
    gradient.addColorStop(1, "#ec9074");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 48, 24);
    ctx.fillStyle = "#fff4c3";
    ctx.beginPath();
    ctx.arc(32, 11, 7, 0, Math.PI * 2);
    ctx.fill();
    // Effects that need a layer or palette keep the plain sample.
    if (effect.parameters?.some((p) => p.type === "layer" || p.type === "palette")) return;
    const image = ctx.getImageData(0, 0, 48, 24);
    try {
      effect.apply(image, 0.5, defaultValues(effect.parameters));
      ctx.putImageData(image, 0, 0);
    } catch {
      // The plain sample stays.
    }
  };
  const effectKey = (e: ImageEffect) => JSON.stringify([e.category, e.label]);
  const visible = createMemo(() => (props.effects ?? []).filter((effect) =>
    (category() === "All" || (effect.category ?? "Other") === category()) && effect.label.toLowerCase().includes(search().trim().toLowerCase())));
  // Effects shown on top of the stack while they are only tried.
  const [tried, setTried] = createSignal<EffectSetting[]>([]);
  const fresh = (effect: ImageEffect): EffectSetting => {
    const { type, parameters } = settingKind(effect);
    return { type, on: true, values: defaultValues(parameters) };
  };
  const tryEffect = (effect: ImageEffect | null | undefined) => setTried(effect ? [fresh(effect)] : []);
  const hover = createTryOut<ImageEffect>(tryEffect);
  const choose = (effect: ImageEffect) => {
    hover.stop();
    writeJson("paint.recentEffects", setRecent([effectKey(effect), ...recent().filter((key) => key !== effectKey(effect))].slice(0, 4)));
    updateStack([...stack(), fresh(effect)]);
  };
  const [busy, setBusy] = createSignal(false);
  const reset = () => updateStack([]);
  createEffect(() => {
    const enabled = props.shown && !props.disabled && !busy() && !missing();
    const effect = enabled ? stackedEffect([...stack(), ...tried()].flatMap((item) => {
      const effect = resolve(item);
      return effect ? [stepOf(effect, item)] : [];
    }), inputs) : undefined;
    props.adjust.previewEffect(effect, 1);
  });
  onCleanup(() => props.adjust.previewEffect(undefined, 0));
  const apply = async () => {
    if (!props.adjust.effectReady() || busy()) return;
    const pending = props.adjust.applyEffect();
    setBusy(true);
    try {
      await pending;
      reset();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Show when={props.effects?.length} fallback={<p class="paint-hint">No effects available.</p>}>
      <Section title="Effects">
        <div class="paint-video">
          <Select label="Category" value={category()} disabled={busy()}
            options={[{ value: "All", label: "All effects" }, ...categories().map((label) => ({ label, value: label }))]}
            onChange={setCategory} />
          <SearchField label="Search effects" placeholder="Search effects" value={search()} onInput={setSearch} />
          <Show when={!search() && recent().length}><span class="paint-hint">Recently used</span></Show>
          <div class="paint-effect-picks">
            <For each={search() ? visible().slice(0, 6) : recent().flatMap((key) => visible().filter((e) => effectKey(e) === key))}>
              {(effect) => <button class="mw-button mw-box paint-effect-pick" disabled={busy() || props.disabled} title={effect.category}
                onPointerEnter={() => hover.over(effect)} onPointerLeave={() => hover.stop()} onClick={() => choose(effect)}><canvas width="48" height="24" aria-hidden="true" ref={(canvas) => sample(canvas, effect)} />{effect.label}</button>}
            </For>
            <Show when={!visible().length}><span class="paint-hint">No matching effects</span></Show>
          </div>
          <Select label="Effect" placeholder="Add effect" value={-1}
            disabled={busy() || props.disabled} options={visible().map(({ label }, value) => ({ label, value }))}
            onChange={(value) => choose(visible()[value]!)} onTry={(value) => tryEffect(value === null ? null : visible()[value])} />
          <SurpriseMe effects={stack()} mixes={pictureMixes} kindOf={(type) => effects().get(type)?.kind} disabled={busy() || props.disabled}
            onTry={(mix) => setTried(mix?.effects ?? [])} onKeep={(mix) => updateStack([...stack(), ...mix.effects])} />
          <EffectStack effects={stack()} kindOf={(type) => effects().get(type)?.kind} disabled={busy() || props.disabled} inputs={inputOptions}
            onChange={(items) => { beforePreview = null; updateStack(items); }} onPreview={(items) => { beforePreview ??= stack(); setStack(items); }}
            onCancel={() => { if (beforePreview) setStack(beforePreview); beforePreview = null; }} />
          <Show when={stack().length}><p class="paint-hint">Apply merges the effects that are on into the layer.</p></Show>
          <Show when={props.disabled}><p class="paint-hint">{props.reason}</p></Show>
          <Show when={missing()}><p class="paint-hint">Choose a valid input or remove unavailable effects to preview this stack.</p></Show>
          <div class="design-paint">
            <button class="mw-button primary mw-box design-grow" disabled={props.disabled || busy() || !props.adjust.effectReady()}
              onClick={() => void apply().catch(props.fail)}>{busy() ? "Applying…" : !props.disabled && !missing() && stack().some((s) => s.on) && !props.adjust.effectReady() ? "Preparing preview…" : "Apply"}</button>
            <button class="mw-button mw-box" disabled={busy() || !stack().length} onClick={reset}>Reset</button>
          </div>
          <Show when={props.adjust.progress() !== null}>
            <span class="muted">Preview {Math.floor((props.adjust.progress() ?? 0) * 100)}%</span>
            <ProgressBar value={props.adjust.progress() ?? 0} label="Effect preview" />
          </Show>
          <Show when={category() === "Utility"}>
            <button class="mw-button mw-box" disabled={!props.canExtract || busy() || !!stack().length} onClick={props.extract}>Extract palette</button>
            <p class="paint-hint">To paste as alpha, paste an image and choose Paste as alpha.</p>
          </Show>
        </div>
      </Section>
    </Show>
  );
}
