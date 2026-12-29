import { For, Show, createEffect, createSignal, on } from "solid-js";
import { userMessage, type PluginClient } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import { Checkbox } from "../../../ui/Checkbox";
import Dialog from "../../../ui/Dialog";
import MemberSearch from "../../../ui/MemberSearch";
import Notice from "../../../ui/Notice";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { setAlerts } from "./data";
import { alertKinds, type AlertKind, type Alerts } from "./model";

const every = Object.keys(alertKinds) as AlertKind[];

// Where the channel's bot tells what needs a person. A mention there notifies like any other, on phones too.
export default function AlertsDialog(props: { open: boolean; alerts: Alerts | null; context: ChannelContext; api: PluginClient; onClose: () => void }) {
  const [chatId, setChatId] = createSignal<number | null>(null);
  const [kinds, setKinds] = createSignal<AlertKind[]>(every);
  const [mention, setMention] = createSignal<number[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const services = () => props.context.services;
  const chats = () => services()?.chats?.() ?? [];
  createEffect(on(() => props.open, (open) => {
    if (!open) return;
    setChatId(props.alerts?.chatId ?? chats()[0]?.id ?? null);
    setKinds(props.alerts?.kinds ?? every);
    setMention(props.alerts?.mention ?? [props.context.users.me()].filter((id): id is number => id !== null));
    setError("");
  }));
  const run = async (make: () => Promise<Omit<Alerts, "id"> | null>) => {
    setBusy(true);
    try {
      await setAlerts(props.api, props.context.channel.id, await make());
      props.onClose();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const canHost = () => props.alerts !== null || !!services()?.connect;
  return (
    <Dialog open={props.open} title="Alerts" onClose={props.onClose} class="socials-connect">
      <form class="socials-form" onSubmit={(e) => {
        e.preventDefault();
        void run(async () => ({ botId: props.alerts?.botId ?? await services()!.connect!.bot(), chatId: chatId()!, kinds: kinds(), mention: mention() }));
      }}>
        <p class="socials-hint">The channel's bot writes in a chat channel when something here needs a person.</p>
        <Show when={chats().length} fallback={<p class="socials-problem"><Icon name="warning" size={14} />There is no chat channel to write in.</p>}>
          <label class="socials-field"><span>Chat channel</span><Select label="Chat channel" value={chatId()} options={chats().map((c) => ({ value: c.id, label: c.name }))} onChange={(id) => setChatId(id)} /></label>
        </Show>
        <For each={every}>{(kind) => <Checkbox label={alertKinds[kind]} checked={kinds().includes(kind)} onChange={(on) => setKinds(on ? [...kinds(), kind] : kinds().filter((k) => k !== kind))} />}</For>
        <div class="socials-field"><span>Whom to mention</span>
          <div class="socials-chips">
            <For each={mention()}>{(id) => <button type="button" class="mw-button mw-box" title="Take them off" onClick={() => setMention(mention().filter((other) => other !== id))}>{props.context.users.get(id).displayName}<Icon name="close" size={12} /></button>}</For>
            <MemberSearch label="Mention" placeholder="Add a member" members={props.context.users.list().filter((u) => !u.bot && !mention().includes(u.id))} onPick={(id) => setMention([...mention(), id])} />
          </div>
        </div>
        <Show when={!canHost()}><p class="socials-hint">Alerts are set up in the desktop app: its computer runs the bot.</p></Show>
        <Notice message={error()} onDismiss={() => setError("")} />
        <div class="socials-buttons">
          <Show when={props.alerts}><button type="button" class="mw-button mw-box" disabled={busy()} onClick={() => void run(async () => null)}>Turn off</button></Show>
          <button type="submit" class="mw-button mw-box primary" disabled={busy() || !canHost() || chatId() === null || !kinds().length}>{props.alerts ? "Save" : "Turn on"}</button>
        </div>
      </form>
    </Dialog>
  );
}
