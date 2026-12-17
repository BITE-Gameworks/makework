import { Index, Show, createSignal, type JSX } from "solid-js";
import { Icon } from "../theme/icons";

// A list of stacked steps, run top to bottom, like a layer list: each row shows or hides its step, selects it,
// removes it, and moves by its grip (drag, or arrow keys). Styled in views.css.
export default function StackList<T>(props: {
  items: T[];
  selected: number;
  label(item: T): JSX.Element;
  visible(item: T): boolean;
  onSelect(index: number): void;
  onToggle(index: number): void;
  onRemove(index: number): void;
  onMove(from: number, to: number): void;
  disabled?: boolean;
  noun?: string;
}) {
  const noun = () => props.noun ?? "effect";
  const [dragging, setDragging] = createSignal<number>();
  const [drop, setDrop] = createSignal<number>();
  return (
    <div class="mw-stack">
      <Index each={props.items}>{(item, i) => (
        <div class="mw-stack-row" classList={{ on: props.selected === i, hidden: !props.visible(item()),
          "drop-above": drop() === i, "drop-below": drop() === i + 1 && i === props.items.length - 1 }}
          onDragOver={(e) => {
            if (dragging() === undefined) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            setDrop(i + Number(e.clientY > rect.top + rect.height / 2));
          }}
          onDrop={(e) => {
            const from = dragging(), at = drop();
            if (from === undefined || at === undefined) return;
            e.preventDefault();
            const to = at > from ? at - 1 : at;
            if (to !== from) props.onMove(from, to);
            setDragging(undefined);
            setDrop(undefined);
          }}>
          <button class="icon-button" disabled={props.disabled} title={props.visible(item()) ? `Turn ${noun()} off` : `Turn ${noun()} on`}
            aria-label={props.visible(item()) ? `Hide ${noun()}` : `Show ${noun()}`} onClick={() => props.onToggle(i)}>
            <Icon name={props.visible(item()) ? "visible" : "hidden"} size={14} />
          </button>
          <button class="mw-stack-name" aria-pressed={props.selected === i} onClick={() => props.onSelect(i)}>{props.label(item())}</button>
          <button class="icon-button" title={`Remove ${noun()}`} aria-label={`Remove ${noun()}`} disabled={props.disabled} onClick={() => props.onRemove(i)}>
            <Icon name="remove" size={14} />
          </button>
          <Show when={!props.disabled}>
            <button class="icon-button mw-stack-grip" draggable={true} title={`Drag to move the ${noun()}`} aria-label={`Move ${noun()}`}
              onDragStart={(e) => {
                setDragging(i);
                e.dataTransfer!.effectAllowed = "move";
                e.dataTransfer!.setData("application/x-makework-stack", String(i));
                const row = e.currentTarget.parentElement!;
                e.dataTransfer!.setDragImage(row, row.offsetWidth - 12, row.offsetHeight / 2);
              }}
              onDragEnd={() => { setDragging(undefined); setDrop(undefined); }}
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                e.preventDefault();
                const to = i + (e.key === "ArrowUp" ? -1 : 1);
                if (to >= 0 && to < props.items.length) props.onMove(i, to);
              }}>
              <Icon name="grip" size={12} />
            </button>
          </Show>
        </div>
      )}</Index>
    </div>
  );
}
