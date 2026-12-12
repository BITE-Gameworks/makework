// Which drive a node run by this app keeps its data on (electron/nodeFolders.js): the home folder's, another drive, or
// a picked folder. Changing it moves what is there.
import { Show, createResource, createSignal, onCleanup } from "solid-js";
import { desktop, desktopError, type NodeKind } from "../core/desktop";
import { showToast } from "../core/notices";
import Select from "../ui/Select";
import { ProgressBar } from "../ui/UploadList";

const gib = 1024 ** 3;
const freeText = (bytes: number | null) => (bytes === null ? undefined : `${bytes < 10 * gib ? (bytes / gib).toFixed(1) : Math.round(bytes / gib)} GB free`);

export default function NodeFolder(props: { kind: NodeKind; disabled?: boolean }) {
  const folders = desktop?.nodeFolders;
  const [now, { refetch }] = createResource(() => folders?.get(props.kind).catch(() => null) ?? null);
  const [moving, setMoving] = createSignal<{ done: number; total: number } | null>(null);
  const [error, setError] = createSignal("");
  if (folders) onCleanup(folders.onProgress((p) => p.kind === props.kind && moving() && setMoving(p)));

  // The drive it is on: the listed one its folder is inside, else the folder itself.
  const current = () => {
    const at = now();
    if (!at?.chosen) return "usual";
    return at.drives.filter((d) => at.dir.startsWith(d.path)).sort((a, b) => b.path.length - a.path.length)[0]?.path ?? "here";
  };
  const options = () => [
    { value: "usual", label: "Home folder" },
    ...(now()?.drives ?? []).map((d) => ({ value: d.path, label: d.name, detail: freeText(d.free) })),
    ...(current() === "here" ? [{ value: "here", label: now()!.dir }] : []),
    { value: "pick", label: "Another folder..." },
  ];
  const move = async (to: string) => {
    if (to === current() || to === "here" || moving()) return;
    setError("");
    setMoving({ done: 0, total: 0 });
    try {
      const result = await folders!.move(props.kind, to);
      if (result) showToast(result.found ? "Using the data that was there already" : result.moved ? "Moved" : "Saved");
    } catch (e) {
      setError(desktopError(e).message);
    } finally {
      setMoving(null);
      void refetch();
    }
  };

  return (
    <Show when={now()}>
      {(at) => (
        <div class="node-folder">
          <div class="settings-field">
            <span>Keep it on</span>
            <Select label="Where it keeps its data" value={current()} options={options()} disabled={props.disabled || !!moving()} onChange={(to) => void move(to)} />
          </div>
          <Show when={moving()} fallback={<p class="hint">{at().dir}</p>}>
            {(m) => <ProgressBar value={m().total ? m().done / m().total : 0} label="Moving its data" />}
          </Show>
          <Show when={error()}><p class="warning">{error()}</p></Show>
        </div>
      )}
    </Show>
  );
}

export const driveAway = "Its drive isn't connected. It goes on when you connect it.";
