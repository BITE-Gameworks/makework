import { For, Show, createSignal } from "solid-js";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";

export function ModelList(props: { models: string[] }) {
  return (
    <ul class="ai-check-models" aria-label="Offered models" tabIndex={0}>
      <For each={props.models}>{(model) => <li>{model}</li>}</For>
    </ul>
  );
}

export default function OfferedModels(props: { models: string[] }) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="ai-check">
      <Show when={props.models.length} fallback={<span class="hint">No models in it yet.</span>}>
        <Disclosure class="ai-check-toggle" open={open()} onToggle={() => setOpen(!open())}>
          {props.models.length} {props.models.length === 1 ? "model" : "models"}
        </Disclosure>
        <Collapse open={open()}><ModelList models={props.models} /></Collapse>
      </Show>
    </div>
  );
}
