import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup, type JSX } from "solid-js";
import { ApiRequestError, detailedMessage, userMessage } from "../api/client";
import { channelType, channelTypes, type ChannelType } from "../core/channelTypes";
import { isForgotten } from "../core/content";
import { desktop } from "../core/desktop";
import { canGoBack, canGoForward, current, goBack, goForward, openChannel, openInNewTab, overviewOpen, pageOpen, toggleOverview, togglePage, workspaceDirection } from "../core/navigation";
import { openContextMenu, openMenuUnder } from "../ui/contextMenu";
import { renameKeymap } from "../core/keymap";
import { categoryMenu, channelMenu } from "./channelMenu";
import { userMenu } from "./userMenu";
import { Transition } from "solid-transition-group";
import { slideEnter, slideExit } from "../ui/transitions";
import { importCategory } from "../core/categoryArchive";
import { typeLoads } from "../core/lightMode";
import { addCategory, addChannel, findCategory, findChannel, moveChannel, workspaces, type Category, type Channel, type WorkspaceData } from "../core/workspaces";
import { categoryDrop, channelDrop, draggedCategory, draggedChannel, setCategoryDrop, setChannelDrop, setDraggedCategory, setDraggedChannel, type ChannelDrop } from "./channelDrag";
import { categoryOrder, orderedCategories, reorderCategories, setCategoryOrder } from "../core/categoryOrder";
import { isCollapsed, isMutedChannel, isStarred, isUnread, mentionCount, starredIds, toggleCollapsed } from "../core/sidebar";
import { Icon } from "../theme/icons";
import {
  bootStatus, channelBarWidth, closeOverlays, narrow, saveChannelBarWidth, setChannelBarWidth, setDrawerOpen, showOpenPlace, overlay, overlayShowing, workspacePage, toggleOverlay,
} from "../core/ui";
import OverlayButton from "../ui/OverlayButton";
import { animateLayoutJumps } from "../ui/layoutJumps";
import { newConsole } from "./consoles";
import { SyncLine } from "./SyncStatus";
import { loadingNote } from "./LoadingView";
import { can } from "../core/roles";
import { importChannel } from "../core/channelArchive";
import { isServerless, listLoading } from "../core/serverless";
import Collapse from "../ui/Collapse";
import { motionMs } from "../ui/presence";
import { member, memberLoaded } from "../core/members";
import "../ui/Skeleton.css";
import Avatar from "../ui/Avatar";
import { presenceOf } from "../core/presence";
import { callSize, isInCall, participants } from "../voice/state";
import VoiceState from "../voice/VoiceState";
import SpeakerName from "../voice/SpeakerName";
import Dialog from "../ui/Dialog";
import SearchBox from "../ui/SearchBox";
import ResizeHandle from "../ui/ResizeHandle";
import { ConversationList, showingMessages } from "../dm/MessagesHome";
import { categoryNote, pluginOfType, sharesWithWorkspace, type PluginRecord } from "../plugins/registry";
import { addPluginToWorkspace, workspaceHas } from "../plugins/workspace";
import { declaredTypeOf } from "../system/declared";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import { acceptsFiles, dropFilesOnChannel } from "../plugins/builtin/channelFileDrop";
import { showToast } from "../core/notices";
import { dropCodeFile, hasCodeFile, readCodePayload } from "../plugins/builtin/codeDrag";
import { playSound } from "../theme/sounds";
import { focusWhenShown } from "../ui/focus";
import { quickSwitcherOpen, toggleQuickSwitcher } from "../core/quickSwitcher";

// Collapse key for the starred section; category ids start at 1.
const starredSection = 0;

// A starred channel is listed twice; only the copy that was clicked gets the selection line.
type RowSection = "starred" | "category";
const [clickedSection, setClickedSection] = createSignal<RowSection>("category");

// The category a channel is being added to ("workspace:category"). One at a time: a second press on a +, or one on
// another category's, can't open a second form.
const [addingTo, setAddingTo] = createSignal<string | null>(null);

export default function ChannelBar() {
  const workspace = () => {
    const id = current()?.workspaceId;
    return id ? workspaces.byId[id] : undefined;
  };

  return (
    <aside class="channel-bar" aria-label="Channels" style={{ width: channelBarWidth() ? `${channelBarWidth()}px` : undefined }}>
      <ResizeHandle edge="right" label="Resize channel list" setWidth={setChannelBarWidth} save={saveChannelBarWidth} />
      <Transition mode="outin" onEnter={slideEnter(workspaceDirection)} onExit={slideExit(workspaceDirection)}>
        <Show when={!showingMessages()} fallback={<ConversationList />}>
          <Show when={workspace()} keyed fallback={
            <p class="channel-bar-note">
              <Show when={(bootStatus() || listLoading()) && workspaces.order.length === 0} fallback={
                workspaces.order.length > 0 ? "Pick a workspace to get started." : "No workspaces joined."
              }>
                <span class="mw-spinner" aria-hidden="true" /> {bootStatus() ?? "Loading your workspaces..."}
              </Show>
            </p>
          }>
            {(w) => <WorkspaceChannels workspace={w} />}
          </Show>
        </Show>
      </Transition>
    </aside>
  );
}

// Picks the header's layout from what fits with the whole name: the name and the buttons in one row; else the buttons
// 2 by 2 beside the name; else the name on its own line (cut only when longer than that), the buttons below in one
// row if they fit, else 2 by 2. Runs before the
// header's other resize observers, so they see the layout it picked.
function fitHeader(header: HTMLElement, name: () => string) {
  const fit = () => {
    const title = header.querySelector<HTMLElement>(":scope > h1");
    const actions = header.querySelector<HTMLElement>(".channel-bar-actions");
    if (!title || !actions) return;
    const buttons = [...actions.children].map((b) => (b as HTMLElement).offsetWidth);
    const style = getComputedStyle(header);
    const gap = parseFloat(style.columnGap) || 0;
    const buttonGap = parseFloat(getComputedStyle(actions).columnGap) || 0;
    const row = buttons.reduce((sum, w) => sum + w, 0) + buttonGap * Math.max(0, buttons.length - 1);
    const grid = Math.max(0, ...buttons) * Math.min(2, buttons.length) + (buttons.length > 1 ? buttonGap : 0);
    const width = header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (width <= 0) return;
    // The text's own width: the box is wider than it on a line of its own.
    const text = document.createRange();
    text.selectNodeContents(title);
    const titleWidth = Math.ceil(text.getBoundingClientRect().width);
    const layout = titleWidth + gap + row <= width ? "row" : titleWidth + gap + grid <= width ? "grid" : "stacked";
    header.dataset.layout = layout;
    header.toggleAttribute("data-grid", layout === "stacked" && row > width);
  };
  const observer = new ResizeObserver(fit);
  observer.observe(header);
  createEffect(on(name, () => queueMicrotask(fit), { defer: true }));
  onCleanup(() => observer.disconnect());
}

function WorkspaceChannels(props: { workspace: WorkspaceData }) {
  const [query, setQuery] = createSignal("");
  const search = () => query().trim().toLowerCase();
  const matches = (channel: Channel) => !search() || channel.name.includes(search());
  const channels = () => props.workspace.channels.filter((c) => typeLoads(c.type));
  const channelsIn = (category: Category) => channels().filter((c) => c.categoryId === category.id && matches(c));
  const starred = () => starredIds(props.workspace.id)
    .map((id) => channels().find((c) => c.id === id))
    .filter((c): c is Channel => c !== undefined && matches(c));
  // The order is personal (core/categoryOrder.ts): the account's stored order, new categories after in the workspace's.
  // One whose channels all stay out of lightweight mode goes with them.
  const categories = () => orderedCategories(props.workspace.categories, categoryOrder(props.workspace.id)).filter((category) =>
    channels().some((c) => c.categoryId === category.id) || !props.workspace.channels.some((c) => c.categoryId === category.id));

  return (
    <div class="workspace-channels">
      <header class="channel-bar-header" data-drag-region ref={(el) => {
        fitHeader(el, () => props.workspace.info.name);
        animateLayoutJumps(el, () => [...el.querySelectorAll<HTMLElement>(":scope > h1, .channel-bar-actions > *")]);
      }}>
        <h1 title={props.workspace.info.name} data-drag-region>{props.workspace.info.name}</h1>
        <div class="channel-bar-actions" data-drag-region>
          <OverlayButton class="icon-button" icon="overview" label="Workspace overview" motion="turn"
            open={overviewOpen(props.workspace.id) && !overlay()} onToggle={() => {
              // Under a settings page the overview is already there: closing the page shows it.
              if (!overlay() || !overviewOpen(props.workspace.id)) toggleOverview(props.workspace.id);
              closeOverlays();
            }} />
          <OverlayButton class="icon-button" icon="profile" label="Workspace members" motion="grow"
            open={overlayShowing(workspacePage(props.workspace.id, "profile"))} onToggle={() => toggleOverlay(workspacePage(props.workspace.id, "profile"))} />
          <OverlayButton class="icon-button" icon="admin" label="Workspace settings" motion="tilt"
            open={overlayShowing(workspacePage(props.workspace.id))} onToggle={() => toggleOverlay(workspacePage(props.workspace.id))} />
          <Show when={desktop?.code}>
            <OverlayButton class="icon-button" icon="terminal" label="Workspace console" motion="grow"
              open={pageOpen(props.workspace.id, "console") && !overlay()} onToggle={() => {
                if (!overlay() || !pageOpen(props.workspace.id, "console")) togglePage(props.workspace.id, "console");
                closeOverlays();
              }}
              onContextMenu={(e) => openContextMenu(e, [{ label: "New console", icon: "terminal", action: () => void newConsole(props.workspace.id) }])} />
          </Show>
        </div>
      </header>
      <SyncLine workspaceId={props.workspace.id} />
      <div class="channel-tools">
        <SearchBox class="channel-search" icon="filter" workspaceId={props.workspace.id} value={query()} onInput={setQuery}
          operators={[]} placeholder="Filter channels..." label="Filter channels">
          <button class="search-toggle" aria-expanded={quickSwitcherOpen()} title="Search everything (Ctrl+K)" aria-label="Search everything"
            onClick={toggleQuickSwitcher}>
            <Icon name="search" />
          </button>
        </SearchBox>
        <div class="history-buttons mw-box">
          <button onClick={goBack} disabled={!canGoBack()} title="Back (Alt+Left)" aria-label="Back"><Icon name="back" /></button>
          <button onClick={goForward} disabled={!canGoForward()} title="Forward (Alt+Right)" aria-label="Forward"><Icon name="forward" /></button>
        </div>
      </div>

      <Switch>
        <Match when={props.workspace.status === "loading" && props.workspace.channels.length === 0}>
          <p class="channel-bar-note">{loadingNote(isServerless(props.workspace.id))}</p>
        </Match>
        <Match when={props.workspace.status === "error"}>
          <p class="channel-bar-note warning">{props.workspace.error}</p>
        </Match>
        {/* While loading, the channels as last seen here. */}
        <Match when={props.workspace.status !== "error"}>
          <div class="channel-list mw-scroll-fade">
            <Show when={starred().length > 0}>
              <Section workspaceId={props.workspace.id} sectionId={starredSection} name="starred" open={!!search()}>
                <For each={starred()}>
                  {(channel) => (
                    <ChannelRow workspaceId={props.workspace.id} channel={channel} section="starred"
                      label={`${findCategory(props.workspace.id, channel.categoryId)?.name ?? ""}/${channel.name}`} />
                  )}
                </For>
              </Section>
            </Show>
            <For each={categories()}>
              {(category, i) => (
                <Show when={!search() || channelsIn(category).length > 0}>
                  <CategorySection workspaceId={props.workspace.id} category={category} channels={channelsIn(category)}
                    open={!!search()} categories={categories()} index={i()} />
                </Show>
              )}
            </For>
            <Show when={search() && channels().every((c) => !matches(c))}>
              <p class="channel-bar-note">No channels match.</p>
            </Show>
            <Show when={!search() && can(props.workspace.id, "manage_channels")}>
              <AddCategory workspaceId={props.workspace.id} />
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

function Section(props: {
  workspaceId: string; sectionId: number; name: string; open: boolean; action?: JSX.Element; children: JSX.Element;
  // A short line after the name, from a plugin.
  note?: string;
  onContextMenu?: (event: MouseEvent) => void;
  // F2 on the header.
  onRename?: (header: Element) => void;
  // Dropping a dragged channel on the header puts it at the end of the category.
  dropInto?: () => ChannelDrop | null;
  // Dragging a category header to reorder it (personal, not shared). `next` is the category after this one.
  categoryDrag?: { id: number; next: () => number | null; onDrop: () => void };
}) {
  const expanded = () => props.open || !isCollapsed(props.workspaceId, props.sectionId);
  const into = () => channelDrop()?.edge === "into" && channelDrop()?.categoryId === props.sectionId;
  const catEdge = () => {
    const d = categoryDrop();
    return d && d.rowId === props.categoryDrag?.id ? d.edge : null;
  };
  return (
    <section class="channel-section mw-box"
      classList={{ collapsed: !expanded(), scratchpad: !!props.note, "drop-above": catEdge() === "above", "drop-below": catEdge() === "below" }}
      // Dropping a category anywhere in the section puts it before or after the whole category. The header alone
      // is a thin strip, so the section gives a much wider target; channel rows ignore category drags.
      onDragOver={(e) => {
        if (!draggedCategory() || !props.categoryDrag || draggedCategory()!.categoryId === props.categoryDrag.id) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        const above = e.clientY < r.top + r.height / 2;
        setCategoryDrop({ beforeId: above ? props.categoryDrag.id : props.categoryDrag.next(), rowId: props.categoryDrag.id, edge: above ? "above" : "below" });
      }}
      onDrop={(e) => {
        if (!draggedCategory() || !props.categoryDrag) return;
        e.preventDefault();
        props.categoryDrag.onDrop();
      }}>
      <div class="channel-section-header"
        classList={{ "drop-into": into() }}
        draggable={!!props.categoryDrag}
        onContextMenu={(e) => props.onContextMenu?.(e)}
        onKeyDown={(e) => {
          if (!props.onRename || !renameKeymap.is(e, "rename")) return;
          e.preventDefault();
          props.onRename(e.currentTarget);
        }}
        onDragStart={(e) => {
          if (!props.categoryDrag) return;
          setDraggedCategory({ workspaceId: props.workspaceId, categoryId: props.categoryDrag.id });
          e.dataTransfer!.effectAllowed = "move";
          e.dataTransfer!.setData("application/x-makework-category", String(props.categoryDrag.id));
        }}
        onDragEnd={() => {
          setDraggedCategory(null);
          setCategoryDrop(null);
        }}
        onDragOver={(e) => {
          if (draggedCategory()) return; // the section handles category drops over a wider area
          const drop = props.dropInto?.();
          if (!drop) return;
          e.preventDefault();
          setChannelDrop(drop);
        }}
        onDrop={(e) => {
          if (draggedCategory()) return; // the section handles it
          e.preventDefault();
          finishChannelDrop(props.workspaceId);
        }}>
        <button class="channel-section-toggle" aria-expanded={expanded()}
          onClick={() => toggleCollapsed(props.workspaceId, props.sectionId)}>
          <span class="chevron"><Icon name="expanded" /></span>
          {props.name}
          <Show when={props.note}><span class="channel-section-note">{props.note}</span></Show>
        </button>
        {props.action}
      </div>
      <Collapse open={expanded()}>{props.children}</Collapse>
    </section>
  );
}

function CategorySection(props: { workspaceId: string; category: Category; channels: Channel[]; open: boolean; categories: Category[]; index: number }) {
  const key = () => `${props.workspaceId}:${props.category.id}`;
  const adding = () => addingTo() === key();
  const startAdding = () => !addingTo() && setAddingTo(key());
  const stopAdding = () => setAddingTo(null);
  // On phones the dialog opened over the plugin view (Shell.tsx moves the drawer away for it): leaving without a new
  // channel goes back to the channel list it came from.
  const cancelAdding = () => {
    stopAdding();
    if (narrow()) setDrawerOpen(true);
  };
  // A category that goes away (deleted elsewhere) mustn't keep every other + waiting.
  onCleanup(() => adding() && setAddingTo(null));
  const add = (
    <Show when={can(props.workspaceId, "manage_channels")}>
      <button class="icon-button" title={`Add a channel to ${props.category.name}`} aria-label="Add channel"
        onClick={startAdding}>
        <Icon name="add" />
      </button>
    </Show>
  );
  return (
    <Section workspaceId={props.workspaceId} sectionId={props.category.id} name={props.category.name}
      note={categoryNote(props.category.name)}
      open={props.open || adding()} action={add}
      dropInto={() => dropAllowed(props.workspaceId, props.channels, null) ? { categoryId: props.category.id, beforeId: null, rowId: null, edge: "into" } : null}
      categoryDrag={props.open ? undefined : {
        id: props.category.id,
        next: () => props.categories[props.index + 1]?.id ?? null,
        onDrop: () => {
          const dragged = draggedCategory();
          const drop = categoryDrop();
          setCategoryDrop(null);
          setDraggedCategory(null);
          if (dragged?.workspaceId !== props.workspaceId || !drop) return;
          const current = props.categories.map((c) => c.id);
          const ids = reorderCategories(current, dragged.categoryId, drop.beforeId);
          if (ids !== current) setCategoryOrder(props.workspaceId, ids);
        },
      }}
      onContextMenu={(e) => openContextMenu(e, categoryMenu(props.workspaceId, props.category, startAdding))}
      onRename={(header) => can(props.workspaceId, "manage_channels") && openMenuUnder(header, categoryMenu(props.workspaceId, props.category, startAdding, true))}>
      <For each={props.channels}>
        {(channel, i) => (
          <ChannelRow workspaceId={props.workspaceId} channel={channel} section="category"
            order={props.open ? undefined : { siblings: props.channels, next: () => props.channels[i() + 1]?.id ?? null }} />
        )}
      </For>
      <Dialog open={adding()} title={`New channel in ${props.category.name}`} onClose={cancelAdding}>
        <Show when={adding()}>
          <AddChannelForm workspaceId={props.workspaceId} categoryId={props.category.id} onDone={stopAdding} onCancel={cancelAdding} />
        </Show>
      </Dialog>
    </Section>
  );
}

// Whether the dragged channel may land among these channels (not when one of them has its name).
function dropAllowed(workspaceId: string, siblings: Channel[], overId: number | null): boolean {
  const dragged = draggedChannel();
  if (dragged?.workspaceId !== workspaceId || dragged.channelId === overId) return false;
  const name = findChannel(workspaceId, dragged.channelId)?.name;
  return !siblings.some((c) => c.name === name && c.id !== dragged.channelId);
}

function finishChannelDrop(workspaceId: string) {
  const dragged = draggedChannel();
  const drop = channelDrop();
  setChannelDrop(null);
  setDraggedChannel(null);
  if (!dragged || !drop || drop.beforeId === dragged.channelId) return;
  void moveChannel(workspaceId, dragged.channelId, drop.categoryId, drop.beforeId).catch((e) => console.warn("Moving the channel failed", e));
}

function ChannelRow(props: {
  workspaceId: string; channel: Channel; section: RowSection; label?: string;
  // In a category's list, while not searching: rows can be dragged to reorder.
  order?: { siblings: Channel[]; next: () => number | null };
}) {
  const movable = () => !!props.order && can(props.workspaceId, "manage_channels");
  const dropEdge = () => {
    const d = channelDrop();
    return d?.rowId === props.channel.id && d.edge !== "into" ? d.edge : null;
  };
  const here = () => current();
  const active = () => here()?.workspaceId === props.workspaceId && here()?.channelId === props.channel.id;
  const type = () => channelType(props.channel.type);
  const starred = () => isStarred(props.workspaceId, props.channel.id);
  const muted = () => isMutedChannel(props.workspaceId, props.channel.id);
  const hasLine = () => active() && (props.section === clickedSection() || (props.section === "category" && !starred()));
  const forgotten = () => isForgotten(props.workspaceId, props.channel.id);

  // Slides the label between its old and new place when the selection moves (FLIP), so only a transform animates.
  let label!: HTMLSpanElement;
  let lastLeft: number | undefined;
  let pressedLeft: number | undefined;
  let slide: Animation | undefined;
  createEffect(on(hasLine, () => {
    const from = pressedLeft ?? lastLeft;
    pressedLeft = undefined;
    // Layout position, without the hover offset that is still transitioning out.
    const to = label.offsetLeft + (label.offsetParent?.getBoundingClientRect().left ?? 0);
    lastLeft = to;
    if (from === undefined || Math.abs(from - to) < 1 || motionMs() === 0) return;
    slide?.cancel();
    slide = label.animate([{ transform: `translateX(${from - to}px)` }, { transform: "none" }],
      { duration: motionMs() * 1.5, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }, { defer: true }));

  // Bots that are working in this channel now (a cursor, "working"), from presence.
  const botsHere = () => presenceOf(props.workspaceId, props.channel.id).map((p) => member(props.workspaceId, p.userId)).filter((m) => m.bot);
  return (
    <>
    <div class="channel-row" onContextMenu={(e) => openContextMenu(e, channelMenu(props.workspaceId, props.channel))}
      onKeyDown={(e) => {
        if (!renameKeymap.is(e, "rename") || !can(props.workspaceId, "manage_channels")) return;
        e.preventDefault();
        e.stopPropagation();
        openMenuUnder(e.currentTarget, channelMenu(props.workspaceId, props.channel, true));
      }}
      draggable={movable()}
      onDragStart={(e) => {
        setDraggedChannel({ workspaceId: props.workspaceId, channelId: props.channel.id });
        e.dataTransfer!.effectAllowed = "move";
        e.dataTransfer!.setData("application/x-makework-channel", String(props.channel.id));
      }}
      onDragEnd={() => {
        setDraggedChannel(null);
        setChannelDrop(null);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes("Files") || hasCodeFile(e.dataTransfer)) {
          if (!acceptsFiles(props.channel) || !can(props.workspaceId, "edit_content")) return;
          e.preventDefault();
          e.currentTarget.classList.add("drop-files");
          return;
        }
        if (draggedCategory()) return;
        if (!props.order || !dropAllowed(props.workspaceId, props.order.siblings, props.channel.id)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        const above = e.clientY < r.top + r.height / 2;
        setChannelDrop({
          categoryId: props.channel.categoryId, beforeId: above ? props.channel.id : props.order.next(),
          rowId: props.channel.id, edge: above ? "above" : "below",
        });
      }}
      onDragLeave={(e) => e.currentTarget.classList.remove("drop-files")}
      onDrop={(e) => {
        e.preventDefault();
        e.currentTarget.classList.remove("drop-files");
        const code = readCodePayload(e.dataTransfer);
        if (code) {
          if (acceptsFiles(props.channel) && can(props.workspaceId, "edit_content") && !(code.workspaceId === props.workspaceId && code.channelId === props.channel.id))
            void dropCodeFile(code, { workspaceId: props.workspaceId, channelId: props.channel.id, type: props.channel.type, parentId: null }, e.shiftKey).then(() => playSound("upload-done"), () => playSound("error"));
          return;
        }
        if (e.dataTransfer?.types.includes("Files")) {
          if (acceptsFiles(props.channel) && can(props.workspaceId, "edit_content")) {
            void dropFilesOnChannel(props.workspaceId, props.channel, e.dataTransfer)
              .then((note) => note && showToast(note), (err) => showToast(detailedMessage(err)));
          }
          return;
        }
        finishChannelDrop(props.workspaceId);
      }}
      classList={{
      "drop-above": dropEdge() === "above", "drop-below": dropEdge() === "below",
      active: hasLine(), "active-copy": active() && !hasLine(), unread: isUnread(props.workspaceId, props.channel.id),
      mentioned: mentionCount(props.workspaceId, props.channel.id) > 0,
      "in-call": isInCall(props.workspaceId, props.channel.id),
      forgotten: forgotten(), "muted-channel": muted(),
    }}>
      <button class="channel-open" title={[`${type().label}: ${props.channel.name}`, props.channel.description].filter(Boolean).join("\n")}
        aria-current={active() ? "page" : undefined}
        onAuxClick={(e) => e.button === 1 && openInNewTab({ workspaceId: props.workspaceId, channelId: props.channel.id })}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onClick={(e) => {
          closeOverlays();
          if (e.ctrlKey || e.metaKey) return openInNewTab({ workspaceId: props.workspaceId, channelId: props.channel.id });
          if (active()) showOpenPlace();
          pressedLeft = label.getBoundingClientRect().left;
          setClickedSection(props.section);
          openChannel(props.workspaceId, props.channel.id);
        }}>
        <span class="channel-line" />
        <span class="channel-label" ref={label}>
          <Icon name={type().icon} />
          <span class="channel-name">{props.label ?? props.channel.name}</span>
        </span>
        <Show when={props.channel.type === "voice" && callSize(props.workspaceId, props.channel.id)}>
          {(count) => <span class="channel-call-size mw-fade-in">{count()} {count() === 1 ? "member" : "members"}</span>}
        </Show>
        <Show when={botsHere().length > 0}>
          <span class="channel-bots" aria-label="Bots working here">
            <For each={botsHere()}>{(bot) => <span class="mw-fade-in" title={`${bot.displayName} is working here`}><Avatar user={bot} size={18} /></span>}</For>
          </span>
        </Show>
        <Show when={mentionCount(props.workspaceId, props.channel.id)}>
          {(count) => (
            <span class="mention-badge mw-box mw-fade-in" title={`${count()} unread ${count() === 1 ? "mention" : "mentions"}`}>
              @{count()}
            </span>
          )}
        </Show>
      </button>
      <Show when={muted()}>
        <span class="channel-cloud-off" title="Muted"><Icon name="volume-off" /></span>
      </Show>
      <Show when={forgotten()}>
        <span class="channel-cloud-off" title="Forgotten on this device">
          <Icon name="cloud-off" />
        </span>
      </Show>
    </div>
    <Show when={props.channel.type === "voice"}>
      <VoiceMembers workspaceId={props.workspaceId} channelId={props.channel.id} />
    </Show>
    </>
  );
}

// The call's members; a member another one counts but this device doesn't know of yet shows as a placeholder.
function VoiceMembers(props: { workspaceId: string; channelId: number }) {
  const people = () => participants(props.workspaceId, props.channelId);
  const unseen = () => Array.from({ length: Math.max(0, callSize(props.workspaceId, props.channelId) - people().length) });
  return (
    <Collapse open={people().length + unseen().length > 0}>
      <ul class="voice-members" aria-label="In this call">
        <For each={people()}>
          {(p) => {
            const who = () => member(props.workspaceId, p.userId);
            return (
              <li class="voice-member mw-fade-in"
                onContextMenu={(e) => openContextMenu(e, userMenu(props.workspaceId, p.userId))}>
                <Avatar user={who()} size={16} />
                <Show when={memberLoaded(props.workspaceId, p.userId)} fallback={<span class="skeleton voice-member-loading" title="Loading this member" />}>
                  <SpeakerName class="voice-member-name" workspaceId={props.workspaceId} userId={p.userId} />
                </Show>
                <VoiceState workspaceId={props.workspaceId} participant={p} />
                <Show when={p.sound}>
                  <span class="voice-member-sound mw-fade-in" title="Sharing sound"><Icon name="volume" /></span>
                </Show>
              </li>
            );
          }}
        </For>
        <For each={unseen()}>
          {() => (
            <li class="voice-member mw-fade-in" title="In the call, still loading here">
              <span class="skeleton voice-member-loading-avatar" />
              <span class="skeleton voice-member-loading" />
            </li>
          )}
        </For>
      </ul>
    </Collapse>
  );
}

function AddCategory(props: { workspaceId: string }) {
  const [adding, setAdding] = createSignal(false);
  const [name, setName] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;
  createEffect(() => adding() && requestAnimationFrame(() => input.focus()));
  const done = () => {
    setAdding(false);
    setName("");
    setError("");
  };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await addCategory(props.workspaceId, name().trim());
      done();
    } catch (e) {
      setError(e instanceof ApiRequestError && e.code === "invalid_request" ? e.message : userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  let picker!: HTMLInputElement;
  const importZip = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const { channelIds } = await importCategory(props.workspaceId, file);
      if (channelIds.length) openChannel(props.workspaceId, channelIds[0]);
    } catch (e) {
      setError(e instanceof Error && !(e instanceof ApiRequestError) ? e.message : userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="add-category">
      <Show when={!adding()}>
        <button class="add-category-button" onClick={() => setAdding(true)}><Icon name="add" size={14} /> Add category</button>
        <Show when={isServerless(props.workspaceId)}>
          <button class="add-category-button" disabled={busy()} onClick={() => picker.click()}>
            <Icon name="upload" size={14} /> {busy() ? "Importing..." : "Import a category from .zip"}
          </button>
          <input ref={picker} type="file" accept=".zip,application/zip" hidden
            onChange={(e) => { void importZip(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
          <Show when={!adding() && error()}><p class="warning">{error()}</p></Show>
        </Show>
      </Show>
      <Collapse open={adding()}>
        <form class="add-channel" onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && done()}>
          <input class="mw-input mw-box" placeholder="Category name" value={name()} maxLength={64} required
            ref={input}
            onInput={(e) => setName(e.currentTarget.value)} aria-label="Category name" />
          <div class="add-channel-row">
            <button type="submit" class="mw-button primary mw-box" disabled={busy() || !name().trim()}>Add</button>
            <button type="button" class="mw-button mw-box" onClick={done}>Cancel</button>
          </div>
          <Show when={error()}><p class="warning">{error()}</p></Show>
        </form>
      </Collapse>
    </div>
  );
}

function AddChannelForm(props: { workspaceId: string; categoryId: number; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = createSignal("");
  const [type, setType] = createSignal(channelTypes()[0]?.id ?? "chat");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // Choosing a type names the channel after it, until the name is one the user typed.
  let typedName = false;
  const chooseType = (id: string) => {
    setType(id);
    if (!typedName || !name().trim()) setName(channelType(id).label.toLowerCase().replace(/\s+/g, "-"));
  };
  // An installed plugin the workspace doesn't have yet: the first Add asks to add it first.
  const [adding, setAdding] = createSignal<{ plugin: PluginRecord; name: string } | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const chosen = type();
    const channelName = name().trim().toLowerCase().replace(/\s+/g, "-");
    setBusy(true);
    setError("");
    try {
      const found = pluginOfType(chosen);
      // A plugin with declared data needs a channels_plugins row before its channel can store anything. An installed
      // plugin asks first; a built-in one is the app's own and is added as it is.
      if (found && sharesWithWorkspace(found) && declaredTypeOf(found.plugin.manifest) === chosen
        && !(await workspaceHas(props.workspaceId, chosen))) {
        const manages = can(props.workspaceId, "manage_plugins");
        if (!manages && found.origin !== "built-in") throw new Error("A member with Manage plugins permission must add this plugin to the workspace first.");
        if (found.origin === "built-in") {
          if (manages) await addPluginToWorkspace(props.workspaceId, found.plugin);
          await create(channelName, chosen);
          return;
        }
        setAdding({ plugin: found, name: channelName });
        setBusy(false);
        return;
      }
      await create(channelName, chosen);
    } catch (e) {
      setError(e instanceof ApiRequestError && e.code === "invalid_request" ? e.message : userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async (channelName: string, chosen: string) => {
    const id = await addChannel(props.workspaceId, props.categoryId, channelName, chosen);
    props.onDone();
    openChannel(props.workspaceId, id);
  };

  // Adds the plugin's data side to the workspace (its package uploaded as content), then creates the channel.
  const addPluginAndCreate = async () => {
    const pending = adding();
    if (!pending) return;
    setBusy(true);
    setError("");
    try {
      await addPluginToWorkspace(props.workspaceId, pending.plugin.plugin);
      setAdding(null);
      await create(pending.name, declaredTypeOf(pending.plugin.plugin.manifest));
    } catch (e) {
      setAdding(null);
      setError(e instanceof ApiRequestError && e.code === "invalid_request" ? e.message : userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  let picker!: HTMLInputElement;
  const importZip = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const id = await importChannel(props.workspaceId, props.categoryId, file);
      props.onDone();
      openChannel(props.workspaceId, id);
    } catch (e) {
      setError(e instanceof Error && !(e instanceof ApiRequestError) ? e.message : userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  // On phones the type is chosen first, on its own, and the name after: the keyboard that a name field brings up
  // covers the list of types. The name field takes focus by itself only on wider layouts.
  const [typeChosen, setTypeChosen] = createSignal(false);
  const choosingType = () => narrow() && !typeChosen();
  const nameField = () => (
    <input class="mw-input mw-box" placeholder="channel-name" value={name()} required ref={(el) => !narrow() && focusWhenShown(el)}
      onInput={(e) => { setName(e.currentTarget.value); typedName = true; }} aria-label="Channel name" />
  );
  const cancelButton = () => <button type="button" class="mw-button mw-box" onClick={props.onCancel}>Cancel</button>;
  const addButtons = () => (
    <div class="add-channel-row">
      <button type="submit" class="mw-button primary mw-box" disabled={busy() || !name().trim()}>Add channel</button>
      {cancelButton()}
    </div>
  );
  const importButton = () => (
    <Show when={isServerless(props.workspaceId)}>
      <button type="button" class="add-category-button" disabled={busy()} onClick={() => picker.click()}>
        <Icon name="upload" size={14} /> {busy() ? "Importing..." : "Import a channel from .zip"}
      </button>
      <input ref={picker} type="file" accept=".zip,application/zip" hidden
        onChange={(e) => { void importZip(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
    </Show>
  );

  return (
    <form class="add-channel" classList={{ narrow: narrow() }} onSubmit={submit}>
      <Switch>
        <Match when={choosingType()}>
          <div class="add-channel-step mw-fade-in">
            <ChannelTypeList value={type()} onChoose={(id) => { chooseType(id); setTypeChosen(true); }} />
            <div class="add-channel-row">{cancelButton()}</div>
            {importButton()}
          </div>
        </Match>
        <Match when={narrow()}>
          <div class="add-channel-step mw-fade-in">
            <button type="button" class="mw-choice channel-type-option add-channel-chosen mw-box active" title="Change channel type"
              aria-label={`Channel type: ${channelType(type()).label}. Change channel type`} onClick={() => setTypeChosen(false)}>
              <ChannelTypeLabel type={channelType(type())} />
              <Icon name="rename" />
            </button>
            {nameField()}
            {addButtons()}
          </div>
        </Match>
        <Match when={!narrow()}>
          <div class="add-channel-step">
            {nameField()}
            <ChannelTypeList value={type()} onChoose={chooseType} />
            {addButtons()}
            {importButton()}
          </div>
        </Match>
      </Switch>
      <Show when={adding()}>
        {(pending) => (
          <ConfirmPrompt
            open
            question={`Add plugin "${pending().plugin.plugin.manifest.name}" to this workspace? Its channels store their data here.`}
            confirmLabel="Add to workspace"
            onConfirm={() => void addPluginAndCreate()}
            onCancel={() => setAdding(null)}
          />
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </form>
  );
}

function ChannelTypeList(props: { value: string; onChoose: (id: string) => void }) {
  return (
    <div class="channel-type-list mw-scroll-fade" role="radiogroup" aria-label="Channel type">
      <For each={channelTypes()}>
        {(t) => (
          <button type="button" class="mw-choice channel-type-option mw-box" classList={{ active: props.value === t.id }} role="radio" aria-checked={props.value === t.id}
            onClick={() => props.onChoose(t.id)}>
            <ChannelTypeLabel type={t} />
          </button>
        )}
      </For>
    </div>
  );
}

// A channel type's icon, name and description, inside a `channel-type-option` button.
function ChannelTypeLabel(props: { type: ChannelType }) {
  return (
    <>
      <Icon name={props.type.icon} />
      <span class="channel-type-text"><span>{props.type.label}</span><Show when={props.type.description}><span class="hint">{props.type.description}</span></Show></span>
    </>
  );
}

