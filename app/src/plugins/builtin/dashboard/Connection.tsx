import { Show, createSignal } from "solid-js";
import { type Source } from "./model";

export function Connection(props: {
  source: Source;
  connected: boolean;
  connect: (secret: string) => void;
  disconnect: () => void;
}) {
  const [secret, setSecret] = createSignal("");
  return <div class="db-connection">
    <small>{props.source.text} · every {props.source.seconds}s</small>
    <Show when={!props.connected} fallback={<button class="mw-button mw-box" onClick={props.disconnect}>Disconnect</button>}>
      <small>Connect only to an address you trust. Your device will request it while this view is open.</small>
      <div class="db-actions">
        <Show when={props.source.auth !== "None"}>
          <input class="mw-input mw-box" type="password" autocomplete="off" aria-label={props.source.auth + " credential"}
            placeholder={props.source.auth === "Bearer" ? "Bearer token for this view" : "API key for this view"}
            value={secret()} onInput={(e) => setSecret(e.currentTarget.value)} />
        </Show>
        <button class="mw-button primary mw-box" disabled={props.source.auth !== "None" && !secret().trim()}
          onClick={() => { props.connect(secret().trim()); setSecret(""); }}>Connect</button>
      </div>
    </Show>
  </div>;
}
