// The workspace's overview: the channels the member sees, as a web.
import { Show, createMemo, onCleanup } from "solid-js";
import { channelType } from "../core/channelTypes";
import { freeContent } from "../core/content";
import { openChannel } from "../core/navigation";
import { setSidePanel, sidePanel, sidePanelShowing, toggleSidePanel } from "../core/ui";
import { findCategory, findChannel, workspaces } from "../core/workspaces";
import { channelMenu } from "../shell/channelMenu";
import { Icon } from "../theme/icons";
import { openContextMenu } from "../ui/contextMenu";
import { createSummaries } from "./data";
import { createSizes } from "./sizes";
import { sizeText } from "./WebPanels";
import { edgesOf } from "./links";
import { WebTools, createWebControls, show } from "./controls";
import Web, { type PanelHost, type Subject } from "./Web";

export default function OverviewView(props: { workspaceId: string }) {
  // The view is made anew for each workspace.
  // eslint-disable-next-line solid/reactivity
  const workspaceId = props.workspaceId;
  const { summaries, ready, done } = createSummaries(workspaceId);
  const channels = () => workspaces.byId[workspaceId]?.channels ?? [];
  // Measured once the cards are read, so the web shows first.
  const sizes = createSizes(workspaceId, () => show() === "stats" && ready());
  const freeOf = (channelId: number): Subject["free"] => {
    if (show() !== "stats" || sizes.measuring()) return undefined;
    const { hashes, bytes, unsure } = sizes.local(channelId);
    if (!hashes.length) return undefined;
    return { bytes, unsure, run: () => freeContent(workspaceId, hashes).then(sizes.refresh) };
  };
  const subjects = createMemo(() => channels().map((c): Subject => {
    const type = channelType(c.type);
    const category = findCategory(workspaceId, c.categoryId)?.name;
    return { id: c.id, name: c.name, icon: type.icon, note: category, subtitle: `${type.label} channel${category ? ` in ${category}` : ""}`, summary: summaries().get(c.id),
      kind: { id: c.type, label: type.label, icon: type.icon }, changed: summaries().get(c.id)?.changed,
      size: show() !== "stats" ? undefined : sizes.measuring() ? "measuring" : sizes.channels().get(c.id) ?? { here: 0, nodes: sizes.workspace()?.nodes == null ? null : 0, total: 0 },
      free: freeOf(c.id) };
  }));
  const controls = createWebControls(workspaceId, subjects);
  const edges = createMemo(() => edgesOf(channels().map((c) => c.id), channels().flatMap((c) => summaries().get(c.id)?.links ?? [])));

  const prefix = `overview:${workspaceId}:`;
  onCleanup(() => sidePanel()?.key?.startsWith(prefix) && setSidePanel(null));
  const panels: PanelHost = {
    open: (key, title, render) => setSidePanel({ key: prefix + key, title, render }),
    toggle: (key, title, render) => toggleSidePanel({ key: prefix + key, title, render }),
    isOpen: (key) => sidePanelShowing(prefix + key),
  };

  return (
    <div class="view overview">
      <header class="view-header">
        <h2 class="view-title"><Icon name="overview" /> Overview</h2>
        <WebTools controls={controls} noun="channel" />
      </header>
      <Web workspaceId={workspaceId} subjects={subjects()} edges={edges()} controls={controls} ready={ready()} noun="channel" panels={panels}
        loading={<>Reading channels ({Math.min(done(), channels().length)} of {channels().length})</>}
        status={show() === "stats" && (
          <Show when={sizes.workspace()} fallback={<><span class="mw-spinner" aria-hidden="true" /> Measuring the workspace</>}>
            {(size) => <><Icon name="storage" /> Workspace: {sizeText(size())}</>}
          </Show>
        )}
        empty="This workspace has no channels yet." unlinked="Channels are joined here once something in one links to another."
        onOpen={(id, target) => openChannel(workspaceId, id, target)}
        onMenu={(e, id) => {
          const channel = findChannel(workspaceId, id);
          if (channel) openContextMenu(e, channelMenu(workspaceId, channel));
        }} />
    </div>
  );
}
