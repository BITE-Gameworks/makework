import { For, Show, createEffect, createSignal } from "solid-js";
import { relativeTime } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import Avatar from "../../../ui/Avatar";
import Collapse from "../../../ui/Collapse";
import MemberSearch from "../../../ui/MemberSearch";
import { createProgressive } from "../../../ui/progressive";
import type { ChannelContext } from "../../types";
import { AccountName } from "./AccountMark";
import Popover from "../../../ui/Popover";
import { draftReply } from "./ai";
import { lengthFor, maxTextOf, type Account, type Message, type Snippet } from "./model";

export interface InboxActions {
  done(message: Message, done: boolean): void;
  assign(message: Message, userId: number | null): void;
  // Resolves with whether it was sent off.
  reply(message: Message, text: string): Promise<boolean>;
  keep(text: string): void;
  forget(snippet: Snippet): void;
  failed(e: unknown): void;
}
const replyStates = { waiting: "Waiting to be sent", sending: "Sending", sent: "Sent", failed: "Not sent", unsure: "May not have been sent", draft: "" };

// Every account's messages in one list: who wrote, to which account, and what. A reply goes out from that account.
export default function Inbox(props: {
  messages: Message[]; snippets: Snippet[]; openId: number | null; accounts: Account[]; context: ChannelContext; canEdit: boolean; mayUse: (account: Account) => boolean; actions: InboxActions;
}) {
  const [openId, setOpenId] = createSignal<number | null>(null);
  createEffect(() => props.openId !== null && setOpenId(props.openId));
  const [picking, setPicking] = createSignal<number | null>(null);
  const [drafting, setDrafting] = createSignal<number | null>(null);
  const [drafts, setDrafts] = createSignal<Record<number, string>>({});
  const [sending, setSending] = createSignal(false);
  const list = createProgressive(() => props.messages, { from: "start", first: 60 });
  const accountOf = (m: Message) => props.accounts.find((a) => a.id === m.accountId);
  const writing = (id: number) => props.context.presence.others().filter((o) => (o.state as { replying?: number } | null)?.replying === id).map((o) => props.context.users.get(o.userId).displayName);
  const announce = (id: number | null) => props.context.presence.set(id === null ? null : { replying: id });
  const setText = (id: number, text: string) => setDrafts({ ...drafts(), [id]: text });
  const ai = () => (props.context.ai?.on("text") ? props.context.ai : undefined);
  const draft = async (m: Message) => {
    setDrafting(m.id);
    try {
      setText(m.id, await draftReply(ai()!, m, accountOf(m)!));
    } catch (e) {
      props.actions.failed(e);
    } finally {
      setDrafting(null);
    }
  };
  // The message as text with a link back here, for a task board or a chat.
  const passOn = (m: Message) => props.context.share({
    kind: "text", title: m.text.split("\n")[0].slice(0, 100) || `Message from ${m.fromName}`,
    text: [m.text.split("\n").map((line) => `> ${line}`).join("\n"), `${m.fromName} on ${accountOf(m)?.handle ?? "a removed account"}${m.url ? `: ${m.url}` : ""}`, props.context.linkTo({ kind: "message", id: m.id })].join("\n\n"),
  });
  const send = async (m: Message) => {
    setSending(true);
    if (await props.actions.reply(m, drafts()[m.id] ?? "")) {
      setDrafts({ ...drafts(), [m.id]: "" });
      announce(null);
    }
    setSending(false);
  };
  return (
    <div class="socials-inbox" role="list">
      <div class="socials-inbox-head" aria-hidden="true"><span>From</span><span>To</span><span>Message</span><span /></div>
      <For each={list.shown()}>{(m) => {
        const open = () => openId() === m.id;
        const text = () => drafts()[m.id] ?? "";
        const account = () => accountOf(m);
        const left = () => (account() ? maxTextOf(account()!) - lengthFor(account()!.platform, text()) : 0);
        return (
          <div class="socials-message" classList={{ open: open(), done: m.done }} role="listitem" data-message={m.id}>
            <button type="button" class="mw-list-row socials-message-row" aria-expanded={open()} onClick={() => { setOpenId(open() ? null : m.id); announce(null); }}>
              <span class="socials-from" title={m.fromHandle}>{m.fromName}</span>
              <AccountName account={account()} />
              <span class="socials-message-text">{m.text}</span>
              <span class="socials-message-side">
                <Show when={writing(m.id).length}><span class="socials-writing">{writing(m.id)[0]} is replying</span></Show>
                <Show when={m.replies.length}><Icon name="replied-to" size={14} /></Show>
                <Show when={m.assigneeId !== null}><Avatar user={props.context.users.get(m.assigneeId!)} size={18} /></Show>
                <span>{relativeTime(m.at)}</span>
              </span>
            </button>
            <Collapse open={open()}>
              <div class="socials-message-body">
                <p class="socials-post-text">{m.text}</p>
                <div class="socials-message-tools">
                  <Show when={m.url}><a class="socials-link" href={m.url} target="_blank" rel="noreferrer"><Icon name="open-external" size={14} />Open on the site</a></Show>
                  <button type="button" class="mw-button mw-box" title="Make a task of it, or send it to a chat" onClick={() => passOn(m)}><Icon name="share-to" size={14} />Send to...</button>
                  <Show when={props.canEdit}>
                    <button type="button" class="mw-button mw-box" onClick={() => props.actions.done(m, !m.done)}><Icon name={m.done ? "undo" : "check"} size={14} />{m.done ? "Not done" : "Done"}</button>
                    <Show when={m.assigneeId === null} fallback={
                      <button type="button" class="mw-button mw-box" title="Take them off" onClick={() => props.actions.assign(m, null)}>{props.context.users.get(m.assigneeId!).displayName}<Icon name="close" size={12} /></button>
                    }><MemberSearch label="Assign to" placeholder="Assign to" members={props.context.users.assignable()} onPick={(id) => props.actions.assign(m, id)} /></Show>
                  </Show>
                </div>
                <For each={m.replies}>{(r) =>
                  <div class="socials-reply mw-box mw-fade-in">
                    <strong>{props.context.users.get(r.userId).displayName}</strong><span class="socials-post-text">{r.text}</span>
                    <span class="socials-hint" classList={{ "socials-problem": r.status === "failed" || r.status === "unsure" }}>{replyStates[r.status]}{r.error ? `: ${r.error}` : ""}</span>
                  </div>
                }</For>
                <Show when={props.canEdit && account()}>
                  <Show when={props.mayUse(account()!)} fallback={<p class="socials-hint">Replying needs the right to use this account's credential (Workspace settings &gt; Credentials).</p>}>
                    <div class="socials-reply-form">
                      <textarea class="mw-input mw-box socials-text" rows={1} placeholder={`Reply as ${account()!.handle}`} aria-label={`Reply as ${account()!.handle}`} value={text()}
                        ref={(el) => autoGrow(el, text)} onFocus={() => announce(m.id)} onBlur={() => !text() && announce(null)}
                        onInput={(e) => setDrafts({ ...drafts(), [m.id]: e.currentTarget.value })}
                        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text().trim() && left() >= 0 && !sending()) void send(m); }} />
                      <button type="button" class="mw-button mw-box primary" title="Reply (Ctrl+Enter)" disabled={!text().trim() || left() < 0 || sending()} onClick={() => void send(m)}><Icon name="send" size={14} />Reply</button>
                    </div>
                    <div class="socials-chips">
                      <Show when={ai()}>
                        <button type="button" class="mw-button mw-box" title="Writes a draft for you to check" disabled={drafting() !== null} onClick={() => void draft(m)}>
                          <Show when={drafting() === m.id} fallback={<Icon name="ai-generate" size={14} />}><span class="mw-spinner" /></Show>Suggest a reply</button>
                      </Show>
                      <Show when={props.snippets.length}>
                        <span class="mw-popover-anchor">
                          <button type="button" class="mw-button mw-box" aria-expanded={picking() === m.id} onClick={() => setPicking(picking() === m.id ? null : m.id)}><Icon name="notes" size={14} />Saved replies</button>
                          <Popover open={picking() === m.id} onClose={() => setPicking(null)} label="Saved replies" placement="above">
                            <div class="socials-source-list mw-scroll-fade">
                              <For each={props.snippets}>{(s) =>
                                <div class="socials-snippet">
                                  <button type="button" class="mw-list-row" onClick={() => { setText(m.id, s.text); setPicking(null); }}><span>{s.text}</span></button>
                                  <button type="button" class="icon-button" title="Delete it for everyone" aria-label="Delete it" onClick={() => props.actions.forget(s)}><Icon name="close" size={14} /></button>
                                </div>
                              }</For>
                            </div>
                          </Popover>
                        </span>
                      </Show>
                      <Show when={text().trim() && !props.snippets.some((s) => s.text === text().trim())}>
                        <button type="button" class="mw-button mw-box" title="Keep this text for everyone in the channel" onClick={() => props.actions.keep(text())}><Icon name="add" size={14} />Save as a reply</button>
                      </Show>
                    </div>
                    <Show when={left() < 0}><p class="socials-problem">{-left()} characters too long.</p></Show>
                  </Show>
                </Show>
              </div>
            </Collapse>
          </div>
        );
      }}</For>
    </div>
  );
}
