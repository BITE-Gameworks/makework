import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { deleteKeymap } from "../../../core/keymap";
import { copyLink } from "../../../core/linkText";
import { plural } from "../../../core/plural";
import { formatBytes, relativeTime } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import { createProgressive, watchNear } from "../../../ui/progressive";
import SearchField from "../../../ui/SearchField";
import { createTreeStop, treeKeys, treeRow } from "../../../ui/treeKeys";
import type { ChannelContext, MenuEntry } from "../../types";
import type { SitePage } from "./clone/archive";
import { forgetJob, jobsIn, type CloneJob } from "./clone/jobs";
import type { SiteHit } from "./clone/search";
import type { SiteBrowser } from "./siteBrowser";
import { siteTarget, type SavedSite } from "./sites";
import "./sites.css";

interface Node { at: number; page: SitePage; parent: number | null; depth: number; kids: boolean }

// Small sites are shown whole; bigger ones unfold as they are read.
const unfoldedPages = 40;

function nodesOf(pages: readonly SitePage[]): Node[] {
  const nodes: Node[] = [];
  pages.forEach((page, at) => {
    const above = page.parent === null ? undefined : nodes[page.parent];
    if (above) above.kids = true;
    nodes.push({ at, page, parent: page.parent, depth: above ? above.depth + 1 : 1, kids: false });
  });
  return nodes;
}

export interface SiteActions {
  canEdit: () => boolean;
  // Undefined where sites can't be cloned.
  update?: (site: SavedSite) => void;
  remove: (site: SavedSite) => void;
  copyPage: (page: SitePage) => void;
  // A site or a page was picked to read.
  open: (id: number, key?: string) => void;
}

// The saved sites below the page tree: clones on their way, the sites, and the pages of the open one.
export default function SiteList(props: { context: ChannelContext; browser: SiteBrowser; actions: SiteActions }) {
  const ctx = props.context;
  const browser = props.browser;
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  const jobs = () => jobsIn(place);
  const sites = () => browser.sites.value.sites;
  const nodes = createMemo(() => nodesOf(browser.opened()?.archive.info.pages ?? []));
  const current = createMemo(() => {
    const page = browser.page();
    return page ? nodes().find((node) => node.page === page) : undefined;
  });
  const [unfolded, setUnfolded] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(on(nodes, (all) => setUnfolded(new Set(all.length <= unfoldedPages ? all.map((node) => node.at) : []))));
  // The way to the open page is unfolded, and what is under it.
  createEffect(on(current, (node) => {
    if (!node) return;
    const open = new Set(unfolded());
    for (let at: number | null = node.at; at !== null; at = nodes()[at].parent) open.add(at);
    setUnfolded(open);
  }));
  const toggle = (at: number) => {
    const open = new Set(unfolded());
    if (!open.delete(at)) open.add(at);
    setUnfolded(open);
  };
  const visible = createMemo(() => {
    const open = unfolded();
    const shown = new Set<number>();
    return nodes().filter((node) => {
      if (node.parent !== null && !(shown.has(node.parent) && open.has(node.parent))) return false;
      shown.add(node.at);
      return true;
    });
  });
  const list = createProgressive(visible, { from: "start", first: 40, limit: 200, key: () => browser.opened()?.ref });

  const siteStop = (id: number) => `site:${id}`;
  const pageStop = (at: number) => `page:${at}`;
  const hitStop = (hit: SiteHit) => `hit:${hit.page.key}`;
  const rowsOfOpen = () => browser.hits()?.map(hitStop) ?? list.shown().map((node) => pageStop(node.at));
  const stop = createTreeStop(
    () => sites().flatMap((site) => [siteStop(site.id), ...(site.id === browser.siteId() ? rowsOfOpen() : [])]),
    () => (current() ? pageStop(current()!.at) : browser.siteId() !== null ? siteStop(browser.siteId()!) : null),
  );

  let scroller!: HTMLDivElement;
  // The open page stays in sight when it was gone to by a link.
  createEffect(on(current, (node) => {
    if (!node) return;
    list.reveal(node);
    requestAnimationFrame(() => scroller?.querySelector(`[data-page="${node.at}"]`)?.scrollIntoView({ block: "nearest" }));
  }));

  const siteMenu = (e: MouseEvent, site: SavedSite) => ctx.openContextMenu(e, [
    { label: "Update", icon: "refresh", disabled: !props.actions.update || !props.actions.canEdit(), action: () => props.actions.update?.(site) },
    { label: "Copy link", icon: "link", action: () => copyLink(ctx.linkTo(siteTarget(site.id))) },
    { label: "Open original", icon: "open-external", disabled: !site.url, action: () => window.open(site.url, "_blank", "noopener,noreferrer") },
    "separator",
    { label: "Delete", icon: "delete", danger: true, disabled: !props.actions.canEdit(), action: () => props.actions.remove(site) },
  ] as MenuEntry[]);
  const pageMenu = (e: MouseEvent, page: SitePage) => ctx.openContextMenu(e, [
    { label: "Copy page into the channel", icon: "copy", disabled: !props.actions.canEdit(), action: () => props.actions.copyPage(page) },
    { label: "Copy link", icon: "link", action: () => copyLink(ctx.linkTo(siteTarget(browser.siteId()!, page.key))) },
    { label: "Open original", icon: "open-external", action: () => window.open(page.url, "_blank", "noopener,noreferrer") },
  ] as MenuEntry[]);

  const [deleting, setDeleting] = createSignal<{ site: SavedSite; row: HTMLElement } | null>(null);
  const siteKeys = (e: KeyboardEvent & { currentTarget: HTMLElement }, site: SavedSite) => {
    if (e.target === e.currentTarget && props.actions.canEdit() && deleteKeymap.is(e, "delete")) {
      e.preventDefault();
      e.stopPropagation();
      setDeleting({ site, row: e.currentTarget });
      return;
    }
    treeKeys({ activate: () => props.actions.open(site.id), toggle: () => toggleSite(site), jumps: true })(e);
  };
  const toggleSite = (site: SavedSite) => (browser.siteId() === site.id ? browser.close() : props.actions.open(site.id));
  const about = (site: SavedSite) => `${site.url}\n${plural(site.pages, "page")}, ${formatBytes(site.size)}, saved ${relativeTime(site.updatedAt)}`;

  return (
    <section class="docs-sites mw-fade-in" aria-label="Saved sites">
      <h3 class="docs-sites-title">Saved sites</h3>
      <For each={jobs()}>{(job) => <JobRow job={job} />}</For>
      <Show when={browser.opened()}>
        <SearchField class="docs-sites-search" value={browser.query()} onInput={browser.setQuery} placeholder={`Search ${browser.site()?.title ?? ""}`} label="Search the open site" />
      </Show>
      <ConfirmPrompt open={!!deleting()} anchor={deleting()?.row} confirmLabel="Delete" question={deleting() ? `Delete "${deleting()!.site.title}" with its saved pages? Undo brings it back.` : ""}
        onConfirm={() => {
          const site = deleting()?.site;
          setDeleting(null);
          if (site) props.actions.remove(site);
        }}
        onCancel={() => setDeleting(null)} />
      <div ref={scroller} class="docs-sites-tree mw-scroll-fade" role="tree" aria-label="Saved sites">
        <For each={sites()}>
          {(site) => {
            const isOpen = () => browser.siteId() === site.id;
            return (
              <>
                <div class="docs-row" classList={{ open: isOpen() && !current() }} role="treeitem" aria-level={1} aria-expanded={isOpen()} aria-selected={isOpen() && !current()}
                  tabIndex={stop.tabIndex(siteStop(site.id))} ref={treeRow} onFocus={() => stop.focused(siteStop(site.id))} style={{ "--depth": 0 }} title={about(site)}
                  onKeyDown={(e) => siteKeys(e, site)} onClick={() => toggleSite(site)} onContextMenu={(e) => siteMenu(e, site)}>
                  <span class="docs-toggle mw-tree-toggle" classList={{ expanded: isOpen() }}><Icon name="collapsed" size={12} /></span>
                  <Icon name="globe" size={14} />
                  <span class="docs-row-title">{site.title}</span>
                </div>
                <Show when={isOpen()}>
                  <Show when={browser.hits()} fallback={
                    <>
                      <For each={list.shown()}>
                        {(node) => <PageRow node={node} open={current() === node} unfolded={unfolded().has(node.at)} tabIndex={stop.tabIndex(pageStop(node.at))}
                          onFocus={() => stop.focused(pageStop(node.at))} onToggle={() => toggle(node.at)}
                          onOpen={() => (node.page.key ? props.actions.open(site.id, node.page.key) : toggle(node.at))} onMenu={(e) => node.page.key && pageMenu(e, node.page)} />}
                      </For>
                      <MoreRows root={() => scroller} more={list.more} />
                    </>
                  }>
                    {(hits) => (
                      <For each={hits()} fallback={<p class="docs-hint docs-site-none mw-fade-in">No page has that.</p>}>
                        {(hit) => <HitRow hit={hit} open={browser.page() === hit.page} tabIndex={stop.tabIndex(hitStop(hit))} onFocus={() => stop.focused(hitStop(hit))}
                          onOpen={() => props.actions.open(site.id, hit.page.key)} onMenu={(e) => pageMenu(e, hit.page)} />}
                      </For>
                    )}
                  </Show>
                </Show>
              </>
            );
          }}
        </For>
      </div>
    </section>
  );
}

function PageRow(props: {
  node: Node; open: boolean; unfolded: boolean; tabIndex: 0 | -1;
  onFocus: () => void; onToggle: () => void; onOpen: () => void; onMenu: (e: MouseEvent) => void;
}) {
  const node = props.node;
  return (
    <div class="docs-row" classList={{ open: props.open, label: !node.page.key }} role="treeitem" aria-level={node.depth + 1} aria-selected={props.open}
      aria-expanded={node.kids ? props.unfolded : undefined} tabIndex={props.tabIndex} ref={treeRow} data-page={node.at} onFocus={() => props.onFocus()}
      style={{ "--depth": node.depth }} title={node.page.title} onClick={() => props.onOpen()} onContextMenu={(e) => props.onMenu(e)}
      onKeyDown={(e) => treeKeys({ activate: () => props.onOpen(), toggle: () => props.onToggle(), jumps: true })(e)}>
      <button class="mw-tree-toggle docs-toggle" classList={{ empty: !node.kids, expanded: props.unfolded }} tabIndex={-1} aria-label={props.unfolded ? "Collapse" : "Expand"}
        onClick={(e) => {
          e.stopPropagation();
          props.onToggle();
        }}>
        <Icon name="collapsed" size={12} />
      </button>
      <span class="docs-row-title">{node.page.title}</span>
    </div>
  );
}

// A page the search found, with the text around the words.
function HitRow(props: { hit: SiteHit; open: boolean; tabIndex: 0 | -1; onFocus: () => void; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  return (
    <div class="mw-list-row docs-site-hit mw-fade-in" classList={{ active: props.open }} role="treeitem" aria-level={2} aria-selected={props.open} tabIndex={props.tabIndex} ref={treeRow}
      title={props.hit.page.url} onFocus={() => props.onFocus()} onClick={() => props.onOpen()} onContextMenu={(e) => props.onMenu(e)}
      onKeyDown={(e) => treeKeys({ activate: () => props.onOpen(), jumps: true })(e)}>
      <span class="docs-site-hit-title">{props.hit.page.title}</span>
      <span class="docs-site-hit-text">{props.hit.excerpt}</span>
    </div>
  );
}

function MoreRows(props: { root: () => HTMLElement; more: () => boolean }) {
  let edge!: HTMLDivElement;
  onMount(() => onCleanup(watchNear(edge, props.root(), () => props.more()).stop));
  return <div ref={edge} />;
}

function JobRow(props: { job: CloneJob }) {
  const job = () => props.job;
  const running = () => job().state === "running";
  const state = () => {
    if (job().state === "failed") return job().message;
    if (!running()) return `Saved ${plural(job().taken, "page")}. ${job().message}`;
    return job().taken ? `${job().taken.toLocaleString()} of ${Math.max(job().known, job().taken).toLocaleString()} pages found so far` : "Reading the site...";
  };
  return (
    <div class="docs-site-job mw-box mw-fade-in" classList={{ failed: job().state === "failed" }} role="status">
      <Show when={running()} fallback={<Icon name={job().state === "failed" ? "warning" : "check"} size={16} />}><span class="mw-spinner" /></Show>
      <div class="docs-site-job-text">
        <b>{job().title}</b>
        <span>{state()}</span>
      </div>
      <button class="icon-button" title={running() ? "Cancel" : "Dismiss"} aria-label={running() ? "Cancel" : "Dismiss"} onClick={() => (running() ? job().stop() : forgetJob(job().id))}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
