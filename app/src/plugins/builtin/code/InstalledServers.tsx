// Settings > Plugins > Code: the language servers the app can download or take from a file, the space each takes, install
// and uninstall. Why one failed stays beside it until it is tried again.
import { For, Show, createResource, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { userMessage } from "../../../api/client";
import { desktop, desktopError } from "../../../core/desktop";
import { formatBytes } from "../../../core/time";
import Collapse from "../../../ui/Collapse";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import Skeleton from "../../../ui/Skeleton";
import LinkedLibraries from "./LinkedLibraries";
import ManualInstall from "./ManualInstall";
import { serverLanguages } from "./settings";
import "./InstalledServers.css";

export default function InstalledServers() {
  const [servers, { refetch }] = createResource(() => desktop?.code?.installedServers() ?? Promise.resolve([]));
  const [busy, setBusy] = createSignal<string | null>(null);
  const [confirming, setConfirming] = createSignal<string | null>(null);
  const [errors, setErrors] = createStore<Record<string, string>>({});
  const act = async (id: string, task: Promise<unknown>) => {
    setBusy(id);
    setErrors(id, "");
    try {
      await task;
    } catch (e) {
      setErrors(id, userMessage(desktopError(e)));
    }
    setBusy(null);
    void refetch();
  };
  return (
    <Show when={servers()} fallback={<Skeleton kind="line" />}>
      <ul class="code-servers">
        <For each={servers()}>{(server) => {
          const working = () => busy() === server.id || server.installing;
          const name = () => server.found?.split(/[\\/]/).pop();
          const missing = () => !working() && server.size === null && !server.found;
          return (
            <li>
              <div class="code-server-row">
                <div class="code-server-about">
                  <span class="code-server-name">{server.label}</span>
                  <span class="code-server-state">
                    {working() ? (server.size === null ? "Installing..." : "Removing...")
                      : server.size !== null ? formatBytes(server.size) : server.found ? `Uses ${name()} on this computer` : "Not installed"}
                    <Show when={working()}><span class="mw-spinner" /></Show>
                  </span>
                </div>
                <Show when={serverLanguages[server.id]?.libraries}>
                  <span class="code-server-libraries"><LinkedLibraries serverId={server.id} label={server.label} /></span>
                </Show>
                <Show when={!working() && server.size !== null}>
                  <button type="button" class="mw-button mw-box code-server-action" onClick={() => setConfirming(server.id)}>Uninstall</button>
                </Show>
                <Show when={missing() && server.manual}>
                  <button type="button" class="mw-button mw-box code-server-import" title={`Installs ${server.manual!.file}, if you downloaded it yourself`}
                    onClick={() => void act(server.id, desktop!.code!.importServer(server.id))}>Import file...</button>
                </Show>
                <Show when={missing() && server.from}>
                  <button type="button" class="mw-button mw-box code-server-action" title={`Downloads ${server.from}`}
                    onClick={() => void act(server.id, desktop!.code!.installServer(server.id))}>Install</button>
                </Show>
              </div>
              <Collapse open={!!errors[server.id]}><p class="hint warning" role="alert">{errors[server.id]}</p></Collapse>
              <Show when={missing() && server.manual && (errors[server.id] || !server.from)}>
                <p class="hint mw-fade-in"><ManualInstall manual={server.manual!} /></p>
              </Show>
              <Show when={server.size !== null && server.found}>
                <p class="hint">{name()} on this computer is used before this one.</p>
              </Show>
              <ConfirmPrompt open={confirming() === server.id} question={`Remove the ${server.label} language server the app downloaded?`}
                confirmLabel="Uninstall" onCancel={() => setConfirming(null)}
                onConfirm={() => {
                  setConfirming(null);
                  void act(server.id, desktop!.code!.uninstallServer(server.id));
                }} />
            </li>
          );
        }}</For>
      </ul>
    </Show>
  );
}
