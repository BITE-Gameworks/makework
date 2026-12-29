import { For, Match, Show, Switch, createMemo } from "solid-js";
import { Checkbox } from "../../../ui/Checkbox";
import { Icon } from "../../../theme/icons";
import { typedNumber } from "../../../core/typedNumber";
import { autoGrow } from "../../../ui/autoGrow";
import Combobox from "../../../ui/Combobox";
import Select from "../../../ui/Select";
import type { ChannelFiles } from "../../types";
import { withinLimits } from "./commitName";
import type { FieldValue } from "./data";
import FileValue from "./FileValue";
import { isFileRef, valueOf, type Catalog, type DataObject, type Field } from "./model";

// One field of one object, edited in place: in a table cell (`compact`) or in the object's panel.
export default function ValueInput(props: {
  catalog: Catalog;
  object: DataObject;
  field: Field;
  disabled: boolean;
  compact?: boolean;
  onValue: (value: FieldValue) => void;
  onLinks: (targets: number[]) => void;
  onOpen?: (objectId: number) => void;
  files?: ChannelFiles;
}) {
  const own = () => props.object.values[props.field.id];
  const shown = () => valueOf(props.object, props.field);
  const label = () => props.field.name;
  const file = () => {
    const value = shown();
    return isFileRef(value) ? value : null;
  };
  const commitText = (text: string) => {
    if (text === String(shown())) return;
    props.onValue(text === "" && props.field.config.default === undefined ? null : text);
  };
  const commitNumber = (input: HTMLInputElement) => {
    const text = input.value.trim();
    if (text === String(shown())) return;
    if (text === "") {
      if (own() !== undefined) props.onValue(null);
      input.value = String(props.field.config.default ?? 0);
      return;
    }
    const typed = typedNumber(text);
    const n = typed === null ? null : withinLimits(typed, props.field.config);
    if (n !== null && n !== own()) props.onValue(n);
    input.value = String(n ?? shown());
  };
  const stepNumber = (input: HTMLInputElement, steps: number) => {
    const next = (typedNumber(input.value) ?? Number(shown())) + steps * (props.field.config.step ?? 1);
    input.value = String(withinLimits(Number(next.toPrecision(12)), props.field.config));
  };
  return (
    <Switch>
      <Match when={props.field.kind === "number"}>
        <input class="mw-input mw-box objects-number" inputmode="decimal" aria-label={label()} disabled={props.disabled}
          classList={{ inherited: own() === undefined }}
          value={String(shown())}
          onBlur={(e) => commitNumber(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              stepNumber(e.currentTarget, e.key === "ArrowUp" ? 1 : -1);
            }
          }} />
      </Match>
      <Match when={props.field.kind === "bool"}>
        <Checkbox class="objects-check" aria-label={label()} disabled={props.disabled} checked={shown() === true}
          onChange={(on) => props.onValue(on)} />
      </Match>
      <Match when={props.field.kind === "choice"}>
        <Select label={label()} disabled={props.disabled} value={String(shown())}
          options={(props.field.config.options ?? []).map((o) => ({ value: o, label: o }))}
          placeholder={String(shown()) || "None"} onChange={(value) => props.onValue(value)} />
      </Match>
      <Match when={props.field.kind === "longtext" && !props.compact}>
        <textarea class="mw-input mw-box objects-longtext" rows={1} aria-label={label()} disabled={props.disabled}
          ref={(el) => autoGrow(el, () => String(shown()))} value={String(shown())}
          onChange={(e) => commitText(e.currentTarget.value)} />
      </Match>
      <Match when={props.field.kind === "file"}>
        <FileValue file={file()} files={props.files} label={label()} disabled={props.disabled}
          compact={props.compact} onFile={(file) => props.onValue(file)} />
      </Match>
      <Match when={props.field.kind === "link" || props.field.kind === "links"}>
        <LinkInput {...props} />
      </Match>
      <Match when={true}>
        <input class="mw-input mw-box objects-text" aria-label={label()} disabled={props.disabled} value={String(shown())}
          title={props.compact ? String(shown()) : undefined}
          onChange={(e) => commitText(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      </Match>
    </Switch>
  );
}

// The objects a link field points at, as chips, and a field to add more (one at most for a single link).
function LinkInput(props: {
  catalog: Catalog;
  object: DataObject;
  field: Field;
  disabled: boolean;
  compact?: boolean;
  onLinks: (targets: number[]) => void;
  onOpen?: (objectId: number) => void;
}) {
  const byId = createMemo(() => new Map(props.catalog.objects.map((o) => [o.id, o])));
  const targets = () => props.object.links[props.field.id] ?? [];
  const candidates = createMemo(() => props.catalog.objects.filter((o) =>
    o.id !== props.object.id && !targets().includes(o.id)
    && (props.field.config.target == null || o.typeId === props.field.config.target)));
  const labelOf = (o: DataObject) => `${o.name} (${o.key})`;
  const add = (text: string) => {
    const wanted = text.trim().toLowerCase();
    if (!wanted) return;
    const found = candidates().find((o) => labelOf(o).toLowerCase() === wanted)
      ?? candidates().find((o) => o.key.toLowerCase() === wanted || o.name.toLowerCase() === wanted);
    if (found) props.onLinks(props.field.kind === "link" ? [found.id] : [...targets(), found.id]);
  };
  return (
    <div class="objects-links" classList={{ compact: props.compact }}>
      <For each={targets()}>
        {(id) => (
          <span class="objects-chip mw-box">
            <button type="button" class="objects-chip-name" title={`Open ${byId().get(id)?.name ?? ""}`} onClick={() => props.onOpen?.(id)}>
              {byId().get(id)?.name ?? "?"}
            </button>
            <Show when={!props.disabled}>
              <button type="button" class="icon-button objects-chip-remove" aria-label={`Remove ${byId().get(id)?.name ?? ""}`}
                onClick={() => props.onLinks(targets().filter((t) => t !== id))}>
                <Icon name="close" size={12} />
              </button>
            </Show>
          </span>
        )}
      </For>
      <Show when={!props.disabled && !props.compact && (props.field.kind === "links" || targets().length === 0)}>
        <Combobox class="objects-link-add" label={`Link ${props.field.name}`} placeholder="Link an object" value=""
          suggestions={candidates().map(labelOf)} onCommit={add} />
      </Show>
    </div>
  );
}
