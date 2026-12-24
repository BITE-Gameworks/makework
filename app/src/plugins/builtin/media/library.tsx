// The left side of a channel with timelines: which are open, their tabs, and the list of them.
import { For, Show, createEffect, createSignal, untrack, type JSX } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import type { ChannelContext } from "../../types";
import TabClose from "../code/TabClose";

export interface TimelineName { id: number; name: string }

// The open timelines, remembered on this device, and the one in front.
export function createOpenTimelines<T extends TimelineName>(ctx: ChannelContext, options: { key: string; timelines(): T[]; loaded(): boolean }) {
  const key = `${options.key}.open.${ctx.workspace.id}.${ctx.channel.id}`;
  const [open, setOpen] = createSignal<number[]>(readJson(key, []));
  const [active, setActive] = createSignal<number | null>(readJson(`${key}.active`, open()[0] ?? null));
  createEffect(() => writeJson(key, open()));
  createEffect(() => writeJson(`${key}.active`, active()));
  const find = (id: number | null) => options.timelines().find((t) => t.id === id);
  createEffect(() => {
    if (!options.loaded()) return;
    const live = open().filter((id) => find(id));
    if (live.length !== open().length) setOpen(live);
    if (active() !== null && !live.includes(active()!)) setActive(live.at(-1) ?? null);
  });
  const show = (id: number) => {
    if (!open().includes(id)) setOpen([...open(), id]);
    setActive(id);
  };
  createEffect(() => {
    const target = ctx.target();
    const id = target?.kind === "timeline" ? Number(target.id) : null;
    if (id !== null && find(id)) untrack(() => show(id));
  });
  return {
    open, active, setActive, find, show, current: () => find(active()),
    close(id: number) {
      const list = open().filter((x) => x !== id);
      setOpen(list);
      if (active() === id) setActive(list.at(-1) ?? null);
    },
  };
}
export type OpenTimelines<T extends TimelineName> = ReturnType<typeof createOpenTimelines<T>>;

export function TimelineTabs<T extends TimelineName>(props: { timelines: OpenTimelines<T>; onMenu(e: MouseEvent, id: number): void; children?: JSX.Element }) {
  const t = props.timelines;
  return (
    <div class="code-tabs-row">
      {props.children}
      <div class="code-tabs mw-scroll-fade">
        <For each={t.open()}>{(id) => <Show when={t.find(id)}>{(timeline) =>
          <button classList={{ "code-tab": true, active: t.active() === id }} onClick={() => t.setActive(id)} onAuxClick={(e) => e.button === 1 && t.close(id)}
            onContextMenu={(e) => props.onMenu(e, id)}>
            <Icon name="columns" size={14} /><span class="media-tab-name" title={timeline().name}>{timeline().name}</span>
            <TabClose onClose={() => t.close(id)}><Icon name="close" size={12} /></TabClose>
          </button>}</Show>}</For>
      </div>
    </div>
  );
}

// A field in a list row that renames its thing. Escape leaves the name as it was.
export function RenameInput(props: { value: string; onDone(name: string | null): void }) {
  let left = false;
  const done = (name: string | null) => {
    if (left) return;
    left = true;
    props.onDone(name?.trim() || null);
  };
  return <input class="code-rename" value={props.value} aria-label="Name" ref={(el) => requestAnimationFrame(() => el.select())}
    onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget.value); if (e.key === "Escape") done(null); }}
    onBlur={(e) => done(e.currentTarget.value)} onClick={(e) => e.stopPropagation()} />;
}

export function TimelineList<T extends TimelineName>(props: {
  timelines: T[]; active: number | null; renaming: number | null; canEdit: boolean;
  onOpen(id: number): void; onNew(): void; onMenu(e: MouseEvent, id: number): void; onRename(id: number | null): void; onRenamed(id: number, name: string): void;
}) {
  return <>
    <div class="code-explorer-head">
      <span>Timelines</span>
      <button class="icon-button" title="New timeline" aria-label="New timeline" disabled={!props.canEdit} onClick={() => props.onNew()}><Icon name="add" /></button>
    </div>
    <div class="code-tree media-timelines" role="tree" aria-label="Timelines">
      <For each={props.timelines} fallback={<p class="code-hint">No timelines yet.</p>}>{(t) =>
        <div class="code-tree-item" classList={{ selected: props.active === t.id }} style={{ "--depth": 0 }} role="treeitem"
          onClick={() => props.onOpen(t.id)} onContextMenu={(e) => props.onMenu(e, t.id)} onDblClick={() => props.canEdit && props.onRename(t.id)}>
          <Icon name="columns" size={15} />
          <Show when={props.renaming === t.id} fallback={<span class="code-tree-name">{t.name}</span>}>
            <RenameInput value={t.name} onDone={(name) => { props.onRename(null); if (name) props.onRenamed(t.id, name); }} />
          </Show>
        </div>
      }</For>
    </div>
  </>;
}
