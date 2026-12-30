import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import { userMessage } from "../../../api/client";
import { readJson, writeJson } from "../../../core/storage";
import { now } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import HistoryControls from "../../../ui/HistoryControls";
import ModeSwitch from "../../../ui/ModeSwitch";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import Notice from "../../../ui/Notice";
import SearchField from "../../../ui/SearchField";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import AlertsDialog from "./AlertsDialog";
import AccountMark from "./AccountMark";
import Calendar from "./Calendar";
import Composer from "./Composer";
import ConnectDialog from "./ConnectDialog";
import {
  addSnippet, createSocials, deletePost, draftOf, emptyDraft, markPosted, removeAccount, removeSnippet, requestPost, savePost, sendReply, setMessage, setStatus, stopPost, type Draft,
} from "./data";
import Inbox, { type InboxActions } from "./Inbox";
import MetricsView from "./MetricsView";
import { bestTimes, outPosts } from "./metrics";
import { loadSocials, readWith, stateOf, type Account, type PostState } from "./model";
import { byHand, type PlatformId } from "./platforms/list";
import PostList, { type PostActions } from "./PostList";
import { stateNames } from "./stateNames";
import "../views.css";
import "./socials.css";

type Mode = "posts" | "calendar" | "inbox" | "metrics";
const modes = [
  { value: "posts" as const, label: "Posts", icon: "channel-socials" },
  { value: "calendar" as const, label: "Calendar", icon: "calendar" },
  { value: "inbox" as const, label: "Inbox", icon: "messages" },
  { value: "metrics" as const, label: "Metrics", icon: "metrics" },
];
type Shown = "all" | PostState;
type InboxShown = "open" | "mine" | "done" | "all";
const inboxChoices = [{ value: "open" as const, label: "To answer" }, { value: "mine" as const, label: "Assigned to me" }, { value: "done" as const, label: "Done" }, { value: "all" as const, label: "Everything" }];
const periods = [7, 30, 90].map((value) => ({ value, label: `Last ${value} days` }));

export default function SocialsView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const { api } = ctx;
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  const me = () => ctx.users.me() ?? -1;
  const mayUseId = (credentialId: number, userId: number) => !ctx.users.get(userId).bot && (ctx.services?.mayUse(credentialId, userId) ?? false);
  const mayUse = (account: Account) => account.credentialId !== null && mayUseId(account.credentialId, me());
  const live = createSocials(api, ctx.channel.id, mayUseId);
  const data = () => live.value;
  const canEdit = () => ctx.can("edit_content");
  let main: HTMLElement | undefined;
  const panes = createPanes<"accounts" | "composer">("socials", { content: () => main });

  const [mode, setMode] = createSignal<Mode>(readJson<Mode>(`socials.mode.${place}`, "posts"));
  createEffect(on(mode, (m) => writeJson(`socials.mode.${place}`, m), { defer: true }));
  const [accountId, setAccountId] = createSignal<number | null>(null);
  const [query, setQuery] = createSignal("");
  const [shown, setShown] = createSignal<Shown>("all");
  const [inboxShown, setInboxShown] = createSignal<InboxShown>("open");
  const [days, setDays] = createSignal(30);
  const [openId, setOpenId] = createSignal<number | null>(null);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [connecting, setConnecting] = createSignal<{ platform: PlatformId | null } | null>(null);
  const [alerting, setAlerting] = createSignal(false);
  const [openMessage, setOpenMessage] = createSignal<number | null>(null);
  const [removing, setRemoving] = createSignal(false);
  // What is being written, kept on this device until it is saved.
  const draftKey = `socials.draft.${place}`;
  const [draft, setDraft] = createSignal<Draft | null>(readJson<Draft | null>(draftKey, null));
  const [writing, setWriting] = createSignal(false);
  const changeDraft = (value: Draft | null) => {
    setDraft(value);
    writeJson(draftKey, value);
  };

  const account = createMemo(() => data().accounts.find((a) => a.id === accountId()) ?? null);
  const found = (...texts: string[]) => texts.join(" ").toLowerCase().includes(query().trim().toLowerCase());
  const posts = createMemo(() => data().posts.filter((p) => (accountId() === null || p.targets.some((t) => t.accountId === accountId())) && found(p.title, p.text, ...p.targets.map((t) => t.text ?? ""))));
  const listed = createMemo(() => posts().filter((p) => shown() === "all" || stateOf(p, data().accounts, now()) === shown()));
  const messages = createMemo(() => data().messages.filter((m) => (accountId() === null || m.accountId === accountId()) && found(m.fromName, m.fromHandle, m.text)
    && (inboxShown() === "all" || (inboxShown() === "done" ? m.done : !m.done && (inboxShown() === "open" || m.assigneeId === me())))));
  const unanswered = createMemo(() => {
    const counts = new Map<number, number>();
    for (const m of data().messages) if (!m.done) counts.set(m.accountId, (counts.get(m.accountId) ?? 0) + 1);
    return counts;
  });

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action();
      setError("");
      return true;
    } catch (e) {
      setError(userMessage(e));
      return false;
    }
  };
  const write = (value: Draft) => {
    changeDraft(value);
    setWriting(true);
    panes.reveal("composer");
  };
  const newPost = (day?: Date) => {
    // An unsaved new post is gone on with, never dropped.
    const kept = draft();
    const base = kept && kept.id === null && (kept.text || kept.media.length) ? kept : emptyDraft((account() ? [account()!] : data().accounts.length === 1 ? data().accounts : []).map((a) => ({ accountId: a.id, text: null, options: {} })));
    const at = day && new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12);
    write(at && at.getTime() > Date.now() ? { ...base, scheduledAt: at.toISOString() } : base);
  };
  const closeComposer = () => {
    setWriting(false);
    panes.close();
  };
  const save = async (post: boolean) => {
    const value = draft();
    if (!value || busy()) return;
    setBusy(true);
    await run(async () => {
      const id = await savePost(api, ctx.channel.id, me(), value, value.id === null ? undefined : data().posts.find((p) => p.id === value.id));
      changeDraft(null);
      closeComposer();
      setMode("posts");
      setShown("all");
      setOpenId(id);
      if (!post) return;
      // Read again: the approval is for the post as it was saved.
      const saved = await loadSocials(readWith(api), ctx.channel.id, mayUseId);
      const made = saved.posts.find((p) => p.id === id);
      if (made) await requestPost(api, ctx.channel.id, me(), made, made.targets, saved.accounts, mayUseId);
    });
    setBusy(false);
  };

  const postActions: PostActions = {
    edit: (post) => write(draft()?.id === post.id ? draft()! : draftOf(post)),
    duplicate: (post) => write(draftOf(post, true)),
    remove: (post) => void run(() => deletePost(api, post)),
    request: (post, targets) => void run(() => requestPost(api, ctx.channel.id, me(), post, targets, data().accounts, mayUseId)),
    stop: (post) => void run(() => stopPost(api, me(), post, data())),
    posted: (target, link) => void run(() => markPosted(api, target, link)),
    missing: (target) => void run(() => setStatus(api, target.id, "failed")),
  };
  const undoable = (label: string, redo: () => Promise<unknown>, undo: () => Promise<unknown>) => void run(async () => {
    await redo();
    ctx.history.push({ label, undo: async () => void await undo(), redo: async () => void await redo() });
  });
  const inboxActions: InboxActions = {
    done: ({ id }, done) => undoable(done ? "mark as done" : "mark as not done", () => setMessage(api, id, { done }), () => setMessage(api, id, { done: !done })),
    assign: ({ id, assigneeId: before }, userId) => undoable("assign", () => setMessage(api, id, { assignee_id: userId }), () => setMessage(api, id, { assignee_id: before })),
    keep: (text) => void run(() => addSnippet(api, ctx.channel.id, text)),
    forget: (snippet) => void run(() => removeSnippet(api, snippet.id)),
    failed: (e) => setError(userMessage(e)),
    reply: (message, text) => run(() => sendReply(api, ctx.channel.id, me(), message, text)),
  };
  const openPost = (id: number) => {
    setMode("posts");
    setShown("all");
    setQuery("");
    setAccountId(null);
    setOpenId(id);
    requestAnimationFrame(() => main?.querySelector(`[data-post="${id}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  createEffect(() => {
    const target = ctx.target();
    if (!live.loaded) return;
    if (target?.kind === "post") openPost(Number(target.id));
    if (target?.kind === "message") {
      setMode("inbox");
      setInboxShown("all");
      setQuery("");
      setAccountId(null);
      setOpenMessage(Number(target.id));
      requestAnimationFrame(() => main?.querySelector(`[data-message="${target.id}"]`)?.scrollIntoView({ block: "nearest" }));
    }
  });
  const campaigns = createMemo(() => [...new Set(data().posts.map((p) => p.campaign).filter(Boolean))]);
  const times = createMemo(() => (writing() ? bestTimes(outPosts(data(), data().accounts), now()) : []));
  const composerOpen = () => writing() && draft() !== null;

  return (
    <div class="view socials-view">
      <header class="view-header">
        <PaneButton panes={panes} pane="accounts" icon="view-list" label="Accounts" />
        <ModeSwitch label="View" value={mode()} options={modes} onChange={setMode} />
        <SearchField value={query()} onInput={setQuery} placeholder="Search" label="Search posts and messages" />
        <Switch>
          <Match when={mode() === "posts"}>
            <div class="view-tools mw-box"><Select label="Posts shown" value={shown()} onChange={setShown}
              options={[{ value: "all" as Shown, label: "All posts" }, ...(Object.keys(stateNames) as PostState[]).map((value) => ({ value: value as Shown, label: stateNames[value] }))]} /></div>
          </Match>
          <Match when={mode() === "inbox"}><div class="view-tools mw-box"><Select label="Messages shown" value={inboxShown()} options={inboxChoices} onChange={setInboxShown} /></div></Match>
          <Match when={mode() === "metrics"}><div class="view-tools mw-box"><Select label="Days shown" value={days()} options={periods} onChange={setDays} /></div></Match>
        </Switch>
        <Show when={canEdit() && data().accounts.length > 0}>
          <div class="view-tools mw-box"><button type="button" class="mw-button primary mw-box" aria-pressed={composerOpen()} onClick={() => (composerOpen() ? closeComposer() : newPost())}><Icon name="add" size={16} />New post</button></div>
        </Show>
        <Show when={canEdit() && ctx.services?.chats}>
          <div class="view-tools mw-box"><button type="button" class="icon-button" classList={{ on: data().alerts !== null }} title={data().alerts ? "Alerts are on" : "Alerts"} aria-label="Alerts" onClick={() => setAlerting(true)}><Icon name="notification" /></button></div>
        </Show>
        <div class="view-tools view-history mw-box"><HistoryControls history={ctx.history} onError={(e) => setError(userMessage(e))} /></div>
      </header>
      <Notice message={error() || (live.error ? userMessage(live.error) : "")} onDismiss={() => setError("")} />
      <div class="socials-body">
        <nav class="socials-accounts" classList={panes.classes("accounts", "left")} aria-label="Accounts">
          <div class="socials-account-list mw-scroll-fade">
            <button type="button" class="mw-list-row socials-account" classList={{ active: accountId() === null }} onClick={() => { setAccountId(null); panes.close(); }}>
              <Icon name="channel-socials" size={16} /><span class="socials-account-handle">All accounts</span>
            </button>
            <For each={data().accounts}>{(a) =>
              <button type="button" class="mw-list-row socials-account" classList={{ active: accountId() === a.id }} title={a.error || a.name} onClick={() => { setAccountId(a.id); panes.close(); }}>
                <AccountMark platform={a.platform} /><span class="socials-account-handle">{a.handle}</span>
                <Show when={a.error}><Icon name="warning" size={14} /></Show>
                <Show when={unanswered().get(a.id)}>{(n) => <span class="socials-badge" title="To answer">{n()}</span>}</Show>
              </button>
            }</For>
          </div>
          <Show when={canEdit()}><button type="button" class="mw-button mw-box socials-add-account" onClick={() => setConnecting({ platform: null })}><Icon name="add" size={16} />Add account</button></Show>
        </nav>

        <main ref={main} class="socials-main mw-scroll-fade">
          <Show when={account()} keyed>{(a) =>
            <section class="socials-account-head mw-fade-in">
              <AccountMark platform={a.platform} />
              <div><strong>{a.name}</strong>
                <span class="socials-hint">{a.credentialId === null ? "Posted to by hand" : a.config.videos ? "Videos post by themselves, pictures by hand" : byHand(a) ? "Posted to by hand, inbox and numbers connected" : "Connected"}
                  {a.botId !== null ? ` through ${ctx.users.get(a.botId).displayName}` : ""}</span>
                <Show when={a.error}><span class="socials-problem"><Icon name="warning" size={14} />{a.error}</span></Show>
              </div>
              <Show when={a.url}><a class="icon-button" href={a.url} target="_blank" rel="noreferrer" title="Open the profile" aria-label="Open the profile"><Icon name="open-external" /></a></Show>
              <Show when={canEdit()}>
                <Show when={a.credentialId !== null}><button type="button" class="mw-button mw-box" onClick={() => setConnecting({ platform: a.platform })}>Connect again</button></Show>
                <span class="mw-popover-anchor">
                  <button type="button" class="icon-button" title="Remove the account" aria-label="Remove the account" onClick={() => setRemoving(!removing())}><Icon name="delete" /></button>
                  <ConfirmPrompt open={removing()} confirmLabel="Remove" onCancel={() => setRemoving(false)}
                    question={`Remove ${a.handle} with its messages and numbers from this channel? Nothing changes on the platform. Its credential stays in Workspace settings > Credentials.`}
                    onConfirm={() => { setRemoving(false); setAccountId(null); void run(() => removeAccount(api, a.id)); }} />
                </span>
              </Show>
            </section>
          }</Show>
          <Show when={live.loaded}>
            <Show when={data().accounts.length > 0} fallback={
              <div class="socials-empty mw-fade-in">
                <Icon name="channel-socials" size={40} />
                <p>Write once, post to every account, and answer everyone from one inbox.</p>
                <p class="socials-hint">Accounts are free to add. Bluesky and Mastodon connect in a minute; any other site works by hand, with your text ready to paste.</p>
                <Show when={canEdit()}><button type="button" class="mw-button mw-box primary" onClick={() => setConnecting({ platform: null })}><Icon name="add" size={16} />Add an account</button></Show>
              </div>
            }>
              <Switch>
                <Match when={mode() === "posts"}>
                  <Show when={listed().length} fallback={<p class="view-note">{posts().length ? "No posts like that." : "No posts yet."}</p>}>
                    <PostList posts={listed()} accounts={data().accounts} context={ctx} canEdit={canEdit()} mayUse={mayUse} openId={openId()} actions={postActions} />
                  </Show>
                </Match>
                <Match when={mode() === "calendar"}><Calendar posts={posts()} accounts={data().accounts} canEdit={canEdit()} onOpen={(post) => openPost(post.id)} onAdd={newPost} /></Match>
                <Match when={mode() === "inbox"}>
                  <Show when={messages().length} fallback={<p class="view-note">{data().accounts.some((a) => a.credentialId !== null) ? "Nothing to answer." : "Connect an account to get its replies and mentions here."}</p>}>
                    <Inbox messages={messages()} snippets={data().snippets} openId={openMessage()} accounts={data().accounts} context={ctx} canEdit={canEdit()} mayUse={mayUse} actions={inboxActions} />
                  </Show>
                </Match>
                <Match when={mode() === "metrics"}><MetricsView socials={data()} accounts={account() ? [account()!] : data().accounts} days={days()} now={now()} /></Match>
              </Switch>
            </Show>
          </Show>
        </main>

        <Show when={composerOpen()}>
          <aside ref={panes.ref("composer")} class="socials-side" classList={panes.classes("composer", "right")} aria-label="Post">
            <Composer draft={draft()!} accounts={data().accounts} context={ctx} campaigns={campaigns()} times={times()} mayUse={mayUse} busy={busy()} onChange={changeDraft} onSave={() => void save(false)} onPost={() => void save(true)}
              onClose={closeComposer} onError={(e) => setError(userMessage(e))} />
          </aside>
        </Show>
      </div>
      <AlertsDialog open={alerting()} alerts={data().alerts} context={ctx} api={api} onClose={() => setAlerting(false)} />
      <ConnectDialog open={connecting() !== null} platform={connecting()?.platform ?? null} context={ctx} api={api} onClose={() => setConnecting(null)} />
    </div>
  );
}
