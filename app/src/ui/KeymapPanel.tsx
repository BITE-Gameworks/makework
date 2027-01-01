// A view's shortcuts, to look up and rebind (core/keymap.ts): click + on an action, then press the keys, a drawing
// pad's button, or a pen or mouse button. `hints` lists what can't be rebound (mouse gestures).
import SearchField from "./SearchField";
import { For, Show, createSignal, onCleanup } from "solid-js";
import { chordLabel, eventChord, pointerChord, spaceChord, type Keymap } from "../core/keymap";
import { Icon } from "../theme/icons";
import "./KeymapPanel.css";

export default function KeymapPanel(props: { keymaps: Keymap[]; hints?: [string, string][] }) {
  const [query, setQuery] = createSignal("");
  const [capturing, setCapturing] = createSignal<{ map: Keymap; id: string } | null>(null);
  const [conflict, setConflict] = createSignal<{ chord: string; map: Keymap; id: string; other: { map: Keymap; id: string } } | null>(null);

  const usedBy = (chord: string, except: { map: Keymap; id: string }) => {
    for (const map of props.keymaps) for (const a of map.actions)
      if (!(map === except.map && a.id === except.id) && map.keysOf(a.id).includes(chord)) return { map, id: a.id };
    return null;
  };
  const labelOf = (map: Keymap, id: string) => map.actions.find((a) => a.id === id)?.label ?? id;

  const bind = (chord: string) => {
    const target = capturing();
    setCapturing(null);
    if (!target || target.map.keysOf(target.id).includes(chord)) return;
    const other = usedBy(chord, target);
    if (other) return setConflict({ chord, ...target, other });
    target.map.set(target.id, [...target.map.keysOf(target.id), chord]);
  };
  const resolve = (move: boolean) => {
    const c = conflict();
    setConflict(null);
    if (!c || !move) return;
    c.other.map.set(c.other.id, c.other.map.keysOf(c.other.id).filter((k) => k !== c.chord));
    c.map.set(c.id, [...c.map.keysOf(c.id), c.chord]);
  };

  // While capturing, the next key press (or pen or mouse button) is the new chord; Esc alone cancels. Space pressed with
  // Ctrl, Alt or Cmd can be held for a further key, so it is the chord itself only once it is let go.
  let withSpace: string | null = null;
  const onKey = (e: KeyboardEvent) => {
    if (!capturing()) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) return setCapturing(null);
    const chord = spaceChord(e) ?? eventChord(e);
    if (!chord) return;
    withSpace = e.code === "Space" && (e.ctrlKey || e.altKey || e.metaKey) ? chord : null;
    if (!withSpace) bind(chord);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== "Space" || !withSpace) return;
    if (capturing()) bind(withSpace);
    withSpace = null;
  };
  const onPointer = (e: PointerEvent) => {
    if (!capturing()) return;
    const chord = pointerChord(e);
    if (!chord) return;
    e.preventDefault();
    e.stopPropagation();
    bind(chord);
  };
  const noMenu = (e: MouseEvent) => capturing() && e.preventDefault();
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("pointerdown", onPointer, true);
  window.addEventListener("contextmenu", noMenu, true);
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("pointerdown", onPointer, true);
    window.removeEventListener("contextmenu", noMenu, true);
  });

  const matches = (label: string, keys: string[]) => {
    const q = query().trim().toLowerCase();
    return !q || label.toLowerCase().includes(q) || keys.some((k) => chordLabel(k).toLowerCase().includes(q));
  };

  return (
    <div class="keymap-panel mw-scroll-fade">
      <SearchField placeholder="Find a shortcut" label="Find a shortcut" value={query()} onInput={setQuery} />
      <p class="keymap-note">Click + and press the keys, a drawing pad's button, or a pen or mouse button. Kept on this device.</p>
      <Show when={conflict()}>
        {(c) => (
          <div class="keymap-conflict mw-box" role="alert">
            <span>{chordLabel(c().chord)} is used for {labelOf(c().other.map, c().other.id)}. Move it to {labelOf(c().map, c().id)}?</span>
            <button class="mw-button primary mw-box" onClick={() => resolve(true)}>Move it</button>
            <button class="mw-button mw-box" onClick={() => resolve(false)}>Cancel</button>
          </div>
        )}
      </Show>
      <For each={props.keymaps}>
        {(map) => (
          <section class="keymap-section">
            <header class="keymap-section-title">
              <span>{map.title}</span>
              <Show when={map.actions.some((a) => map.changed(a.id))}>
                <button class="mw-button mw-box" onClick={() => map.reset()}>Reset all</button>
              </Show>
            </header>
            <For each={map.actions.filter((a) => matches(a.label, map.keysOf(a.id)))}>
              {(a) => {
                const waiting = () => capturing()?.map === map && capturing()?.id === a.id;
                return (
                  <div class="keymap-row" classList={{ changed: map.changed(a.id) }}>
                    <span class="keymap-label">{a.label}</span>
                    <span class="keymap-keys">
                      <For each={map.keysOf(a.id)}>
                        {(chord) => (
                          <span class="keymap-chip mw-box">
                            {chordLabel(chord)}
                            <button class="mw-chip-remove keymap-chip-remove" title={`Remove ${chordLabel(chord)}`} aria-label={`Remove ${chordLabel(chord)}`}
                              onClick={() => map.set(a.id, map.keysOf(a.id).filter((k) => k !== chord))}><Icon name="close" size={10} /></button>
                          </span>
                        )}
                      </For>
                      <button class="mw-add-button keymap-add mw-box" classList={{ waiting: waiting() }} aria-label={`Add a shortcut for ${a.label}`}
                        title={waiting() ? "Press the keys or a button (Esc cancels)" : "Add a shortcut"}
                        onClick={() => setCapturing(waiting() ? null : { map, id: a.id })}>
                        {waiting() ? "Press..." : <Icon name="add" size={12} />}
                      </button>
                      <Show when={map.changed(a.id)}>
                        <button class="icon-button" title="Back to the default" aria-label={`Reset ${a.label}`} onClick={() => map.reset(a.id)}>
                          <Icon name="history" size={14} />
                        </button>
                      </Show>
                    </span>
                  </div>
                );
              }}
            </For>
          </section>
        )}
      </For>
      <Show when={props.hints?.length}>
        <section class="keymap-section">
          <header class="keymap-section-title"><span>Mouse and gestures</span></header>
          <For each={props.hints!.filter(([k, what]) => matches(what, [k]))}>
            {([k, what]) => <div class="keymap-row"><span class="keymap-label">{what}</span><span class="keymap-keys"><span class="keymap-hint">{k}</span></span></div>}
          </For>
        </section>
      </Show>
    </div>
  );
}
