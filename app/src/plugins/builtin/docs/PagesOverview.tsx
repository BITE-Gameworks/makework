import { For, createMemo } from "solid-js";
import type { Row } from "../../../api/types";
import { WebTools, createWebControls } from "../../../overview/controls";
import { edgesOf } from "../../../overview/links";
import Web, { type PanelHost } from "../../../overview/Web";
import { createLive } from "../../live";
import { Icon } from "../../../theme/icons";
import InfoPanel, { InfoSection } from "../../../ui/InfoPanel";
import { live } from "../../overviewKit";
import { solidMount } from "../../solid";
import type { ChannelContext } from "../../types";
import { pageWeb, unlinkedPages } from "./pageWeb";

// The channel's pages as a web: sub-pages joined to their page, and pages to those they link to.
export default function PagesOverview(props: { context: ChannelContext; onOpen: (id: number) => void; onMenu: (e: MouseEvent, id: number) => void }) {
  // eslint-disable-next-line solid/reactivity
  const ctx = props.context;
  const rows = createLive<Row[]>(ctx.api, [], () => ctx.channel.id, async () => live(await ctx.api.read("docs_pages", { channel_id: ctx.channel.id })));
  const web = createMemo(() => pageWeb(rows.value, ctx.workspace.id, ctx.channel.id));
  const edges = createMemo(() => edgesOf(web().subjects.map((s) => s.id), web().links));
  const controls = createWebControls(`${ctx.workspace.id}:${ctx.channel.id}`, () => web().subjects);
  const unlinked = createMemo(() => unlinkedPages(web().subjects, web().links));
  const panels: PanelHost = {
    open: (key, title, render) => ctx.openSidePanel(title, solidMount(render), key),
    toggle: (key, title, render) => ctx.toggleSidePanel(key, title, solidMount(render)),
    isOpen: (key) => ctx.isSidePanelOpen(key),
  };
  const unlinkedKey = "web:unlinked";
  const showUnlinked = () => panels.toggle(unlinkedKey, "Unlinked pages", () => (
    <InfoPanel>
      <InfoSection title={`Unlinked pages (${unlinked().length.toLocaleString()})`}>
        <p class="hint">No other page here links to these.</p>
        <For each={unlinked()}>
          {(page) => (
            <button type="button" class="overview-item mw-box" title={page.name} onClick={() => props.onOpen(page.id)}>
              <Icon name={page.icon} size={16} />
              <span class="overview-item-title">{page.name}</span>
              <span class="overview-item-detail">{page.subtitle}</span>
            </button>
          )}
        </For>
      </InfoSection>
    </InfoPanel>
  ));
  return (<>
    <div class="overview-tools">
      <WebTools controls={controls} noun="page" />
      <button type="button" class="mw-button mw-box" classList={{ active: panels.isOpen(unlinkedKey) }} aria-pressed={panels.isOpen(unlinkedKey)} onClick={showUnlinked}>
        <Icon name="link" /> Unlinked ({unlinked().length.toLocaleString()})
      </button>
    </div>
    <Web workspaceId={ctx.workspace.id} subjects={web().subjects} edges={edges()} controls={controls} ready={rows.loaded} loading="Reading pages" noun="page" panels={panels}
      empty="No pages yet." unlinked="Pages are joined here once one links to another or has sub-pages."
      onOpen={(id) => props.onOpen(id)} onMenu={(e, id) => props.onMenu(e, id)} />
  </>);
}
