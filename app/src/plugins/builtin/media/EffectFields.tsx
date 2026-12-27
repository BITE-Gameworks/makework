import { For, Match, Show, Switch } from "solid-js";
import { Icon } from "../../../theme/icons";
import ColorPicker from "../../../ui/ColorPicker";
import Select from "../../../ui/Select";
import type { EffectParameter, EffectValues } from "../../types";
import { defaultValues, shownDecimals, type EffectKind, type NumberParameter } from "./effectSettings";
import Slider from "./Slider";

export type InputParameter = Extract<EffectParameter, { type: "layer" | "palette" }>;

export interface KeyedSettings { state(key: string): KeyState; toggle(key: string): void }
export type KeyState = "none" | "some" | "here";

export function KeyButton(props: { label: string; state: KeyState; disabled: boolean; onToggle(): void }) {
  const title = () => (props.state === "here" ? `Remove the key of ${props.label} here` : `Set a key of ${props.label} here, so it changes over time`);
  return <button type="button" class="media-key-button" classList={{ some: props.state !== "none", here: props.state === "here" }} title={title()} aria-label={title()}
    aria-pressed={props.state === "here"} disabled={props.disabled} onClick={() => props.onToggle()} />;
}

// An effect's presets and settings. `onPreview` shows values while they are dragged and `onChange` keeps them.
export default function EffectFields(props: {
  kind: EffectKind; values: EffectValues; disabled: boolean;
  onChange(values: EffectValues, label: string): void; onPreview(values: EffectValues): void; onCancel(): void;
  // What can be picked for a setting that takes a layer or palette; 0 is its default.
  inputs?(parameter: InputParameter): { value: number; label: string }[];
  // Where settings can change over time: whether one does, and has a key now; and a press on its key button.
  keyed?: KeyedSettings;
}) {
  const fields = () => props.kind.parameters ?? [];
  const valueOf = (p: EffectParameter) => props.values[p.key] ?? p.default;
  const withValue = (key: string, value: string | number) => ({ ...props.values, [key]: value });
  const change = (key: string, value: string | number) => props.onChange(withValue(key, value), props.kind.label);
  const preview = (key: string, value: string | number) => props.onPreview(withValue(key, value));
  return (
    <div class="media-effect-fields">
      <Show when={props.kind.presets?.length ? props.kind.presets : undefined}>{(presets) =>
        <Select label="Preset" placeholder="Choose preset" value={-1} disabled={props.disabled} options={presets().map(({ label }, value) => ({ label, value }))}
          onTry={(i) => (i === null ? props.onCancel() : props.onPreview({ ...defaultValues(fields()), ...presets()[i]!.values }))}
          onChange={(i) => props.onChange({ ...defaultValues(fields()), ...presets()[i]!.values }, `${props.kind.label}: ${presets()[i]!.label}`)} />
      }</Show>
      <For each={fields()}>{(p) => {
        const field = () => <Switch>
          <Match when={p.type === "number" && (p as NumberParameter)}>{(n) =>
            <Slider label={p.label} value={Number(valueOf(p))} min={n().min} max={n().max} step={n().step ?? 1} curved={n().curved} scale={n().scale}
              suffix={n().suffix} decimals={shownDecimals(n())} disabled={props.disabled}
              onCommit={(v) => change(p.key, v)} onPreview={(v) => preview(p.key, v)} onCancel={props.onCancel} />
          }</Match>
          <Match when={p.type === "choice" && p}>{(c) =>
            <div class="media-effect-field"><span title={p.label}>{p.label}</span>
              <Select label={p.label} value={String(valueOf(p))} disabled={props.disabled}
                options={c().options.map((o) => ({ label: o, value: o }))} onChange={(v) => change(p.key, v)}
                onTry={(v) => (v === null ? props.onCancel() : preview(p.key, v))} />
            </div>
          }</Match>
          <Match when={(p.type === "layer" || p.type === "palette") && p}>{(input) =>
            <div class="media-effect-field"><span title={p.label}>{p.label}</span>
              <Select label={p.label} value={Number(valueOf(p))} disabled={props.disabled} options={props.inputs?.(input()) ?? []} onChange={(v: number) => change(p.key, v)} />
            </div>
          }</Match>
          <Match when={p.type === "color"}>
            <div class="media-effect-field"><span title={p.label}>{p.label}</span>
              <ColorPicker class="media-swatch mw-box" value={String(valueOf(p))} label={p.label} disabled={props.disabled} style={{ "--swatch": String(valueOf(p)) }}
                onPreview={(v) => preview(p.key, v)} onPick={(v) => change(p.key, v)} />
            </div>
          </Match>
        </Switch>;
        return <Show when={props.keyed} fallback={field()}>{(keyed) =>
          <div class="media-keyed">{field()}<KeyButton label={p.label} state={keyed().state(p.key)} disabled={props.disabled} onToggle={() => keyed().toggle(p.key)} /></div>
        }</Show>;
      }}</For>
      <Show when={fields().length}>
        <button class="mw-button mw-box" disabled={props.disabled} onClick={() => props.onChange(defaultValues(fields()), "Reset effect")}><Icon name="undo" size={14} />Defaults</button>
      </Show>
    </div>
  );
}
