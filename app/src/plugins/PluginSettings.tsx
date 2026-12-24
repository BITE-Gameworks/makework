import { For, Show, createSignal, type JSX } from "solid-js";
import { installPlugin, isEnabled, loadErrors, plugins, setEnabled, sharesWithWorkspace, uninstallPlugin, updatePlugin } from "./registry";
import { detailedMessage } from "../api/client";
import { showToast } from "../core/notices";
import Notice from "../ui/Notice";
import { Switch } from "../ui/Switch";
import { createFileDrop, DropHint } from "../ui/FileDrop";
import type { PluginManifest } from "./types";
import PluginIcon from "./PluginIcon";
import PluginSettingsForm from "./PluginSettingsForm";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { credentialGrants, revokeCredentialGrant, revokeCredentialGrants } from "../core/pluginCredentials";
import { dropSearchServer } from "../core/searchHere";
import { knownWorkspaceName } from "../core/workspaces";
import "./PluginSettings.css";

export default function PluginSettings() {
  const [error, setError] = createSignal("");
  const done = (text: string) => {
    setError("");
    showToast(text);
  };

  const installFile = async (file: File) => {
    try {
      const manifest = await installPlugin(await file.arrayBuffer());
      done(`Installed ${manifest.name} ${manifest.version}`);
    } catch (e) {
      setError(`Could not install ${file.name}: ${detailedMessage(e)}`);
    }
  };
  const drop = createFileDrop((data) => {
    const file = [...data.files].find((candidate) => candidate.name.toLowerCase().endsWith(".mwp"));
    if (file) void installFile(file);
    else setError("Drop a .mwp plugin package to install it.");
  });

  const onInstall: JSX.EventHandler<HTMLInputElement, Event> = (event) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void installFile(file);
  };

  return (
    <div class="plugin-settings" {...drop.on}>
      <DropHint show={drop.over()} label="Drop a .mwp plugin package to install" />
      <div class="plugin-toolbar">
        <h2>Plugins</h2>
        <label class="mw-button primary mw-box">
          Install from file<input type="file" accept=".mwp" hidden onChange={onInstall} />
        </label>
      </div>
      <p class="hint">
        Plugins installed here run inside the app with full access, like any program you install.
        Only install plugins you trust. Views that a workspace sends always run sandboxed.
      </p>
      <div class="plugin-error"><Notice message={error()} onDismiss={() => setError("")} /></div>
      <For each={loadErrors()}>{(problem) => <p class="warning">Not loaded: {problem}</p>}</For>

      <div class="plugin-columns">
        <div>
          <PluginSection title="Built in" records={plugins().filter((r) => r.origin === "built-in" && !sharesWithWorkspace(r))} />
          <PluginSection title="Built in, shared as packages"
            hint="Workspaces keep these as packages, so members whose app is older install the newest from the workspace."
            records={plugins().filter((r) => (r.origin === "built-in" && sharesWithWorkspace(r)) || r.updatesBuiltIn)} />
        </div>
        <div>
          <PluginSection title="Installed" records={plugins().filter((r) => r.origin === "installed" && !r.updatesBuiltIn)}
            onUpdate={async (id, file) => {
              const manifest = await updatePlugin(id, await file.arrayBuffer());
              done(`Updated ${manifest.name} to ${manifest.version}`);
            }}
            onError={(file, e) => setError(`Could not update ${file.name}: ${detailedMessage(e)}`)} />
        </div>
      </div>
    </div>
  );
}

function PluginSection(props: {
  title: string;
  hint?: string;
  records: ReturnType<typeof plugins>;
  onUpdate?: (id: string, file: File) => Promise<void>;
  onError?: (file: File, error: unknown) => void;
}) {
  return (
    <section>
      <h3 class="plugin-section-title">{props.title}</h3>
      <Show when={props.hint}><p class="hint">{props.hint}</p></Show>
      <ul class="plugin-list">
        <For each={props.records}>
          {(record) => {
            const m = record.plugin.manifest;
            let picker!: HTMLInputElement;
            const [settingsOpen, setSettingsOpen] = createSignal(false);
            return (
              <li class="plugin-card mw-box" classList={{ disabled: !isEnabled(m.id) }}>
                <PluginIcon manifest={m} installed={record.origin === "installed"} />
                <div class="plugin-info">
                  <h3>{m.name} <span class="muted">{m.version}{record.updatesBuiltIn ? ", updated from a workspace" : ""}</span></h3>
                  <p class="muted">{m.id}{m.author ? ` by ${m.author}` : ""}</p>
                  <Show when={m.description}><p>{m.description}</p></Show>
                  <p class="muted">{contributions(m, record.plugin.channelViews)}</p>
                </div>
                <div class="plugin-actions">
                  <Switch checked={isEnabled(m.id)} onChange={(on) => setEnabled(m.id, on)} label="Enabled" />
                  <Show when={record.origin === "installed" && !record.updatesBuiltIn}>
                    <Show when={props.onUpdate}>
                      <button class="mw-button mw-box" onClick={() => picker.click()}>Update from file</button>
                      <input ref={picker} type="file" accept=".mwp" hidden onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (file && props.onUpdate) void props.onUpdate(m.id, file).catch((error) => props.onError?.(file, error));
                      }} />
                    </Show>
                    <button class="mw-button mw-box" onClick={() => { revokeCredentialGrants(m.id); dropSearchServer(m.id); uninstallPlugin(m.id); }}>Remove</button>
                  </Show>
                  <Show when={record.plugin.settings?.length}>
                    <Disclosure class="plugin-settings-toggle" open={settingsOpen()} onToggle={() => setSettingsOpen(!settingsOpen())}>Settings</Disclosure>
                  </Show>
                </div>
                <Show when={credentialGrants(m.id).length}>
                  <div class="plugin-card-settings">
                    <p class="muted">Allowed to use these workspace credentials on this device:</p>
                    <ul class="plugin-grants">
                      <For each={credentialGrants(m.id)}>{(grant) =>
                        <li>
                          <span>{grant.credentialName} <span class="muted">in {knownWorkspaceName(grant.workspaceId) ?? "a workspace"}</span></span>
                          <button class="mw-button mw-box" onClick={() => revokeCredentialGrant(grant)}>Revoke</button>
                        </li>
                      }</For>
                    </ul>
                  </div>
                </Show>
                <Show when={record.plugin.settings?.length}>
                  <div class="plugin-card-settings">
                    <Collapse open={settingsOpen()}>
                      <PluginSettingsForm pluginId={m.id} settings={record.plugin.settings!} />
                    </Collapse>
                  </div>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
    </section>
  );
}

function contributions(m: PluginManifest, views: Record<string, unknown> | undefined): string {
  const parts: string[] = [];
  const c = m.contributes ?? {};
  if (c.channelTypes?.length) parts.push(`channel types: ${c.channelTypes.map((t) => t.id).join(", ")}`);
  if (views && Object.keys(views).length) parts.push(`views: ${Object.keys(views).join(", ")}`);
  if (c.viewers?.length) parts.push(`file viewers: ${c.viewers.map((v) => v.label).join(", ")}`);
  if (c.themes?.length) parts.push(`themes: ${c.themes.map((t) => t.name).join(", ")}`);
  if (c.iconSets) parts.push(`icon sets: ${Object.keys(c.iconSets).join(", ")}`);
  return parts.join("; ");
}