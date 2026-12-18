import { For, createEffect, createMemo, onCleanup, onMount } from "solid-js";
import { render } from "solid-js/web";
import type { Row } from "../../../api/types";
import { createLive } from "../../live";
import { Icon } from "../../../theme/icons";
import InfoPanel, { InfoSection } from "../../../ui/InfoPanel";
import { live } from "../../overviewKit";
import { solidMount } from "../../solid";
import type { ChannelContext } from "../../types";
import { pageWeb, unlinkedPages } from "./pageWeb";

// The channel's pages as a web (drawn by the app, ChannelContext.web): sub-pages joined to their page, and pages to
// those they link to.
export default function PagesOverview(props: { context: ChannelContext; onOpen: (id: number) => void; onMenu: (e: MouseEvent, id: number) => void }) {
  // eslint-disable-next-line solid/reactivity
  const ctx = props.context;
  const rows = createLive<Row[]>(ctx.api, [], () => ctx.channel.id, async () => live(await ctx.api.read("docs_pages", { channel_id: ctx.channel.id })));
  const web = createMemo(() => pageWeb(rows.value, ctx.workspace.id, ctx.channel.id));
  const unlinked = createMemo(() => unlinkedPages(web().subjects, web().links));
  const unlinkedKey = "web:unlinked";
  const showUnlinked = () => ctx.toggleSidePanel(unlinkedKey, "Unlinked pages", solidMount(() => (
    <InfoPanel>
      <InfoSection title={`Unlinked pages (${unlinked().length.toLocaleString()})`}>
        <p class="hint">No other page here links to these.</p>
        <For each={unlinked()}>
          {(page) => (
            <button type="button" class="mw-list-row overview-item mw-box" title={page.name} onClick={() => props.onOpen(page.id)}>
              <Icon name={page.icon} size={16} />
              <span class="overview-item-title">{page.name}</span>
              <span class="overview-item-detail">{page.subtitle}</span>
            </button>
          )}
        </For>
      </InfoSection>
    </InfoPanel>
  )));
  const tools = (element: HTMLElement) => render(() => (
    <button type="button" class="mw-button mw-box" classList={{ active: ctx.isSidePanelOpen(unlinkedKey) }} aria-pressed={ctx.isSidePanelOpen(unlinkedKey)} onClick={showUnlinked}>
      <Icon name="link" /> Unlinked ({unlinked().length.toLocaleString()})
    </button>
  ), element);

  let element!: HTMLDivElement;
  onMount(() => {
    const view = ctx.web(element, {
      noun: "page", loading: "Reading pages", empty: "No pages yet.",
      unlinked: "Pages are joined here once one links to another or has sub-pages.",
      onOpen: (id) => props.onOpen(id), onMenu: (e, id) => props.onMenu(e, id), tools,
    });
    createEffect(() => view.set({ subjects: web().subjects, links: web().links, ready: rows.loaded }));
    onCleanup(view.dispose);
  });
  return <div ref={element} class="overview-host" />;
}
