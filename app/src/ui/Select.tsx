import { For, Show, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { Icon } from "../theme/icons";
import Popover from "./Popover";
import { createTryOut } from "./tryOut";
import "./Select.css";

let closeActiveSelect: (() => void) | undefined;

// A cell of a tree row's guide lines, one per level: `pass` a line going on past the row, `branch` a line with an
// elbow to the row, `last` an elbow ending the line, `none` empty.
export type SelectGuide = "pass" | "branch" | "last" | "none";

export interface SelectOption<T> {
  value: T;
  label: string;
  icon?: string;
  swatch?: string;
  disabled?: boolean;
  // Lists shown as a tree: the guide cells before the row, from the top level down.
  guides?: SelectGuide[];
  // Muted text at the row's end.
  detail?: string;
  // What the button shows for this option when `label` is shortened (a tree row's name without its parents).
  selectedLabel?: string;
  // Drawn stronger, e.g. the root of a tree.
  emphasis?: boolean;
}

// A dropdown drawn in the theme, in place of the browser's <select>: a button showing the choice, and the options
// in a popover. Keyboard: arrows, Home/End and Enter or Space; typing a letter jumps to the next option starting with it.
// `search` adds a filter field above long lists (Enter picks the first match).
export default function Select<T extends string | number>(props: {
  value: T | null | undefined;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  onOpen?: () => void;
  label: string;          // for screen readers, and the title
  placeholder?: string;   // shown when the value matches no option ("Mixed")
  class?: string;
  disabled?: boolean;
  prefix?: JSX.Element;
  search?: boolean;
  note?: string;          // something wrong, said above the options
  // Shows what an option would do while the pointer or keyboard rests on it; null takes that back, always before
  // another one or `onChange`.
  onTry?: (value: T | null) => void;
}) {
  const [resting, setResting] = createSignal(false);
  const tryOut = createTryOut<T>((value) => {
    setResting(value !== null);
    props.onTry?.(value);
  });
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  let searchInput: HTMLInputElement | undefined;
  const shown = () => {
    const q = query().trim().toLowerCase();
    return q ? props.options.filter((o) => `${o.label} ${o.value}`.toLowerCase().includes(q)) : props.options;
  };
  let button!: HTMLButtonElement;
  let list: HTMLDivElement | undefined;
  // The option marked in the list: it stays where it was while the list fades out after a pick, and while others are tried.
  const marked = createMemo<T | null | undefined>((before) => (open() && !resting() ? props.value : before));
  const chosen = () => props.options.find((o) => o.value === props.value);
  const items = () => (list ? optionsIn(list) : []);

  const closeActive = () => close(false);
  const show = () => {
    if (props.disabled) return;
    closeActiveSelect?.();
    closeActiveSelect = closeActive;
    setQuery("");
    setOpen(true);
    props.onOpen?.();
    requestAnimationFrame(() => {
      if (list) focusSelected(list);
      searchInput?.focus();
    });
  };
  const close = (refocus = true) => {
    tryOut.stop();
    setOpen(false);
    if (closeActiveSelect === closeActive) closeActiveSelect = undefined;
    if (refocus) button.focus();
  };
  onCleanup(() => {
    if (closeActiveSelect === closeActive) closeActiveSelect = undefined;
  });
  const pick = (o: SelectOption<T>) => {
    if (o.disabled) return;
    close();
    if (o.value !== props.value) props.onChange(o.value);
  };

  return (
    <div class={`mw-popover-anchor mw-select ${props.class ?? ""}`}>
      <button ref={button} type="button" class="mw-select-button mw-box" title={props.label} aria-label={props.label}
        aria-haspopup="listbox" aria-expanded={open()} disabled={props.disabled}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={() => (open() ? close() : show())}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            show();
          }
        }}>
        {props.prefix}
        <Show when={chosen()?.swatch} fallback={<Show when={chosen()?.icon}><Icon name={chosen()!.icon!} size={14} /></Show>}>
          <span class="mw-select-swatch" style={{ background: chosen()?.swatch }} />
        </Show>
        <span class="mw-select-value" classList={{ placeholder: !chosen() }}>{chosen()?.selectedLabel ?? chosen()?.label ?? props.placeholder ?? ""}</span>
        <Icon name="expanded" size={12} />
      </button>
      <Popover open={open()} onClose={() => close(false)} label={props.label} placement="below">
        <Show when={props.note}><p class="mw-select-note mw-model-away">{props.note}</p></Show>
        <Show when={props.search}>
          <input ref={searchInput} class="mw-input mw-box mw-select-search" type="search" placeholder="Search"
            aria-label={`Search ${props.label}`} value={query()} onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); items()[0]?.focus(); }
              else if (e.key === "Enter") { e.preventDefault(); const first = shown().find((o) => !o.disabled); if (first) pick(first); }
              else if (e.key === "Escape") { e.stopPropagation(); close(); }
            }} />
        </Show>
        <SelectList ref={(element) => (list = element)} options={shown()} value={marked()} label={props.label} filtered={!!query().trim()}
          minWidth={Math.max(120, button?.offsetWidth ?? 0) - 14} onPick={pick} onLeave={() => close(false)} onRest={props.onTry && ((o) => (o && !o.disabled && o.value !== marked() ? tryOut.over(o.value) : tryOut.stop()))} />
      </Popover>
    </div>
  );
}

const optionsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLButtonElement>(".mw-menu-item:not(:disabled)")];

// Gives the keyboard to a list that just showed, at its chosen option.
export function focusSelected(list: HTMLElement): void {
  const selected = list.querySelector<HTMLButtonElement>(".mw-menu-item.selected");
  selected?.scrollIntoView({ block: "nearest" });
  (selected ?? optionsIn(list)[0])?.focus();
}

// A Select's options, also for a list something else opens (a web page's own, plugins/streamedPages.tsx).
export function SelectList<T extends string | number>(props: {
  options: SelectOption<T>[];
  value: T | null | undefined;
  label: string;
  minWidth?: number;
  filtered?: boolean;
  onPick: (option: SelectOption<T>) => void;
  // Tab leads out of it.
  onLeave: () => void;
  // The option the pointer or keyboard is on, null once it leaves the list.
  onRest?: (option: SelectOption<T> | null) => void;
  ref?: (list: HTMLDivElement) => void;
}) {
  let list!: HTMLDivElement;
  const onKey = (e: KeyboardEvent) => {
    const all = optionsIn(list);
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (j: number) => all[Math.max(0, Math.min(all.length - 1, j))]?.focus();
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Tab") return props.onLeave();
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const next = [...all.slice(i + 1), ...all.slice(0, i + 1)].find((b) => b.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      next?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div ref={(element) => { list = element; props.ref?.(element); }} class="mw-select-list mw-scroll-fade" role="listbox" tabIndex={-1} aria-label={props.label}
      style={{ "min-width": `${props.minWidth ?? 120}px` }} onKeyDown={onKey} onPointerLeave={() => props.onRest?.(null)}>
      <For each={props.options}>
        {(o) => (
          <button type="button" class="mw-menu-item" role="option" aria-selected={o.value === props.value}
            classList={{ selected: o.value === props.value, "own-icon": !!o.icon, "mw-select-tree-row": !!o.guides, emphasis: !!o.emphasis }}
            disabled={o.disabled} onPointerEnter={() => props.onRest?.(o)} onFocus={() => props.onRest?.(o)} onClick={() => props.onPick(o)}>
            {/* A filtered list loses the tree's shape: its rows show their full label without guides. */}
            <Show when={!props.filtered && o.guides?.length}>
              <span class="mw-select-guides" aria-hidden="true">
                <For each={o.guides}>{(g) => <span class={`mw-select-guide ${g}`} />}</For>
              </span>
            </Show>
            <Show when={o.swatch} fallback={<Show when={o.icon} fallback={<Icon name="check" size={14} />}><Icon name={o.icon!} size={14} /></Show>}>
              <span class="mw-select-swatch" style={{ background: o.swatch }} />
            </Show>
            <Show when={o.detail || o.guides} fallback={o.label}>
              <span class="mw-select-label">{props.filtered ? o.selectedLabel ?? o.label : o.label}</span>
              <Show when={o.detail}><span class="mw-select-detail">{o.detail}</span></Show>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}
