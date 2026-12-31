// Which workspace a code editor window works in: another one's channels, or the folder's own that only this computer has.
import { Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { channelType } from "../core/channelTypes";
import {
  canAddChannels, connectEditor, disconnectEditor, docsBeside, editorPlace, inOwnWorkspace, keepOwnWorkspace, openJoined, type ChannelChoice,
} from "../core/codeEditor";
import { desktopError } from "../core/desktop";
import { mainLocation } from "../core/navigation";
import { listJoinedElsewhere } from "../core/serverless";
import { channelLabel, workspaceList, workspaces } from "../core/workspaces";
import Dialog from "../ui/Dialog";
import Notice from "../ui/Notice";
import Select, { type SelectOption } from "../ui/Select";

export default function EditorConnection(props: { open: boolean; onClose: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [workspaceId, setWorkspaceId] = createSignal<string | null>(null);
  const [code, setCode] = createSignal<ChannelChoice | null>(null);
  const [docs, setDocs] = createSignal<ChannelChoice | null>(null);
  const others = createMemo(() => workspaceList().filter((workspace) => !(inOwnWorkspace() && workspace.id === editorPlace()?.workspaceId)));
  const codeName = () => channelType("code").label;
  const docsName = () => channelType("docs").label;

  const channels = (type: string): SelectOption<ChannelChoice>[] => {
    const id = workspaceId();
    if (!id) return [];
    return [
      ...(canAddChannels(id) ? [{ value: "new" as const, label: "New channel", icon: "add" }] : []),
      ...(workspaces.byId[id]?.channels ?? []).filter((channel) => channel.type === type)
        .map((channel) => ({ value: channel.id, label: channelLabel(id, channel), icon: channelType(type).icon })),
    ];
  };
  const first = (type: string) => channels(type)[0]?.value ?? null;

  const choose = async (id: string) => {
    setWorkspaceId(id);
    setError("");
    const suggest = () => {
      const place = editorPlace();
      const here = place?.workspaceId === id ? place : null;
      setCode(here?.code ?? first("code"));
      setDocs(here?.docs ?? (here ? docsBeside(id, here.code) : null) ?? first("docs"));
    };
    suggest();
    // What was last seen of it shows meanwhile.
    setBusy(true);
    const opened = await openJoined(id);
    setBusy(false);
    if (workspaceId() !== id) return;
    if (opened) suggest();
    else setError("That workspace has no data on this computer yet. Open it in MakeWork first.");
  };
  createEffect(on(() => props.open, async (open) => {
    if (!open) return;
    setError("");
    await listJoinedElsewhere();
    if (!props.open) return;
    const known = (id: string | undefined) => others().some((workspace) => workspace.id === id);
    const wanted = [editorPlace()?.workspaceId, mainLocation()?.workspaceId, others()[0]?.id].find(known);
    if (wanted) void choose(wanted);
    else setWorkspaceId(null);
  }));

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      props.onClose();
    } catch (e) {
      setError(desktopError(e).message);
    } finally {
      setBusy(false);
    }
  };
  const connect = () => run(() => connectEditor(workspaceId()!, { code: code()!, docs: docs() }));

  return (
    <Dialog open={props.open} title="Connect to a workspace" onClose={props.onClose}>
      <div class="editor-connect">
        <p>
          The folder's files stay on this computer. Pages are the workspace's: everyone who can see the {docsName()} channel can read them.
        </p>
        <Show when={others().length} fallback={<p class="hint">You aren't in a workspace yet. Create or join one in MakeWork.</p>}>
          <div class="editor-connect-fields">
            <span>Workspace</span>
            <Select value={workspaceId()} label="Workspace" options={others().map(({ id, info }) => ({ value: id, label: info.name }))} onChange={(id) => void choose(id)} />
            <span>{codeName()}</span>
            <Select value={code()} label={`${codeName()} channel`} placeholder="No channel" options={channels("code")} onChange={setCode} disabled={!channels("code").length} />
            <span>{docsName()}</span>
            <Select value={docs()} label={`${docsName()} channel`} placeholder="No channel" options={channels("docs")} onChange={setDocs} disabled={!channels("docs").length} />
          </div>
          <Show when={inOwnWorkspace()}>
            <p class="hint">
              {docs() === "new" ? "Pages written in this window so far are copied to the new channel."
                : "Pages written in this window so far stay in its own workspace. Choose New channel to bring them along."}
            </p>
          </Show>
        </Show>
        <Notice message={error()} onDismiss={() => setError("")} />
        <div class="editor-connect-actions">
          <Show when={others().length}>
            <button class="mw-button primary mw-box" disabled={busy() || !workspaceId() || code() === null} onClick={() => void connect()}>Connect</button>
          </Show>
          <Show when={inOwnWorkspace()} fallback={
            <button class="mw-button mw-box" disabled={busy()} title="Back to a workspace that only this computer has" onClick={() => void run(disconnectEditor)}>Disconnect</button>
          }>
            <button class="mw-button mw-box" disabled={busy()} title="Adds it to your workspaces, so you can invite people to it" onClick={() => void run(keepOwnWorkspace)}>
              Make this a workspace
            </button>
          </Show>
        </div>
      </div>
    </Dialog>
  );
}
