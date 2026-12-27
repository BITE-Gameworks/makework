// In a terminal's bar: which Coding agent bot the agent in it works as, changed here at once, also while it runs.
// Shown when there is something to choose.
import { Show, createMemo } from "solid-js";
import { servedCoders } from "../agents/coderAccess";
import { switchCoder } from "../agents/connector";
import { desktopError } from "../core/desktop";
import { member } from "../core/members";
import { showToast } from "../core/notices";
import type { CodeTerminal } from "../plugins/builtin/code/terminals";
import Select from "../ui/Select";

export default function CoderPicker(props: { place: string; workspaceId: string; terminal: CodeTerminal }) {
  const coders = createMemo(() => servedCoders(props.workspaceId));
  const current = () => coders().find((id) => id === props.terminal.coderId);
  const options = () => [
    // Until an agent connects, the connector picks the Coder that fits it.
    ...(current() === undefined ? [{ value: 0, label: "Coder: automatic" }] : []),
    ...coders().map((id) => ({ value: id, label: member(props.workspaceId, id).displayName })),
  ];
  const pick = async (id: number) => {
    if (!id || id === current()) return;
    try {
      await switchCoder(props.workspaceId, props.place, props.terminal.key, id);
      showToast(`The agent in this terminal works as ${member(props.workspaceId, id).displayName} now.`);
    } catch (e) {
      showToast(desktopError(e).message);
    }
  };
  return (
    <Show when={coders().length > 1}>
      <Select label="Coding agent bot of this terminal" value={current() ?? 0} options={options()} onChange={(id) => void pick(id)} />
    </Show>
  );
}
