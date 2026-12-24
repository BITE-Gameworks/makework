import { For, Show, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { ChannelContext, MenuEntry, SourceItem } from "../../types";
import { sourceDrag, sourceRows, type Sources } from "./sources";
import "./sources.css";

// The connected channels with their usable files, under a heading with the button that connects them. Files are
// dragged from here, and opened with a double click.
export default function SourceTree(props: {
  ctx: ChannelContext; sources: Sources; canEdit: boolean; query: string;
  // What the files are called ("sounds"), and what connecting a channel does.
  what: string; hint: string;
  menu(channelId: number, item: SourceItem): MenuEntry[];
  onOpen(channelId: number, item: SourceItem): void; onError(e: unknown): void;
}) {
  // Channels start open and folders closed: the ones here are the other way.
  const [turned, setTurned] = createSignal<ReadonlySet<string>>(new Set());
  const turn = (key: string) => setTurned((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const connections = (e: MouseEvent) => {
    const on = new Set(props.sources.connected().map((c) => c.id));
    props.ctx.openContextMenu(e, props.sources.available().map((c) => ({
      label: c.category ? `${c.category} / ${c.name}` : c.name, icon: on.has(c.id) ? "check" : c.icon, disabled: !props.canEdit,
      action: () => void props.sources.connect(c.id, !on.has(c.id)).catch(props.onError),
    })));
  };
  return (
    <Show when={props.sources.available().length}>
      <div class="code-explorer-head">
        <span>From other channels</span>
        <button class="icon-button" title="Connect a channel to use its files here" aria-label="Connect a channel" onClick={connections}><Icon name="link" /></button>
      </div>
      <div class="code-tree mw-scroll-fade media-sources" role="tree" aria-label="Files from other channels">
        <For each={props.sources.connected()} fallback={<p class="code-hint">{props.hint}</p>}>{(channel) => {
          const open = () => !turned().has(`c${channel.id}`);
          const items = () => props.sources.itemsOf(channel.id);
          const rows = () => sourceRows([...(items()?.values() ?? [])], props.sources.usable, (id) => turned().has(`${channel.id}:${id}`), props.query);
          return <>
            <div class="code-tree-item" style={{ "--depth": 0 }} role="treeitem" aria-expanded={open()} onClick={() => turn(`c${channel.id}`)}
              onContextMenu={(e) => { e.preventDefault(); props.ctx.openContextMenu(e, [
                { label: "Disconnect", icon: "close", disabled: !props.canEdit, action: () => void props.sources.connect(channel.id, false).catch(props.onError) },
              ]); }}>
              <span class="code-chevron" classList={{ open: open() }}><Icon name="collapsed" size={14} /></span>
              <Icon name={channel.icon} size={14} /><span class="code-tree-name">{channel.name}</span>
            </div>
            <Show when={open()}>
              <For each={rows()} fallback={<p class="code-hint">{!items() ? "Loading…" : props.query.trim() ? "No matches." : `No ${props.what} in it yet.`}</p>}>{({ item, depth }) => {
                const folder = item.kind === "folder";
                const key = `${channel.id}:${item.id}`;
                return (
                  <div class="code-tree-item" style={{ "--depth": depth + 1 }} role="treeitem" title={item.name} aria-expanded={folder ? turned().has(key) : undefined}
                    draggable={!folder && props.canEdit}
                    onDragStart={(e) => { e.dataTransfer!.setData(sourceDrag, key); e.dataTransfer!.effectAllowed = "copy"; }}
                    onClick={() => folder && turn(key)} onDblClick={() => !folder && props.onOpen(channel.id, item)}
                    onContextMenu={(e) => { if (folder) return; e.preventDefault(); props.ctx.openContextMenu(e, [
                      ...props.menu(channel.id, item), { label: `Show in ${channel.name}`, icon: "forward", action: () => props.ctx.sources!.open(channel.id, item.id) },
                    ]); }}>
                    <Show when={folder} fallback={<span class="code-tree-spacer" />}>
                      <span class="code-chevron" classList={{ open: turned().has(key) || !!props.query.trim() }}><Icon name="collapsed" size={14} /></span>
                    </Show>
                    <Icon name={folder ? "code-folder" : "file"} size={14} /><span class="code-tree-name">{item.name}</span>
                  </div>
                );
              }}</For>
            </Show>
          </>;
        }}</For>
      </div>
    </Show>
  );
}

// The dragged file, by channel and id.
export function draggedSource(data: DataTransfer): { channelId: number; itemId: number } | null {
  const [channelId, itemId] = data.getData(sourceDrag).split(":").map(Number);
  return channelId && itemId ? { channelId, itemId } : null;
}
