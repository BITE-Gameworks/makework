// A workspace that is still getting its changes says so: a line under its name, and in place of the workspace while this
// device downloads it for the first time.
import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import { lookAround, shownSync, type ShownSync } from "../core/syncStatus";
import { ProgressBar } from "../ui/UploadList";
import Collapse from "../ui/Collapse";
import "./SyncStatus.css";

const graceMs = 3_000;
const longMs = 60_000;

const changes = (count: number) => `${count.toLocaleString()} ${count === 1 ? "change" : "changes"}`;

function describe(sync: ShownSync, long: boolean): string {
  if (sync.kind === "looking") return long ? "No other members or nodes online. This may be out of date." : "Looking for other members or nodes...";
  return sync.first ? `Getting the workspace: ${(sync.total - sync.missing).toLocaleString()} of ${changes(sync.total)}` : `Catching up: ${changes(sync.missing)} left`;
}

export function SyncLine(props: { workspaceId: string }) {
  const sync = () => shownSync(props.workspaceId);
  const kind = () => sync()?.kind;
  // How long it has been looking: most connect within the grace, and need no line.
  const [waited, setWaited] = createSignal<"" | "some" | "long">("");
  createEffect(() => {
    void props.workspaceId;
    setWaited("");
    if (kind() !== "looking") return;
    const timers = [setTimeout(() => setWaited("some"), graceMs), setTimeout(() => setWaited("long"), longMs)];
    onCleanup(() => timers.forEach(clearTimeout));
  });
  const shown = () => {
    const now = sync();
    return now && (now.kind === "behind" || waited()) ? now : null;
  };
  // Keeps its last words while it folds away.
  const [text, setText] = createSignal("");
  createEffect(() => {
    const now = shown();
    if (now) setText(describe(now, waited() === "long"));
  });
  return (
    <Collapse open={shown() !== null}>
      <div class="sync-line">
        <span role="status">{text()}</span>
        <Progress sync={shown()} />
      </div>
    </Collapse>
  );
}

export function SyncCover(props: { workspaceId: string }) {
  return (
    <div class="empty-state sync-cover mw-fade-in">
      <Show when={shownSync(props.workspaceId)}>
        {(sync) => <>
          <h2>{describe(sync(), false)}</h2>
          <Progress sync={sync()} />
        </>}
      </Show>
      <p>The oldest changes come first, so until this is done the workspace looks like it did a while ago.</p>
      <button class="mw-button mw-box" onClick={() => lookAround(props.workspaceId)}>Look around meanwhile</button>
    </div>
  );
}

function Progress(props: { sync: ShownSync | null }) {
  const behind = () => (props.sync?.kind === "behind" ? props.sync : null);
  return (
    <Show when={behind()}>
      {(b) => <ProgressBar value={1 - b().missing / b().total} label="Changes received" />}
    </Show>
  );
}
