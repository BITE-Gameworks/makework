import { For, Show, createSignal } from "solid-js";
import { userMessage, type PluginClient } from "../../../api/client";
import { copyText } from "../../../core/clipboard";
import { Icon } from "../../../theme/icons";
import Dialog from "../../../ui/Dialog";
import ModeSwitch from "../../../ui/ModeSwitch";
import Notice from "../../../ui/Notice";
import type { ChannelContext } from "../../types";
import AccountMark from "./AccountMark";
import { connectAccount, needsRedirect, serverOf, ways } from "./connect";
import { addAccount } from "./data";
import { webLink } from "./model";
import { platformOf, platforms, type PlatformId } from "./platforms/list";

type Kind = "connected" | "hand";
const kinds = [
  { value: "connected" as const, label: "Connected", icon: "link" },
  { value: "hand" as const, label: "By hand", icon: "assignee" },
];

// Adding an account: pick the platform, then sign in, or just name an account that is posted to by hand.
export default function ConnectDialog(props: { open: boolean; context: ChannelContext; api: PluginClient; platform: PlatformId | null; onClose: () => void }) {
  const [picked, setPicked] = createSignal<PlatformId | null>(null);
  const platform = () => picked() ?? props.platform;
  const [chosenKind, setKind] = createSignal<Kind | null>(null);
  const [values, setValues] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const connect = () => props.context.services?.connect;
  const way = () => ways[platform()!];
  // X's connection costs its owner money, so by hand is what it starts with.
  const kind = (): Kind => (!way() ? "hand" : chosenKind() ?? (platform() === "x" && !props.platform ? "hand" : "connected"));
  const set = (key: string, value: string) => setValues({ ...values(), [key]: value });
  const reset = () => {
    setPicked(null);
    setKind(null);
    setValues({});
    setError("");
  };
  const close = () => {
    reset();
    props.onClose();
  };

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const id = platform();
    if (!id || busy()) return;
    setBusy(true);
    setError("");
    try {
      if (kind() === "connected") await addAccount(props.api, props.context.channel.id, await connectAccount(connect()!, id, values()));
      else {
        const handle = (values().handle ?? "").trim().replace(/^@/, "");
        const server = id === "mastodon" ? serverOf(handle) : undefined;
        await addAccount(props.api, props.context.channel.id, {
          platform: id, handle, name: handle, url: webLink(values().url ?? ""), remoteId: "", config: server ? { server } : {}, credentialId: null, botId: null, followers: null,
        });
      }
      close();
    } catch (cause) {
      setError(userMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const field = (key: string, label: string, options: { secret?: boolean; placeholder?: string; required?: boolean } = {}) => (
    <label class="socials-field">
      <span>{label}</span>
      <input class="mw-input mw-box" type={options.secret ? "password" : "text"} autocomplete="off" spellcheck={false} placeholder={options.placeholder} required={options.required}
        value={values()[key] ?? ""} onInput={(e) => set(key, e.currentTarget.value)} />
    </label>
  );

  return (
    <Dialog open={props.open} title={platform() ? `Add ${platformOf(platform()!)!.label}` : "Add an account"} onClose={close} class="socials-connect">
      <Show when={platform()} keyed fallback={
        <div class="socials-platforms">
          <For each={platforms}>{(p) =>
            <button type="button" class="mw-choice mw-box" onClick={() => setPicked(p.id)}>
              <AccountMark platform={p.id} /><span>{p.label}</span>
              <small>{!p.connects ? "By hand" : p.connects.posts && p.connects.inbox ? "Posts, inbox, numbers" : p.connects.posts ? "Posts, numbers" : "Inbox, numbers"}</small>
            </button>
          }</For>
        </div>
      }>{(id) =>
        <form class="socials-form mw-fade-in" onSubmit={(e) => void submit(e)}>
          <Show when={way()}><ModeSwitch label="How to post" value={kind()} options={kinds} onChange={setKind} /></Show>
          <Show when={kind() === "connected"} fallback={
            <>
              <p class="socials-hint">MakeWork opens the site with your text ready, and you press its Post button. Free, and nothing to set up.</p>
              {field("handle", id === "other" ? "Name" : "Handle", { required: true, placeholder: id === "mastodon" ? "studio@mastodon.social" : "" })}
              {field("url", "Link to the profile (optional)", { placeholder: "https://" })}
            </>
          }>
            <Show when={connect()} fallback={<p class="socials-hint">Accounts are connected in the desktop app. By hand works everywhere.</p>}>
              <Show when={connect()!.allowed()} fallback={<p class="socials-hint">Connecting an account keeps its sign-in as a workspace credential, which needs the permission to store credentials.</p>}>
                <ol class="socials-steps"><For each={way()!.steps}>{(step) => <li>{step}</li>}</For></ol>
                <a class="socials-link" href={way()!.page.url} target="_blank" rel="noreferrer"><Icon name="open-external" size={14} />{way()!.page.label}</a>
                <Show when={needsRedirect(id)}>
                  <p class="socials-hint">Give the app this redirect address:{" "}
                    <button type="button" class="socials-copy" title="Copy" onClick={() => void copyText(connect()!.redirect)}><code>{connect()!.redirect}</code><Icon name="copy" size={12} /></button>
                  </p>
                </Show>
                <For each={way()!.fields}>{(f) => field(f.key, f.optional ? `${f.label} (optional)` : f.label, { secret: f.secret, placeholder: f.placeholder, required: !f.optional })}</For>
                <p class="socials-hint">The sign-in becomes a credential that you own. Choose who may post with it in Workspace settings &gt; Credentials.</p>
              </Show>
            </Show>
          </Show>
          <Notice message={error()} onDismiss={() => setError("")} />
          <div class="socials-buttons">
            <Show when={!props.platform}><button type="button" class="mw-button mw-box" disabled={busy()} onClick={reset}>Back</button></Show>
            <button type="submit" class="mw-button mw-box primary" disabled={busy() || (kind() === "connected" && !connect()?.allowed())}>
              <Show when={busy()}><span class="mw-spinner" /></Show>{kind() === "hand" ? "Add" : busy() ? "Connecting" : "Connect"}
            </button>
          </div>
        </form>
      }</Show>
    </Dialog>
  );
}
