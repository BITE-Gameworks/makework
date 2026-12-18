// A bot's permissions on its card: one row per plugin with Read and Change, the others as a list, and controls for
// all of them at once. Folded by default, since the table grows with every channel type.
import { For, Show, createEffect, createSignal } from "solid-js";
import { botPermissionLabel } from "../core/botCommands";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { permissionInfo, type Permission } from "../p2p/permissions";

export interface PermissionChoice { permission: string; label: string }

const names: Record<string, string> = { channels: "Channels and categories", git: "Git (local copy: commit and pull)" };
const nameOf = (plugin: string) => names[plugin] ?? plugin.charAt(0).toUpperCase() + plugin.slice(1);
const showFilterFrom = 8;

export default function BotPermissions(props: {
  choices: PermissionChoice[];
  granted: string[];
  disabled: boolean;
  // The workspace permission a choice brings that the member looking lacks, so they can't give it.
  lacking: (permission: string) => Permission | null;
  onChange: (granted: string[]) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const has = (p: string) => props.granted.includes(p);
  const offered = (p: string) => props.choices.some((c) => c.permission === p);
  const plugins = () => [...new Set(props.choices.flatMap((c) => /^(read|write):(.+)$/.exec(c.permission)?.[2] ?? []))];
  const others = () => props.choices.filter((c) => !/^(read|write):/.test(c.permission));
  const shown = () => {
    const words = filter().trim().toLowerCase();
    return plugins().filter((p) => !words || p.includes(words) || nameOf(p).toLowerCase().includes(words));
  };

  const set = (changes: Record<string, boolean>) => {
    const next = new Set(props.granted);
    for (const [p, on] of Object.entries(changes)) if (offered(p) && !(on && !has(p) && props.lacking(p))) on ? next.add(p) : next.delete(p);
    props.onChange(props.choices.map((c) => c.permission).filter((p) => next.has(p)));
  };
  // Changing a plugin's data needs reading it; taking reading away takes changing too.
  const setRead = (plugins: string[], on: boolean) =>
    set(Object.fromEntries(plugins.flatMap((p) => [[`read:${p}`, on], ...(on ? [] : [[`write:${p}`, false]])])));
  const setWrite = (plugins: string[], on: boolean) =>
    set(Object.fromEntries(plugins.flatMap((p) => [[`write:${p}`, on], ...(on ? [[`read:${p}`, true]] : [])])));
  const all = (on: boolean) => set(Object.fromEntries(props.choices.map((c) => [c.permission, on])));
  const readOnly = () => set(Object.fromEntries(props.choices.map((c) => [c.permission, c.permission.startsWith("read:")])));

  const column = (kind: "read" | "write") => shown().filter((p) => offered(`${kind}:${p}`));
  const allOn = (kind: "read" | "write") => column(kind).length > 0 && column(kind).every((p) => has(`${kind}:${p}`));
  const someOn = (kind: "read" | "write") => column(kind).some((p) => has(`${kind}:${p}`));
  const titleOf = (p: string) => {
    const missing = props.lacking(p);
    return missing && !has(p) ? `${botPermissionLabel(p)}. Only members with "${permissionInfo[missing].label}" can give it.` : botPermissionLabel(p);
  };
  const count = () => props.choices.filter((c) => has(c.permission)).length;

  return (
    <div class="bot-permissions">
      <Disclosure open={open()} onToggle={() => setOpen(!open())}>
        <strong>Permissions</strong>
        <span class="hint">{count()} of {props.choices.length} allowed</span>
      </Disclosure>
      <Collapse open={open()}>
        <div class="bot-permissions-body">
          <div class="bot-permissions-tools">
            <button class="mw-button mw-box" disabled={props.disabled} onClick={() => all(true)}>Allow all</button>
            <button class="mw-button mw-box" disabled={props.disabled} onClick={readOnly}>Read only</button>
            <button class="mw-button mw-box" disabled={props.disabled} onClick={() => all(false)}>None</button>
            <Show when={plugins().length >= showFilterFrom}>
              <input class="mw-input mw-box bot-permissions-filter" placeholder="Filter by channel type" aria-label="Filter permissions by channel type"
                value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
            </Show>
          </div>
          <Show when={plugins().length}>
            <table class="bot-permission-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <For each={["read", "write"] as const}>{(kind) => (
                    <th>
                      <label class="bot-permission">
                        <input /* lint-allow: a permission grid cell, half-ticked for some */ type="checkbox" disabled={props.disabled || !column(kind).length} checked={allOn(kind)}
                          ref={(box) => createEffect(() => (box.indeterminate = !allOn(kind) && someOn(kind)))}
                          onChange={(e) => (kind === "read" ? setRead : setWrite)(column(kind), e.currentTarget.checked)} />
                        <span>{kind === "read" ? "Read" : "Change"}</span>
                      </label>
                    </th>
                  )}</For>
                </tr>
              </thead>
              <tbody>
                <For each={shown()} fallback={<tr><td colSpan={3} class="hint">No channel type matches.</td></tr>}>{(plugin) => (
                  <tr>
                    <td>{nameOf(plugin)}</td>
                    <For each={["read", "write"] as const}>{(kind) => (
                      <td>
                        <Show when={offered(`${kind}:${plugin}`)}>
                          <input /* lint-allow: a permission grid cell, half-ticked for some */ type="checkbox" disabled={props.disabled || (!has(`${kind}:${plugin}`) && !!props.lacking(`${kind}:${plugin}`))}
                            checked={has(`${kind}:${plugin}`)} aria-label={titleOf(`${kind}:${plugin}`)} title={titleOf(`${kind}:${plugin}`)}
                            onChange={(e) => (kind === "read" ? setRead : setWrite)([plugin], e.currentTarget.checked)} />
                        </Show>
                      </td>
                    )}</For>
                  </tr>
                )}</For>
              </tbody>
            </table>
          </Show>
          <For each={others()}>{(choice) => (
            <label class="bot-permission">
              <input /* lint-allow: a permission grid cell, half-ticked for some */ type="checkbox" disabled={props.disabled || (!has(choice.permission) && !!props.lacking(choice.permission))} checked={has(choice.permission)}
                title={titleOf(choice.permission)}
                onChange={(e) => set({ [choice.permission]: e.currentTarget.checked })} />
              <span>{choice.label}</span>
            </label>
          )}</For>
          <span class="hint">Changes apply when you save the settings.</span>
        </div>
      </Collapse>
    </div>
  );
}
