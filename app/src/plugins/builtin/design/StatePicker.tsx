// A state group's states (its layers, one shown at a time), to show one or key it.
import Select from "../../../ui/Select";
import type { Editor } from "./editor";
import type { Change } from "./model";
import { shownState, stateChanges } from "./pose";

export const statesOf = (ed: Editor, group: number) => ed.children(group).map((id, i) => ({ value: i, label: ed.node(id)?.name ?? `State ${i + 1}` })).reverse();

// Saves which state a group shows when no animation keys it.
export function showState(ed: Editor, group: number, state: number) {
  const changes = stateChanges({ node: (id) => ed.baseNode(id), children: (id) => ed.children(id) }, group, state);
  if (changes.size) ed.update(changes as Map<number, Change>, "Show state", "visible");
}

// Marks a group as holding states, showing only one of them.
export function setStates(ed: Editor, group: number, on: boolean) {
  const n = ed.baseNode(group);
  if (!n) return;
  const changes = new Map<number, Change>([[group, { props: { ...n.props, states: on } }]]);
  if (on) for (const [id, change] of stateChanges({ node: (id) => ed.baseNode(id), children: (id) => ed.children(id) }, group,
    shownState({ node: (id) => ed.baseNode(id), children: (id) => ed.children(id) }, group))) changes.set(id, change);
  ed.update(changes, on ? "Make states" : "Stop states", "design-group");
}

export default function StatePicker(props: { ed: Editor; group: number; title: string; onPick: (state: number) => void; disabled?: boolean }) {
  return (
    <Select<number> class="design-grow" label={props.title} value={shownState(props.ed, props.group)}
      options={statesOf(props.ed, props.group)} disabled={props.disabled} onChange={props.onPick} />
  );
}
