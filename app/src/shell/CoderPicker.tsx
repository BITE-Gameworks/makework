// In a terminal's bar: which Coding agent bot the agent in it works as, changed here at once, also while it runs. Free
// Coders are offered too: picking one takes it.
import { Show, createMemo, createResource, onCleanup } from "solid-js";
import { freeCoders, hostCoderHere, managesBots, servedCoders, untilServed } from "../agents/coderAccess";
import { switchCoder } from "../agents/connector";
import { desktopError } from "../core/desktop";
import { member } from "../core/members";
import { showToast } from "../core/notices";
import { workspaceApi } from "../core/workspaces";
import type { CodeTerminal } from "../plugins/builtin/code/terminals";
import Select from "../ui/Select";

const startMs = 20_000;

export default function CoderPicker(props: { place: string; workspaceId: string; terminal: CodeTerminal }) {
  const coders = createMemo(() => servedCoders(props.workspaceId));
  const [freeRows, { refetch }] = createResource(() => props.workspaceId, (id) => freeCoders(id).catch(() => []));
  // The terminal's workspace stays the same while its bar is shown.
  // eslint-disable-next-line solid/reactivity
  onCleanup(workspaceApi(props.workspaceId).plugin("bots").onEvent((event) => { if (event?.table === "bots_bots") void refetch(); }));
  const free = () => (managesBots(props.workspaceId) ? freeRows.latest ?? [] : []).filter((row) => !coders().includes(Number(row.user_id)));
  const current = () => coders().find((id) => id === props.terminal.coderId);
  const options = () => [
    // Until an agent connects, the connector picks the Coder that fits it.
    ...(current() === undefined ? [{ value: 0, label: coders().length ? "Coder: automatic" : "No Coder" }] : []),
    ...coders().map((id) => ({ value: id, label: member(props.workspaceId, id).displayName })),
    ...free().map((row) => ({ value: Number(row.user_id), label: `${String(row.nickname)} (free)` })),
  ];
  const pick = async (id: number) => {
    if (!id || id === current()) return;
    const { workspaceId, place, terminal } = props;
    const { key } = terminal;
    try {
      const row = free().find((r) => Number(r.user_id) === id);
      if (row) {
        await hostCoderHere(workspaceId, row);
        if (!await untilServed(workspaceId, startMs, id)) throw new Error(`${String(row.nickname)} is still starting. Pick it again in a moment.`);
      }
      await switchCoder(workspaceId, place, key, id);
      showToast(`The agent in this terminal works as ${member(workspaceId, id).displayName} now.`);
    } catch (e) {
      showToast(desktopError(e).message);
    }
  };
  return (
    <Show when={coders().length + free().length > 0}>
      <Select label="Coding agent bot of this terminal" value={current() ?? 0} options={options()} onChange={(id) => void pick(id)} />
    </Show>
  );
}
