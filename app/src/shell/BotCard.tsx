// One bot's settings, permissions, memory and log: in Workspace settings > Bots and in the bot's profile.
import { Dynamic } from "solid-js/web";
import { NumberField } from "../plugins/builtin/design/fields";
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { aiModelNames } from "../core/ai";
import { userMessage } from "../api/client";
import { credentialSecret, credentials } from "../core/credentials";
import { member, memberListVisible, myId } from "../core/members";
import { can } from "../core/roles";
import { workspaceApi, workspaces } from "../core/workspaces";
import { type Row } from "../p2p/permissions";
import Avatar from "../ui/Avatar";
import Combobox, { type Suggestion } from "../ui/Combobox";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import Select from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import "./WorkspaceSettings.css";
import { botLog, runsHere } from "../core/bots";
import { botTypes } from "../plugins/registry";
import { botUsername, cleanBotUsername } from "../core/botName";
import { botPermissionLabel, declares, grantedPermissions } from "../core/botCommands";
import { botConfig, botDevice } from "../core/botConfig";
import { botDeviceId } from "../core/botHosts";
import { canBeFree, isFree, moveBot, noHost } from "../core/botHosting";
import { botPresets, chosenFace, faceByName, plainFace, presetFace } from "../ui/botPresets";
import MemberSearch from "../ui/MemberSearch";
import Collapse from "../ui/Collapse";
import BotPermissions from "./BotPermissions";
import { botPermissionGrants } from "../p2p/permissions";


const channelsOf = (config: Record<string, unknown>, key: string): number[] => (Array.isArray(config[key]) ? (config[key] as unknown[]).map(Number) : []);

const memoryLimit = 64 * 1024;

// What the bot remembers: how much, and a way to empty it.
function BotMemory(props: { workspaceId: string; botId: number }) {
  const [entries, setEntries] = createSignal<Row[]>([]);
  const [asking, setAsking] = createSignal(false);
  const [error, setError] = createSignal("");
  const api = () => workspaceApi(props.workspaceId).plugin("bots");
  const failed = (e: unknown) => setError(userMessage(e));
  const load = () => void api().read("bots_memory", { bot_id: props.botId }).then((rows) => {
    setEntries(rows);
    setError("");
  }, failed);
  load();
  onCleanup(api().onEvent((event) => { if (event.table === "bots_memory") load(); }));
  const size = () => entries().reduce((sum, row) => sum + String(row.key).length + String(row.value ?? "").length, 0);
  const kb = (bytes: number) => `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return (
    <div class="bot-memory">
      <strong>Memory</strong>
      <span class="hint">{entries().length} {entries().length === 1 ? "entry" : "entries"}, {kb(size())} of {kb(memoryLimit)} used.</span>
      <Show when={entries().length > 0 && can(props.workspaceId, "manage_bots")}>
        <button class="mw-button mw-box" onClick={() => setAsking(true)}>Clear memory</button>
      </Show>
      <ConfirmPrompt open={asking()} question="Clear everything this bot remembers (reminders, counters, warnings)?" confirmLabel="Clear"
        onCancel={() => setAsking(false)}
        onConfirm={() => { setAsking(false); void api().call("memory-clear", { bot_id: props.botId }).then(load, failed); }} />
      <Show when={error()}><p class="warning mw-fade-in">{error()}</p></Show>
    </div>
  );
}

// A text field offering what the bot's server lists (models), while still taking anything typed. Refetches when the
// server address changes, and says when the server can't be reached.
function SuggestField(props: { label: string; placeholder?: string; value: string; server: string; suggest: () => Promise<Suggestion[]>; onCommit: (value: string) => void }) {
  const [options] = createResource(() => props.server, () => props.suggest().catch(() => null));
  return (
    <>
      <Combobox label={props.label} placeholder={props.placeholder} value={props.value} suggestions={options() ?? []} onCommit={props.onCommit} />
      <Show when={options() === null}><span class="hint">The server did not answer, so no list. You can still type a name.</span></Show>
    </>
  );
}

// `inProfile`: under the bot's own profile, which already says who it is and what it does.
export function BotRow(props: { workspaceId: string; row: Row; inProfile?: boolean; reload: () => Promise<void>; run: (action: () => Promise<unknown>) => Promise<void> }) {
  const initialConfig = botConfig(props.row);
  const [config, setConfig] = createSignal<Record<string, unknown>>(initialConfig);
  const definition = () => botTypes().find((b) => b.id === String(props.row.type));
  const channelOptions = (type?: string) => (workspaces.byId[props.workspaceId]?.channels ?? []).filter((channel) => !type || channel.type === type).map((channel) => ({
    value: String(channel.id), label: `#${channel.name}`,
  }));
  const categoryOptions = () => (workspaces.byId[props.workspaceId]?.categories ?? []).map((category) => ({ value: String(category.id), label: category.name }));
  const [saved] = createResource(() => props.workspaceId, credentials);
  const credentialOptions = () => (saved() ?? []).map((row) => ({ value: String(row.id), label: String(row.name) }));
  const [choices] = createResource(() => definition() && props.workspaceId,
    () => definition()?.type.permissionChoices?.(props.workspaceId).catch(() => []) ?? []);
  // Families ("mcp:*") show as their choices, and as any granted one that is no longer listed, so it can be taken back.
  const permissionList = () => {
    const declared = definition()?.type.permissions ?? [];
    const listed = [
      ...declared.filter((p) => !p.endsWith(":*")).map((permission) => ({ permission, label: botPermissionLabel(permission) })),
      ...(choices() ?? []).filter((c) => declares(declared, c.permission)),
    ];
    const shown = new Set(listed.map((p) => p.permission));
    const gone = grantedPermissions(config()).filter((p) => !shown.has(p) && declares(declared, p))
      .map((permission) => ({ permission, label: `${botPermissionLabel(permission)} (no longer listed)` }));
    return [...listed, ...gone];
  };
  const save = () => props.run(async () => {
    await workspaceApi(props.workspaceId).plugin("bots").call("update", { id: props.row.id, config: JSON.stringify(config()) });
    await props.reload();
  });
  const set = (key: string, value: unknown) => setConfig((old) => ({ ...old, [key]: value }));
  // Settings changed here and not saved yet (a key set back to empty counts as unset).
  const unsaved = () => {
    const tidy = (c: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined).toSorted(([a], [b]) => a.localeCompare(b))));
    return tidy(config()) !== tidy(botConfig(props.row));
  };
  const [removing, setRemoving] = createSignal(false);
  // The name and icon live in the bot's member profile (shown everywhere); the nickname is also kept on the bot.
  const profile = (changes: { nickname?: string; avatar?: string }) => props.run(async () => {
    const api = workspaceApi(props.workspaceId);
    const nickname = changes.nickname ?? String(props.row.nickname);
    if (changes.nickname !== undefined) await api.plugin("bots").call("update", { id: props.row.id, nickname });
    await api.plugin("members").call("set-bot-profile", {
      user_id: props.row.user_id, bot_type: String(props.row.type), nickname, bot_number: props.row.bot_number, avatar: changes.avatar ?? null,
    });
    await props.reload();
  });
  const rename = (name: string) => (name.trim() && name.trim() !== String(props.row.nickname) ? profile({ nickname: name.trim() }) : undefined);
  const host = () => Number(props.row.host);
  const hostIsMe = () => host() === myId(props.workspaceId);
  const device = () => botDevice(props.row);
  const onlyHere = () => device() === botDeviceId();
  const [choosingHost, setChoosingHost] = createSignal(false);
  const move = (to: number, only: string | null) => props.run(async () => {
    await moveBot(props.workspaceId, props.row, to, only);
    setChoosingHost(false);
    // Saving other settings later keeps the device chosen here.
    set("_device", only ?? undefined);
    await props.reload();
  });
  const avatar = () => member(props.workspaceId, Number(props.row.user_id)).avatar;
  const faces = [{ value: "", label: "Icon from its name" }, ...Object.entries(botPresets).map(([value, preset]) => ({ value, label: preset.label })), { value: "plain", label: "Generated" }];
  const newFace = () => { const seed = Math.random().toString(36).slice(2, 10); return definition()?.type.look?.presets ? plainFace(seed) : `gen:${seed}`; };
  return (
    <article class="bot-card mw-box">
      <header class="bot-card-header">
        <Show when={!props.inProfile}><Avatar user={member(props.workspaceId, Number(props.row.user_id))} size={48} /></Show>
        <div class="bot-card-title">
          <input class="mw-input mw-box bot-name" aria-label="Bot name" maxLength={48} value={String(props.row.nickname)}
            disabled={!can(props.workspaceId, "manage_bots")}
            onChange={(e) => void rename(e.currentTarget.value)} />
          <Show when={!props.inProfile}><span class="hint">@{cleanBotUsername(String(props.row.username ?? botUsername(String(props.row.type))))}#{String(props.row.bot_number ?? 1)} · {definition()?.type.label ?? String(props.row.type)}</span></Show>
        </div>
        <div class="bot-card-actions">
          <Show when={definition()?.type.look?.presets && can(props.workspaceId, "manage_bots")}>
            <Select label="Icon" options={faces} value={chosenFace(avatar())}
              onChange={(face) => void profile({ avatar: face === "" ? faceByName : face === "plain" ? newFace() : presetFace(face) })} />
          </Show>
          <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")} onClick={() => void profile({ avatar: newFace() })}>New icon</button>
          <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")}
            onClick={() => void props.run(async () => {
              await workspaceApi(props.workspaceId).plugin("bots").call("set-status", { id: props.row.id, status: props.row.status === "enabled" ? "disabled" : "enabled" });
              await props.reload();
            })}>{props.row.status === "enabled" ? "Disable" : "Enable"}</button>
          <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")} onClick={() => setRemoving(true)}>Remove</button>
        </div>
      </header>
      <Show when={!props.inProfile && definition()?.type.description}><p class="hint">{definition()!.type.description}</p></Show>
      <div class="bot-config">
        <For each={Object.entries(definition()?.type.settings ?? {})}>{([key, field]) =>
          <>
          <Show when={field.type === "bool"}>
            <div class="bot-config-switch">
              <Checkbox label={field.label} checked={config()[key] === true} onChange={(on) => set(key, on)} />
            </div>
          </Show>
          <Show when={key !== "channel" && field.type !== "bool"}><Dynamic component={["number", "channels", "categories"].includes(field.type) ? "div" : "label"} class="account-field">
            <span>{field.label}</span>
            <Show when={field.type === "channel"}>
              <Select label={field.label} options={[{ value: "", label: "Not set" }, ...channelOptions(field.channelType)]} value={String(config()[key] ?? "")}
                onChange={(value) => set(key, value === "" ? undefined : Number(value))} />
            </Show>
            <Show when={field.type === "credential"}>
              <Select label={field.label} options={[{ value: "", label: "None" }, ...credentialOptions()]} value={String(config()[key] ?? "")}
                onChange={(value) => set(key, value === "" ? undefined : Number(value))} />
              <span class="hint">{credentialOptions().length ? "Saved under Credentials in this tab." : "Save one under Credentials in this tab first."}</span>
            </Show>
            <Show when={field.type === "channels"}>
              <div class="bot-channels mw-scroll-fade">
                <For each={channelOptions(field.channelType)}>{(option) =>
                  <Checkbox class="bot-permission" checked={channelsOf(config(), key).includes(Number(option.value))} onChange={(on) => {
                        const rest = channelsOf(config(), key).filter((id) => id !== Number(option.value));
                        set(key, on ? [...rest, Number(option.value)] : rest);
                      }}><span>{option.label}</span></Checkbox>
                }</For>
              </div>
              <span class="hint">{channelsOf(config(), key).length ? "Only the channels checked." : "Any channel the bot can see."}</span>
            </Show>
            <Show when={field.type === "categories"}>
              <div class="bot-channels mw-scroll-fade">
                <For each={categoryOptions()}>{(option) =>
                  <Checkbox class="bot-permission" checked={channelsOf(config(), key).includes(Number(option.value))} onChange={(on) => {
                        const rest = channelsOf(config(), key).filter((id) => id !== Number(option.value));
                        const next = on ? [...rest, Number(option.value)] : rest;
                        set(key, next.length ? next : undefined);
                      }}><span>{option.label}</span></Checkbox>
                }</For>
              </div>
              <span class="hint">{channelsOf(config(), key).length ? "Its tools reach only channels in the categories checked. Files in the workspace's folder can still be read by any program run there." : "Any channel the bot can see."}</span>
            </Show>
            <Show when={field.type !== "channel" && field.type !== "channels" && field.type !== "categories" && field.type !== "credential"}>
              <Show when={field.type === "number"} fallback={
                <Show when={field.suggest} fallback={
                  <input class="mw-input mw-box" type={field.secret ? "password" : "text"} placeholder={field.placeholder}
                    value={String(config()[key] ?? field.default ?? "")} onInput={(e) => set(key, e.currentTarget.value)} />
                }>
                  <SuggestField label={field.label} placeholder={field.placeholder} value={String(config()[key] ?? "")}
                    suggest={async () => field.suggest!(config(), await credentialSecret(props.workspaceId, Number(config().apiKey)).catch(() => null), workspaceApi(props.workspaceId).plugin("bots"), props.workspaceId, () => aiModelNames(props.workspaceId))} server={`${String(config().server ?? "")}|${String(config().apiKey ?? "")}`} onCommit={(value) => set(key, value)} />
                </Show>
              }>
                <NumberField label={field.short ?? ""} title={field.label} min={field.min} max={field.max} decimals={field.decimals ?? 2}
                  value={typeof (config()[key] ?? field.default) === "number" ? Number(config()[key] ?? field.default) : null}
                  placeholder={field.placeholder ?? ""} onCommit={(v) => set(key, v)} onClear={field.placeholder ? () => set(key, undefined) : undefined}
                  button={field.placeholder ? { label: `Back to ${field.placeholder.toLowerCase()}`, icon: "undo", onClick: () => set(key, undefined), disabled: config()[key] === undefined } : undefined} />
              </Show>
            </Show>
          </Dynamic></Show>
          </>
        }</For>
        <Show when={definition()?.type.settings?.channel}>
          <label class="account-field">
            <span>Channel</span>
            <Select label="Bot channel" options={channelOptions()} value={String(config().channel ?? "")}
              onChange={(value) => set("channel", Number(value))} />
          </label>
        </Show>
      </div>
      <div class="bot-assignable">
        <Checkbox label="Assignable: shows up when assigning tasks and issues" disabled={!can(props.workspaceId, "manage_bots")} checked={config()._assignable === true}
          onChange={(on) => {
            set("_assignable", on);
            void props.run(async () => {
              const saved = { ...botConfig(props.row), _assignable: on };
              await workspaceApi(props.workspaceId).plugin("bots").call("update", { id: props.row.id, config: JSON.stringify(saved) });
              await props.reload();
            });
          }} />
      </div>
      <Show when={permissionList().length}>
        <BotPermissions choices={permissionList()} granted={grantedPermissions(config())} disabled={!can(props.workspaceId, "manage_bots")}
          lacking={(permission) => (botPermissionGrants[permission] ?? []).find((p) => !can(props.workspaceId, p)) ?? null}
          onChange={(granted) => set("_permissions", granted)} />
      </Show>
      <Show when={grantedPermissions(config()).includes("memory")}>
        <BotMemory workspaceId={props.workspaceId} botId={Number(props.row.id)} />
      </Show>
      <footer class="bot-card-footer">
        <span class="hint">{props.row.status === "enabled" ? "Enabled" : "Disabled"} · {isFree(props.row) ? "free: runs for the first member whose coding agent needs it" : "runs on "}{isFree(props.row) ? "" : hostIsMe() ? "your devices" : `${member(props.workspaceId, host()).displayName}'s devices`}{device() ? (onlyHere() ? ", only this one" : ", only one of them") : ""}</span>
        <Show when={!hostIsMe()}>
          <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")} onClick={() => void move(myId(props.workspaceId)!, null)}>Run on my devices</button>
        </Show>
        <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")} aria-expanded={choosingHost()} onClick={() => setChoosingHost(!choosingHost())}>{isFree(props.row) ? "Choose a host" : "Change host"}</button>
        <Show when={canBeFree(String(props.row.type)) && !isFree(props.row)}>
          <button class="mw-button mw-box" title="No host until a member's coding agent needs it" disabled={!can(props.workspaceId, "manage_bots")} onClick={() => void move(noHost, null)}>Free it</button>
        </Show>
        <Show when={hostIsMe() && definition()?.type.isBusy?.(Number(props.row.user_id))}>
          <button class="mw-button mw-box" disabled={!can(props.workspaceId, "manage_bots")} onClick={() => definition()?.type.stop?.(Number(props.row.user_id))}>Stop</button>
        </Show>
        <span class="bot-save">
          <Show when={unsaved()}><span class="hint">Unsaved changes</span></Show>
          <button class="mw-button mw-box" classList={{ primary: unsaved() }} disabled={!can(props.workspaceId, "manage_bots") || !unsaved()} onClick={() => void save()}>Save settings</button>
        </span>
      </footer>
      <Collapse open={choosingHost()}>
        <div class="bot-host">
          <MemberSearch members={memberListVisible(props.workspaceId).filter((m) => !m.bot)} exclude={[host()]} label="Run the bot on a member's devices"
            placeholder="Find a person..." onPick={(id) => void move(id, null)} />
          <span class="hint">The bot runs on this member's devices, with their AI and local folders, while one of them is open.</span>
        </div>
      </Collapse>
      <Show when={hostIsMe()}>
        <div class="bot-assignable">
          <Checkbox label="Run only on this device, not on others I am signed in on" disabled={!can(props.workspaceId, "manage_bots")} checked={onlyHere()}
            onChange={(on) => void move(host(), on ? botDeviceId() : null)} />
        </div>
      </Show>
      <ConfirmPrompt open={removing()} question={`Remove ${String(props.row.nickname)}? Its settings and memory go with it.`} confirmLabel="Remove"
        onCancel={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          void props.run(async () => {
            await workspaceApi(props.workspaceId).plugin("bots").call("remove", { id: props.row.id });
            await props.reload();
          });
        }} />
      <Show when={hostIsMe()}>
        <Show when={botLog(props.workspaceId, Number(props.row.id)).length} fallback={
          <p class="hint">{runsHere(props.workspaceId, Number(props.row.id)) ? "Running on this device." : "Not running on this device."}</p>
        }>
          <pre class="bot-log mw-box mw-scroll-fade">{botLog(props.workspaceId, Number(props.row.id)).join("\n")}</pre>
        </Show>
      </Show>
    </article>
  );
}
