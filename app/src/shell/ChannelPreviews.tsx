import { For, Show, createSignal, mapArray } from "solid-js";
import { linkContext } from "../core/links";
import { myId } from "../core/members";
import { openChannel } from "../core/navigation";
import { channelLabel, isConnected, workspaceApi, workspaces } from "../core/workspaces";
import { tableReader } from "../overview/data";
import MountPoint from "../plugins/MountPoint";
import { createLive } from "../plugins/live";
import { previewProviderFor } from "../plugins/registry";
import type { PreviewItem } from "../plugins/types";
import { Icon } from "../theme/icons";
import Markdown from "../markdown/Markdown";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { HomeCardActions, type HomeCard } from "./HomeCards";

interface Group {
  id: number;
  label: string;
  items: PreviewItem[];
}

export function previewSources(workspaceId: string) {
  const workspace = workspaces.byId[workspaceId];
  if (workspace?.status !== "ready" || !isConnected(workspaceId)) return [];
  const client = workspaceApi(workspaceId);
  const types = new Set(workspace.channels.map((c) => c.type));
  return [...types].flatMap((type) => {
    const provider = previewProviderFor(type);
    if (!provider) return [];
    const api = client.plugin(type);
    const groups = createLive<Group[]>(api, [], () => myId(workspaceId), async () => {
      const tables = new Map();
      const channels = workspace.channels.filter((c) => c.type === type);
      return Promise.all(channels.map(async (channel) => {
        const context = linkContext(workspaceId, channel);
        const rows = tableReader(api, channel.id, tables);
        const items = await provider.items({ ...context, rows });
        return { id: channel.id, label: channelLabel(workspaceId, channel), items };
      }));
    });
    return [{ workspaceId, provider, groups }];
  });
}

export function previewCards(source: ReturnType<typeof previewSources>[number]) {
  const { workspaceId, provider, groups } = source;
  return mapArray(() => groups.value.filter((g) => g.items.length), (group): HomeCard => ({
    get label() { return group.label; },
    channel: { workspaceId, id: group.id },
    render: () => <Preview group={group} workspaceId={workspaceId} icon={provider.icon} label={provider.label} refresh={groups.refresh} />,
  }));
}

function Preview(props: { group: Group; workspaceId: string; icon: string; label: string; refresh: () => void }) {
  const [limit, setLimit] = createSignal(20);
  const [expanded, setExpanded] = createSignal(true);
  const group = props.group;
  const open = (item?: PreviewItem) => openChannel(props.workspaceId, group.id, item?.target);
  return <div class="view home-previews">
    <header class="view-header">
      <h2 class="view-title"><Icon name={props.icon} />{props.label} · {group.items.length}</h2>
      <div class="home-card-actions">
        <button class="icon-button" title="Refresh" aria-label="Refresh" onClick={props.refresh}><Icon name="refresh" size={14} /></button>
        <HomeCardActions workspaceId={props.workspaceId} channelId={group.id} />
        <button class="icon-button" onClick={() => open()} title="Open channel" aria-label={"Open " + group.label}>
          <Icon name="open-external" size={14} />
        </button>
      </div>
    </header>
    <div class="home-source">
      <Disclosure open={expanded()} onToggle={() => setExpanded(!expanded())}>
        <strong>{group.label}</strong><small class="muted">{workspaces.byId[props.workspaceId]?.info.name}</small>
      </Disclosure>
    </div>
    <div class="home-feed mw-scroll-fade" classList={{ folded: !expanded() }} inert={!expanded()}>
      <For each={group.items.slice(0, limit())}>{(item) => {
        const [details, setDetails] = createSignal(false);
        return <Show when={item.mount} keyed fallback={
          <div class="home-item">
            <div class="home-item-heading">
              <Show when={item.sections?.length}>
                <Disclosure open={details()} onToggle={() => setDetails(!details())}>
                  <span class="home-item-accessible">Details for {item.title}</span>
                </Disclosure>
              </Show>
              <button class="mw-list-row quick-switcher-row mw-box" onClick={() => open(item)}>
                <Icon name={item.icon ?? props.icon} />
                <span class="quick-switcher-title">{item.title}</span>
                <Show when={item.detail}><span class="quick-switcher-detail muted">{item.detail}</span></Show>
              </button>
            </div>
            <Collapse open={details()}>
              <For each={item.sections}>{(section) =>
                <div class="home-item-section">
                  <small class="muted">{section.label}</small>
                  <Markdown source={section.body ?? ""} workspaceId={props.workspaceId} breaks />
                </div>
              }</For>
            </Collapse>
          </div>
        }>{(mount) => <MountPoint class="home-preview" mount={mount} />}</Show>;
      }}</For>
      <Show when={group.items.length > limit()}>
        <button class="mw-list-row quick-switcher-row muted" onClick={() => setLimit((n) => n + 20)}>Show more</button>
      </Show>
    </div>
  </div>;
}
