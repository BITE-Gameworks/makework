// Things to start from in an empty channel: each makes something small to change and play with.
import { For, createSignal } from "solid-js";
import { Icon } from "../theme/icons";

export interface Starter { label: string; hint: string; icon: string; run(): Promise<unknown> }

export default function StarterTiles(props: { starters: Starter[]; disabled: boolean; onError(e: unknown): void }) {
  const [making, setMaking] = createSignal<Starter | null>(null);
  const start = async (starter: Starter) => {
    setMaking(starter);
    try {
      await starter.run();
    } catch (e) {
      props.onError(e);
    } finally {
      setMaking(null);
    }
  };
  return (
    <div class="mw-starters">
      <For each={props.starters}>{(starter) =>
        <button type="button" class="mw-choice mw-box mw-starter" disabled={props.disabled || !!making()} onClick={() => void start(starter)}>
          <Icon name={starter.icon} size={26} />
          <strong>{starter.label}</strong>
          <span>{making() === starter ? "Making it…" : starter.hint}</span>
        </button>
      }</For>
    </div>
  );
}
