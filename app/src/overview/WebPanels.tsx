// The side panels of a web: everything about one card, and the links one line stands for.
import { For, Show, createSignal, type JSX } from "solid-js";
import { resolveLink } from "../core/links";
import { member } from "../core/members";
import { plural } from "../core/plural";
import { formatBytes, relativeTime } from "../core/time";
import type { ChannelOverview, LinkTarget, OverviewMember, OverviewStat } from "../plugins/types";
import { userMenu } from "../shell/userMenu";
import { Icon } from "../theme/icons";
import Avatar from "../ui/Avatar";
import { openContextMenu } from "../ui/contextMenu";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import InfoPanel, { InfoActions, InfoHeader, InfoSection } from "../ui/InfoPanel";
import type { Summary } from "./data";
import type { Size } from "./sizes";
import type { Edge, WebLink } from "./links";

// What a card of a web stands for: a channel, a docs page.
export interface Subject {
  id: number;
  name: string;
  icon: string;
  // After the name on the card.
  note?: string;
  // Under the name in the panel.
  subtitle: string;
  summary?: Summary;
  // What the cards can be filtered by.
  kind?: { id: string; label: string; icon: string };
  // When something in it changed last (ms).
  changed?: number;
  // How much it takes in bytes, "measuring" until known.
  size?: Size | "measuring";
  // Its files on this device, which can be removed from here: `unsure` bytes of them no node is known to keep (null:
  // no node reached to ask).
  free?: { bytes: number; unsure: number | null; run: () => Promise<void> };
}

export type ShownStat = OverviewStat & { busy?: boolean };

const nodesText = (size: Size) => (size.nodes === null ? "" : `, ${formatBytes(size.nodes)} on nodes`);

export const sizeText = (size: Size) => `${formatBytes(size.here)} here${nodesText(size)}, ${formatBytes(size.total)} in all`;

// A subject's stats, its size first.
export function statsOf(subject: Subject | undefined): ShownStat[] {
  const size = subject?.size;
  const first: ShownStat[] = size === "measuring" ? [{ value: "", label: "Measuring", busy: true }]
    : size ? [{ value: formatBytes(size.here), label: `here${nodesText(size)}, of ${formatBytes(size.total)}` }] : [];
  return [...first, ...(subject?.summary?.stats ?? [])];
}

export const StatValue = (props: { stat: ShownStat }) =>
  <Show when={!props.stat.busy} fallback={<span class="mw-spinner" aria-hidden="true" />}>{statValue(props.stat)}</Show>;

export const statValue = ({ value }: OverviewStat) =>
  (value instanceof Date ? relativeTime(value.toISOString()) : typeof value === "number" ? value.toLocaleString() : value);

export const memberName = (workspaceId: string, m: OverviewMember) => ("userId" in m ? member(workspaceId, m.userId).displayName : m.name);

export function MemberFace(props: { workspaceId: string; member: OverviewMember; size: number }) {
  const id = () => ("userId" in props.member ? props.member.userId : undefined);
  return (
    <Show when={id()} fallback={<Icon name="profile" size={props.size} />}>
      {(userId) => <Avatar user={member(props.workspaceId, userId())} size={props.size} />}
    </Show>
  );
}

const firstShown = 8;
const shownMore = 50;

// The first few of a list, and more on request.
function ShortList<T>(props: { each: T[]; first?: number; children: (item: T) => JSX.Element }) {
  const [extra, setExtra] = createSignal(0);
  const limit = () => (props.first ?? firstShown) + extra();
  return (
    <div>
      <For each={props.each.slice(0, limit())}>{(item) => props.children(item)}</For>
      <Show when={props.each.length > limit()}>
        <button type="button" class="overview-more" onClick={() => setExtra(extra() + shownMore)}>Show more ({(props.each.length - limit()).toLocaleString()})</button>
      </Show>
    </div>
  );
}

export function SubjectPanel(props: {
  workspaceId: string;
  subject: Subject | undefined;
  noun: string;
  links: { other: Subject; edge: Edge; why: string }[];
  onOpen: (target?: LinkTarget) => void;
  onEdge: (edge: Edge) => void;
}) {
  const content = () => props.subject?.summary?.content ?? [];
  const stats = () => statsOf(props.subject);
  return (
    <Show when={props.subject} fallback={<p class="hint">This {props.noun} is gone.</p>}>
      {(subject) => (
        <InfoPanel>
          <InfoHeader media={<span class="icon-tile mw-box"><Icon name={subject().icon} size={28} /></span>} title={subject().name} subtitle={subject().subtitle} />
          <InfoActions>
            <button class="mw-button primary mw-box" onClick={() => props.onOpen()}><Icon name={subject().icon} /> Open</button>
          </InfoActions>

          <InfoSection title="Stats">
            <Show when={stats().length > 0} fallback={<p class="hint">No stats yet.</p>}>
              <dl class="overview-stats">
                <For each={stats()}>
                  {(stat) => <div class="overview-stat mw-box"><dd><StatValue stat={stat} /></dd><dt>{stat.label}</dt></div>}
                </For>
              </dl>
            </Show>
            <Show when={subject().free}>{(free) => <FreeSpace free={free()} />}</Show>
          </InfoSection>

          <InfoSection title="Members">
            <Members workspaceId={props.workspaceId} members={subject().summary?.members ?? []} contribution={subject().summary?.contribution ?? ""} />
          </InfoSection>

          <Show when={props.links.length > 0}>
            <InfoSection title="Connected to">
              <ShortList each={props.links}>
                {(link) => (
                  <button type="button" class="mw-list-row overview-item mw-box" title="Show the links" onClick={() => props.onEdge(link.edge)}>
                    <Icon name={link.other.icon} size={16} />
                    <span class="overview-item-title">{link.other.name}</span>
                    <span class="overview-item-detail">{link.why}</span>
                  </button>
                )}
              </ShortList>
            </InfoSection>
          </Show>

          <Show when={content().length > 0} fallback={<InfoSection title="Content"><p class="hint">Nothing in it yet.</p></InfoSection>}>
            <For each={content()}>{(group) => <Group group={group} icon={subject().icon} onOpen={props.onOpen} />}</For>
          </Show>
        </InfoPanel>
      )}
    </Show>
  );
}

function FreeSpace(props: { free: NonNullable<Subject["free"]> }) {
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const risk = () => props.free.unsure === null
    ? " No node is reached now, so it can't be checked that they are kept elsewhere."
    : props.free.unsure > 0 ? ` ${formatBytes(props.free.unsure)} of them isn't on a node: if no other member has it, it is gone.` : "";
  const run = async () => {
    setAsking(false);
    setBusy(true);
    setError("");
    try {
      await props.free.run();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="overview-free">
      <button class="mw-button mw-box" disabled={busy()} onClick={() => setAsking(true)}>
        <Icon name="delete" /> {busy() ? "Freeing..." : `Free ${formatBytes(props.free.bytes)} on this device`}
      </button>
      <ConfirmPrompt open={asking()} confirmLabel="Free space" onConfirm={() => void run()} onCancel={() => setAsking(false)}
        question={`Remove this channel's files (${formatBytes(props.free.bytes)}) from this device? They stay in the workspace and download again when opened.${risk()}`} />
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}

function Group(props: { group: ChannelOverview["content"][number]; icon: string; onOpen: (target?: LinkTarget) => void }) {
  return (
    <InfoSection title={props.group.title}>
      <ShortList each={props.group.items}>
        {(item) => (
          <button type="button" class="mw-list-row overview-item mw-box" title={item.title} onClick={() => props.onOpen(item.target)}>
            <Icon name={item.icon ?? props.icon} size={16} />
            <span class="overview-item-title">{item.title}</span>
            <Show when={item.detail}><span class="overview-item-detail">{item.detail}</span></Show>
          </button>
        )}
      </ShortList>
    </InfoSection>
  );
}

function Members(props: { workspaceId: string; members: OverviewMember[]; contribution: string }) {
  const most = () => props.members[0]?.count ?? 1;
  const menu = (e: MouseEvent, m: OverviewMember) => "userId" in m && openContextMenu(e, userMenu(props.workspaceId, m.userId));
  return (
    <Show when={props.members.length > 0} fallback={<p class="hint">Nobody is recorded as taking part.</p>}>
      <ShortList each={props.members}>
        {(m) => (
          <button type="button" class="mw-list-row overview-item overview-member mw-box" disabled={!("userId" in m)} onClick={(e) => menu(e, m)} onContextMenu={(e) => menu(e, m)}>
            <MemberFace workspaceId={props.workspaceId} member={m} size={24} />
            <span class="overview-item-title">{memberName(props.workspaceId, m)}</span>
            <Show when={props.contribution}>
              <span class="overview-item-detail">{plural(m.count, props.contribution)}</span>
              <span class="overview-share" style={{ transform: `scaleX(${m.count / most()})` }} />
            </Show>
          </button>
        )}
      </ShortList>
    </Show>
  );
}

// Every link behind one line, by which end it is written in.
export function LinksPanel(props: {
  edge: Edge | undefined;
  subject: (id: number) => Subject | undefined;
  noun: string;
  onSubject: (id: number) => void;
  onOpen: (id: number, target?: LinkTarget) => void;
}) {
  const ends = () => {
    const edge = props.edge;
    const a = edge && props.subject(edge.a), b = edge && props.subject(edge.b);
    return edge && a && b ? { edge, a, b } : undefined;
  };
  return (
    <Show when={ends()} fallback={<p class="hint">These {props.noun}s are no longer connected.</p>}>
      {(shown) => (
        <InfoPanel>
          <InfoActions>
            <For each={[shown().a.id, shown().b.id]}>
              {(id) => (
                <button class="mw-button mw-box" title={`About this ${props.noun}`} onClick={() => props.onSubject(id)}>
                  <Icon name={props.subject(id)?.icon ?? "link"} /> {props.subject(id)?.name}
                </button>
              )}
            </For>
          </InfoActions>
          <For each={[shown().a.id, shown().b.id]}>
            {(id) => {
              const links = () => shown().edge.links.filter((l) => l.from === id);
              return (
                <Show when={links().length > 0}>
                  <InfoSection title={`In ${props.subject(id)?.name ?? ""} (${links().length.toLocaleString()})`}>
                    <ShortList each={links()} first={shownMore}>
                      {(link) => <LinkRow link={link} from={props.subject(link.from)} to={props.subject(link.to)} onOpen={props.onOpen} />}
                    </ShortList>
                  </InfoSection>
                </Show>
              );
            }}
          </For>
        </InfoPanel>
      )}
    </Show>
  );
}

// Where the link is written, and what it points at.
function LinkRow(props: { link: WebLink; from?: Subject; to?: Subject; onOpen: (id: number, target?: LinkTarget) => void }) {
  const target = () => (props.link.target && props.link.url ? resolveLink(props.link.url)() : undefined);
  const name = () => (props.link.target ? target()?.title ?? "..." : props.to?.name);
  return (
    <div class="overview-link">
      <button type="button" class="mw-list-row overview-item mw-box" title="Open where it is" onClick={() => props.onOpen(props.link.from, props.link.in?.target)}>
        <Icon name={props.link.in?.icon ?? props.from?.icon ?? "link"} size={16} />
        <span class="overview-item-title">{props.link.in?.title ?? props.from?.name}</span>
        <Show when={props.link.in?.detail}><span class="overview-item-detail">{props.link.in!.detail}</span></Show>
      </button>
      <Show when={!props.link.relation}>
        <button type="button" class="mw-list-row overview-item overview-link-target mw-box" title="Open what it links to" onClick={() => props.onOpen(props.link.to, props.link.target)}>
          <Icon name="link" size={14} />
          <span class="overview-item-title">{name()}</span>
        </button>
      </Show>
    </div>
  );
}
