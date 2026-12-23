// The LoRAs used with a model, and those offered to add, for pictures and videos alike.
import { For, Show, createSignal } from "solid-js";
import type { ImageLora, ImageModelInfo } from "../../../core/imageGen";
import { Icon } from "../../../theme/icons";
import SearchField from "../../../ui/SearchField";
import { NumberField } from "../design/fields";
import { otherVersion, type SampledModel } from "./sampling";

export default function LoraList(props: {
  used: ImageLora[]; onUsed(next: ImageLora[]): void;
  // Every model offered; only its LoRAs show.
  models: ImageModelInfo[]; model: SampledModel | undefined;
  // Leaves out those of other families rather than showing them turned off.
  ownOnly?: boolean;
  onWord(word: string): void;
  // Gives a LoRA the newest result as its picture; missing while there is none.
  onPicture?: (id: string) => void; picturing?: string | null;
}) {
  const family = () => props.model?.family ?? null;
  const loras = () => props.models.filter((m) => m.kind === "lora" && (!props.ownOnly || m.family === family()));
  const infoOf = (id: string) => props.models.find((m) => m.kind === "lora" && m.id === id);
  // Those of the model's family first, found by name, base model or trigger words.
  const [query, setQuery] = createSignal("");
  const choices = () => {
    const words = query().toLowerCase().split(/\s+/).filter(Boolean);
    return loras()
      .filter((m) => !props.used.some((l) => l.model === m.id))
      .filter((m) => words.every((w) => [m.id, m.baseModel, ...m.trainedWords].some((t) => t.toLowerCase().includes(w))))
      .toSorted((a, b) => Number(b.family === family()) - Number(a.family === family()) || a.id.localeCompare(b.id));
  };
  return (
    <>
      <For each={props.used}>
        {(lora, i) => {
          const info = () => infoOf(lora.model);
          return (
            <div class="paint-generate-lora mw-box" classList={{ incompatible: info()?.family !== family() }}>
              <LoraPicture picture={info()?.picture} />
              <span class="paint-generate-lora-name" title={info() ? info()!.baseModel : "Not offered now"}>{lora.model}</span>
              <Show when={props.onPicture && info()}>
                <button class="icon-button" title="Use the newest result as its picture" aria-label="Use the newest result as its picture"
                  disabled={props.picturing === lora.model} onClick={() => props.onPicture?.(lora.model)}>
                  <Show when={props.picturing === lora.model} fallback={<Icon name="image" size={14} />}><span class="mw-spinner" /></Show>
                </button>
              </Show>
              <NumberField label="Weight" title="How strongly the LoRA shows" value={lora.weight} min={-2} max={2} decimals={2} step={0.05}
                onCommit={(v) => props.onUsed(props.used.map((l, j) => (j === i() ? { ...l, weight: v } : l)))} />
              <button class="icon-button" title="Take the LoRA away" aria-label="Take the LoRA away"
                onClick={() => props.onUsed(props.used.filter((_, j) => j !== i()))}><Icon name="close" size={14} /></button>
              <Show when={otherVersion(info(), props.model)}>
                <p class="paint-hint warning">Made for {info()!.version}, not {props.model!.version}: it may do little here. Look for one made for this version.</p>
              </Show>
              <Show when={info()?.trainedWords.length}>
                <div class="paint-generate-words">
                  <For each={info()!.trainedWords}>
                    {(word) => <button class="paint-generate-word mw-box" title="Add to the prompt" onClick={() => props.onWord(word)}>{word}</button>}
                  </For>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={loras().length}>
        <details class="paint-lora-browser">
          <summary>Add a LoRA ({loras().length})</summary>
          <SearchField placeholder="Search LoRAs" label="Search LoRAs" value={query()} onInput={setQuery} />
          <div class="paint-lora-grid">
            <For each={choices()} fallback={<p class="paint-hint">No LoRA matches.</p>}>
              {(m) => (
                <button class="paint-lora-card mw-box" disabled={m.family !== family()}
                  title={m.family === family() ? `Add ${m.id} (${m.baseModel})` : `${m.id} is for ${m.baseModel}, not this model`}
                  onClick={() => props.onUsed([...props.used, { model: m.id, weight: 1 }])}>
                  <LoraPicture picture={m.picture} />
                  <span class="paint-lora-card-name">{m.id}</span>
                  <span class="paint-lora-card-base">{[m.baseModel, ...(m.sources ?? [])].join(" · ")}</span>
                </button>
              )}
            </For>
          </div>
        </details>
      </Show>
    </>
  );
}

function LoraPicture(props: { picture?: string }) {
  return (
    <span class="paint-lora-picture">
      <Show when={props.picture} fallback={<Icon name="image" size={16} />}>{(src) => <img src={src()} alt="" loading="lazy" />}</Show>
    </span>
  );
}
