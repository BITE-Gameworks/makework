import { Show, createSignal, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { EffectKind } from "./effectSettings";
import { surprise, type Mix, type Surprise } from "./surprise";

// A random mix of effects on the work, tried until it is kept or taken back.
export default function SurpriseMe(props: {
  // The effects on the work, tried ones included.
  effects: readonly unknown[];
  mixes: Mix[]; kindOf(type: string): EffectKind | undefined; disabled: boolean;
  // Shows a mix on the work; null takes it back.
  onTry(mix: Surprise | null): void;
  onKeep(mix: Surprise): void;
}) {
  const [tried, setTried] = createSignal<Surprise | null>(null);
  let last: string | null = null;
  let before = 0;
  const show = (mix: Surprise | null) => {
    if (tried()) props.onTry(null);
    setTried(mix);
    if (!mix) return;
    before = props.effects.length;
    props.onTry(mix);
  };
  const roll = () => {
    const mix = surprise(props.mixes, (type) => props.kindOf(type), last);
    last = mix?.name ?? null;
    show(mix);
  };
  const keep = () => {
    const mix = tried();
    show(null);
    // Changing one of its settings meanwhile saved it already.
    if (mix && props.effects.length < before + mix.effects.length) props.onKeep(mix);
  };
  onCleanup(() => { if (tried()) props.onTry(null); });
  return (
    <div class="mw-surprise">
      <Show when={tried()} fallback={
        <button class="mw-button mw-box" disabled={props.disabled} title="Tries a random mix of effects" onClick={roll}><Icon name="dice" size={14} />Surprise me</button>
      }>{(mix) => <>
        <span class="muted" role="status">Trying: {mix().name}</span>
        <button class="mw-button primary mw-box" disabled={props.disabled} onClick={keep}><Icon name="check" size={14} />Keep</button>
        <button class="mw-button mw-box" disabled={props.disabled} onClick={roll}><Icon name="dice" size={14} />Roll again</button>
        <button class="mw-button mw-box" onClick={() => show(null)}>Take back</button>
      </>}</Show>
    </div>
  );
}
