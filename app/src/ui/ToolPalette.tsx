// An editor's tools: in the view's bar, docked beside what is edited, or floating over it, as icons or with their names.
// How is kept on this device for each kind of editor. The view mounts it twice, in its bar (`at="bar"`) and as the first
// child of its body (`at="body"`, positioned), and it shows in one of them. Styles: plugins/builtin/views.css.
import { For, Show, type JSX } from "solid-js";
import { createStore, type SetStoreFunction } from "solid-js/store";
import { readJson, writeJson } from "../core/storage";
import { narrow } from "../core/ui";
import { Icon } from "../theme/icons";
import type { MenuEntry } from "./contextMenu";

type ToolEvent = MouseEvent & { currentTarget: HTMLButtonElement };
export interface ToolItem {
  id: string; label: string; icon: string;
  // The shortcut, and what the tool does in a few words.
  key?: string; hint?: string;
  // Given for tools that stay on.
  on?: () => boolean;
  disabled?: () => boolean;
  run(event: ToolEvent): void;
}
export interface ToolGroup { label: string; items: ToolItem[] }

type Place = "bar" | "side" | "float";
interface Layout { place: Place; names: boolean; x: number; y: number }

const places: { value: Place; label: string }[] = [
  { value: "bar", label: "In the bar" }, { value: "side", label: "Beside the editor" }, { value: "float", label: "Popped out" },
];
const storageKey = (view: string) => `mw.tools.${view}`;
const layouts = new Map<string, [Layout, SetStoreFunction<Layout>]>();
function layoutOf(view: string) {
  let layout = layouts.get(view);
  if (!layout) {
    layout = createStore<Layout>({ place: "side", names: true, x: 16, y: 56, ...readJson<Partial<Layout>>(storageKey(view), {}) });
    layouts.set(view, layout);
  }
  return layout;
}

export default function ToolPalette(props: {
  view: string; at: "bar" | "body"; groups: ToolGroup[]; openMenu(event: MouseEvent, entries: MenuEntry[]): void;
}) {
  const [layout, setLayout] = layoutOf(props.view);
  const change = (changes: Partial<Layout>) => {
    setLayout(changes);
    writeJson(storageKey(props.view), { ...layout });
  };
  const place = () => (narrow() ? "bar" : layout.place);
  const names = () => layout.names && !narrow();
  const title = (t: ToolItem) => `${t.label}${t.key ? ` (${t.key})` : ""}${t.hint ? `\n${t.hint}` : ""}`;

  const Tools = (own: { group: ToolGroup }): JSX.Element => (
    <div class="view-tools mw-box" role="toolbar" aria-label={own.group.label}>
      <For each={own.group.items}>
        {(t) => (
          <button class="icon-button" classList={{ on: t.on?.() }} title={title(t)} aria-label={t.label} aria-pressed={t.on?.()} disabled={t.disabled?.()}
            data-tool={t.id} onClick={(e) => t.run(e)}>
            <Icon name={t.icon} /><Show when={names()}><span>{t.label}</span></Show>
          </button>
        )}
      </For>
    </div>
  );
  const Controls = () => (
    <Show when={!narrow()}>
      <button class="icon-button" classList={{ on: names() }} title={names() ? "Icons only" : "Show the tools' names"} aria-label="Tool names" aria-pressed={names()}
        onClick={() => change({ names: !names() })}><Icon name="text-left" /></button>
      <button class="icon-button" title="Where the tools are: in the bar, beside the editor or popped out" aria-label="Place of the tools"
        onClick={(e) => props.openMenu(e, places.map((p) => ({ label: p.label, icon: p.value === place() ? "check" : undefined, action: () => change({ place: p.value }) })))}>
        <Icon name="window-new" />
      </button>
    </Show>
  );

  let panel!: HTMLDivElement;
  const drag = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    if (e.button !== 0 || place() !== "float" || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const head = e.currentTarget;
    const body = panel.offsetParent as HTMLElement;
    const from = { x: panel.offsetLeft - e.clientX, y: panel.offsetTop - e.clientY };
    const within = (v: number, room: number) => Math.round(Math.max(0, Math.min(v, room)));
    head.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setLayout({
      x: within(ev.clientX + from.x, body.clientWidth - panel.offsetWidth), y: within(ev.clientY + from.y, body.clientHeight - head.offsetHeight),
    });
    const end = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", end);
      head.removeEventListener("pointercancel", end);
      change({});
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
  };

  return (
    <Show when={props.at === "bar"} fallback={
      <Show when={place() !== "bar"}>
        <div ref={panel} class="mw-tools" classList={{ floating: place() === "float", "mw-box": place() === "float", named: names() }}
          style={place() === "float" ? { left: `min(${layout.x}px, 100% - 80px)`, top: `min(${layout.y}px, 100% - 40px)`, "max-height": `calc(100% - ${layout.y}px)` } : undefined}>
          <div class="mw-tools-head" onPointerDown={drag}>
            <Show when={place() === "float"}><Icon name="grip" size={14} /></Show>
            <Controls />
          </div>
          <div class="mw-tools-list">
            <For each={props.groups}>{(group) => <>
              <Show when={names()}><small>{group.label}</small></Show>
              <Tools group={group} />
            </>}</For>
          </div>
        </div>
      </Show>
    }>
      <Show when={place() === "bar"}>
        <For each={props.groups}>{(group) => <Tools group={group} />}</For>
        <Show when={!narrow()}><div class="view-tools mw-box"><Controls /></div></Show>
      </Show>
    </Show>
  );
}
