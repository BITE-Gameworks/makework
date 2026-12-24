// A graphics card on the AI Node's page: its memory as a bar, split into the models loaded on it, MakeWork itself and
// the rest, and whether models may use it.
import { For, Show } from "solid-js";
import type { AiNodeCardUse, AiNodeGpu } from "../core/ai/aiNode";
import { Switch } from "../ui/Switch";

interface Part { id: string; kind: AiNodeCardUse["kind"]; label: string; memory: number; estimated: boolean }

// The parts of the bar: each model, then MakeWork, then all other programs as one.
function partsOf(uses: AiNodeCardUse[]): Part[] {
  const others = uses.filter((u) => u.kind === "other");
  return [
    ...uses.filter((u) => u.kind !== "other").map((u) => ({
      id: u.id, kind: u.kind, label: u.note ? `${u.label} (${u.note})` : u.label, memory: u.memory, estimated: !!u.estimated,
    })),
    ...(others.length ? [{ id: "other", kind: "other" as const, label: "Other programs", memory: others.reduce((sum, u) => sum + u.memory, 0), estimated: false }] : []),
  ];
}

export default function CardMemory(props: { card: AiNodeGpu; sizeText: (bytes: number) => string; onUse: (on: boolean) => void }) {
  const parts = () => partsOf(props.card.uses ?? []);
  const share = (memory: number) => `${Math.min(100, (memory / props.card.memory) * 100)}%`;
  const size = (part: Part) => `${part.estimated ? "about " : ""}${props.sizeText(part.memory)}`;
  return (
    <div class="ai-node-gpu" classList={{ off: props.card.on === false }}>
      <div class="ai-node-row">
        <span>{props.card.name}</span>
        <Show when={props.card.on !== undefined}>
          <span class="ai-node-row-end"><Switch label="Use for AI" checked={props.card.on!} onChange={props.onUse}
            title="Whether models may run on this card, from the next time each starts" /></span>
        </Show>
      </div>
      <Show when={props.card.uses && props.card.memory}>
        <div class="ai-node-memory" role="img" aria-label={parts().map((p) => `${p.label}: ${size(p)}`).join(", ") || "Nothing uses it"}>
          <For each={parts()}>{(part) => <span class={part.kind} style={{ width: share(part.memory) }} title={`${part.label}: ${size(part)}`} />}</For>
        </div>
        <div class="ai-node-programs">
          <For each={parts()}>
            {(part) => <><span><span class={`ai-node-memory-key ${part.kind}`} aria-hidden="true" />{part.label}</span><span class="hint">{size(part)}</span></>}
          </For>
        </div>
      </Show>
      <span class="hint">
        {props.card.free !== null ? `${props.sizeText(props.card.free)} free of ${props.sizeText(props.card.memory)}`
          : `${props.sizeText(props.card.memory)}${props.card.uses ? "; this system doesn't tell what other programs use" : ""}`}
      </span>
    </div>
  );
}
