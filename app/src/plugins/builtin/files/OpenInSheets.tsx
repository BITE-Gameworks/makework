import { For, Show, createSignal } from "solid-js";
import { userMessage } from "../../../api/client";
import { linkContext } from "../../../core/links";
import { openChannel } from "../../../core/navigation";
import { canInChannel, channelLabel, workspaces, type Channel } from "../../../core/workspaces";
import Dialog from "../../../ui/Dialog";
import Notice from "../../../ui/Notice";
import type { FileContext } from "../../types";

export default function OpenInSheets(props: { workspaceId: string; file: FileContext; onClose: () => void }) {
  const { workspaceId, file } = props;
  const channels = () => workspaces.byId[workspaceId]?.channels.filter((c) => c.type === "sheets" && canInChannel(workspaceId, c.id, "edit_content"));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const open = async (channel: Channel) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const { importSheets } = await import("../sheets/transfer");
      const id = await importSheets(linkContext(workspaceId, channel).api, channel.id, await file.read(), file.name);
      props.onClose();
      openChannel(workspaceId, channel.id, id === undefined ? undefined : { kind: "sheet", id });
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open title="Open in Sheets" onClose={() => !busy() && props.onClose()}>
      <p>Choose a channel to import a copy of {file.name} as a new sheet.</p>
      <Notice message={error()} onDismiss={() => setError("")} />
      <Show when={busy()}><p role="status">Importing…</p></Show>
      <For each={channels()} fallback={<p>Create a Sheets channel or ask for permission to edit one.</p>}>
        {(channel) => <button class="mw-button mw-box" disabled={busy()} onClick={() => void open(channel)}>
          {channelLabel(workspaceId, channel)}
        </button>}
      </For>
    </Dialog>
  );
}
