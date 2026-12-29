import { For, Match, Show, Switch, createSignal } from "solid-js";
import { Checkbox } from "../../../ui/Checkbox";
import { Icon } from "../../../theme/icons";
import ColorSwatches from "../../../ui/ColorSwatches";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import IconSearch from "../../../ui/IconSearch";
import Popover from "../../../ui/Popover";
import Select from "../../../ui/Select";
import { typedNumber } from "../../../core/typedNumber";
import { commitName } from "./commitName";
import TypeMark from "./TypeMark";
import { fieldKinds, fieldsOf, kindLabels, type Catalog, type Field, type FieldConfig, type FieldKind, type ObjectType } from "./model";

export interface FieldActions {
  add(name: string, kind: FieldKind): Promise<void>;
  change(field: Field, changes: { name?: string; kind?: FieldKind; config?: FieldConfig }): Promise<boolean>;
  move(field: Field, by: -1 | 1): void;
  remove(field: Field): Promise<void>;
}

export interface TypeActions {
  rename(type: ObjectType, name: string): Promise<boolean>;
  color(type: ObjectType, color: string): void;
  icon(type: ObjectType, icon: { name: string; svg: string } | null): void;
  remove(type: ObjectType): void;
}

export const typeColors = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#3e63dd", "#8e4ec6", "#d6409f", "#8b8d98"];
const kindOptions = fieldKinds.map((k) => ({ value: k, label: kindLabels[k] }));
const optionsText = (options?: string[]) => (options ?? []).join(", ");
const optionsFrom = (text: string) => [...new Set(text.split(",").map((o) => o.trim()).filter(Boolean))];

// A type's name, icon and color, and the fields every object of it has: name, kind, default and limits.
export default function FieldsEditor(props: {
  catalog: Catalog; type: ObjectType; count: number; disabled: boolean; actions: FieldActions; typeActions: TypeActions;
}) {
  const [confirming, setConfirming] = createSignal(false);
  const [picking, setPicking] = createSignal(false);
  const fields = () => fieldsOf(props.catalog, props.type.id);
  const [name, setName] = createSignal("");
  const [kind, setKind] = createSignal<FieldKind>("text");
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!name().trim()) return;
    await props.actions.add(name().trim(), kind());
    setName("");
  };
  return (
    <div class="objects-fields">
      <div class="objects-type-head">
        <div class="objects-type-title">
          <span class="objects-icon-pick">
            <button type="button" class="icon-button mw-box objects-icon-button" classList={{ empty: !props.type.iconSvg }}
              aria-label={props.type.iconSvg ? "Change icon" : "Set icon"} title={props.type.iconSvg ? "Change icon" : "Set icon"}
              aria-expanded={picking()} disabled={props.disabled} onClick={() => setPicking(!picking())}>
              <Show when={props.type.iconSvg} fallback={<Icon name="emoji" size={18} />}>
                <TypeMark type={props.type} size={18} />
              </Show>
            </button>
            <Popover open={picking()} onClose={() => setPicking(false)} label="Type icon" placement="below">
              <div class="objects-icon-popover">
                <IconSearch canEdit={!props.disabled} pickLabel="Use" onPick={(name, svg) => { setPicking(false); props.typeActions.icon(props.type, { name, svg }); }} />
                <Show when={props.type.icon}>
                  <button type="button" class="mw-button mw-box" onClick={() => { setPicking(false); props.typeActions.icon(props.type, null); }}>
                    <Icon name="close" /> Remove icon
                  </button>
                </Show>
              </div>
            </Popover>
          </span>
          <input class="mw-input mw-box objects-editor-name" aria-label="Type name" value={props.type.name} disabled={props.disabled}
            onChange={(e) => void commitName(e.currentTarget, () => props.type.name, (name) => props.typeActions.rename(props.type, name))}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        </div>
        <div class="objects-type-colors">
          <ColorSwatches colors={typeColors} label="Type color" none small disabled={props.disabled} value={props.type.color}
            onPick={(color) => props.typeActions.color(props.type, color)} />
          <Show when={!props.disabled}>
            <button type="button" class="mw-button mw-box objects-type-delete" classList={{ confirming: confirming() }} aria-expanded={confirming()}
              onClick={() => setConfirming(!confirming())}>
              <Icon name="delete" /> Delete type
            </button>
          </Show>
        </div>
        <Show when={!props.disabled}>
          <ConfirmPrompt open={confirming()} confirmLabel="Delete type"
            question={`Delete "${props.type.name}" with its ${props.count} ${props.count === 1 ? "object" : "objects"}? Links to them are removed too.`}
            onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); props.typeActions.remove(props.type); }} />
        </Show>
      </div>
      <h3 class="objects-detail-title">Fields</h3>
      <For each={fields()} fallback={<p class="objects-hint">No fields yet. Every object has a name; add the fields it needs below.</p>}>
        {(field, i) => <FieldRow catalog={props.catalog} field={field} first={i() === 0} last={i() === fields().length - 1}
          disabled={props.disabled} actions={props.actions} />}
      </For>
      <Show when={!props.disabled}>
        <form class="objects-field-add" onSubmit={(e) => void submit(e)}>
          <input class="mw-input mw-box" placeholder="New field" aria-label="New field name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
          <Select label="Kind of the new field" value={kind()} options={kindOptions} onChange={setKind} />
          <button type="submit" class="mw-button primary mw-box" disabled={!name().trim()}><Icon name="add" /> Add field</button>
        </form>
      </Show>
    </div>
  );
}

function FieldRow(props: { catalog: Catalog; field: Field; first: boolean; last: boolean; disabled: boolean; actions: FieldActions }) {
  const [confirming, setConfirming] = createSignal(false);
  const config = () => props.field.config;
  const setConfig = (changes: Partial<FieldConfig>) => {
    const next: FieldConfig = { ...config(), ...changes };
    for (const key of Object.keys(next) as (keyof FieldConfig)[]) if (next[key] === undefined) delete next[key];
    void props.actions.change(props.field, { config: next });
  };
  const typeOptions = () => [{ value: 0, label: "Any type" }, ...props.catalog.types.map((t) => ({ value: t.id, label: t.name, swatch: t.color || undefined }))];
  return (
    <div class="objects-field mw-box">
      <div class="objects-field-head">
        <input class="mw-input mw-box objects-field-name" aria-label="Field name" value={props.field.name} disabled={props.disabled}
          onChange={(e) => void commitName(e.currentTarget, () => props.field.name, (name) => props.actions.change(props.field, { name }))}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <Select label="Kind" value={props.field.kind} options={kindOptions} disabled={props.disabled}
          onChange={(kind) => void props.actions.change(props.field, { kind })} />
        <Show when={!props.disabled}>
          <div class="objects-field-tools">
            <button type="button" class="icon-button" title="Move up" aria-label="Move up" disabled={props.first} onClick={() => props.actions.move(props.field, -1)}>
              <Icon name="sort-up" size={14} />
            </button>
            <button type="button" class="icon-button" title="Move down" aria-label="Move down" disabled={props.last} onClick={() => props.actions.move(props.field, 1)}>
              <Icon name="sort-down" size={14} />
            </button>
            <button type="button" class="icon-button" classList={{ on: confirming() }} title="Delete field" aria-label="Delete field"
              aria-expanded={confirming()} onClick={() => setConfirming(!confirming())}>
              <Icon name="delete" size={14} />
            </button>
          </div>
        </Show>
      </div>
      <ConfirmPrompt open={confirming()} question={`Delete the field "${props.field.name}" and every object's value for it?`} confirmLabel="Delete field"
        onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); void props.actions.remove(props.field); }} />
      <div class="objects-field-config">
        <Switch>
          <Match when={props.field.kind === "number"}>
            <For each={[["default", "Default"], ["min", "Min"], ["max", "Max"], ["step", "Step"]] as const}>
              {([key, label]) => (
                <label>{label}
                  <input class="mw-input mw-box" inputmode="decimal" disabled={props.disabled} value={config()[key] === undefined ? "" : String(config()[key])}
                    onChange={(e) => {
                      const typed = typedNumber(e.currentTarget.value);
                      if (typed !== null || !e.currentTarget.value.trim()) setConfig({ [key]: typed ?? undefined });
                      else e.currentTarget.value = String(config()[key] ?? "");
                    }} />
                </label>
              )}
            </For>
          </Match>
          <Match when={props.field.kind === "bool"}>
            <Checkbox class="objects-inline" checked={config().default === true} disabled={props.disabled} onChange={(on) => setConfig({ default: on || undefined })} label="Yes by default" />
          </Match>
          <Match when={props.field.kind === "choice"}>
            <label class="objects-wide">Options, separated by commas
              <input class="mw-input mw-box" disabled={props.disabled} value={optionsText(config().options)}
                onChange={(e) => {
                  const options = optionsFrom(e.currentTarget.value);
                  setConfig({ options, default: options.includes(String(config().default)) ? config().default : undefined });
                }} />
            </label>
            <label>Default
              <Select label="Default" disabled={props.disabled} value={String(config().default ?? config().options?.[0] ?? "")}
                options={(config().options ?? []).map((o) => ({ value: o, label: o }))} placeholder="None"
                onChange={(value) => setConfig({ default: value })} />
            </label>
          </Match>
          <Match when={props.field.kind === "link" || props.field.kind === "links"}>
            <label>Links to
              <Select label="Links to" disabled={props.disabled} value={config().target ?? 0} options={typeOptions()}
                onChange={(target) => setConfig({ target: target || null })} />
            </label>
          </Match>
          <Match when={props.field.kind !== "file"}>
            <label class="objects-wide">Default
              <input class="mw-input mw-box" disabled={props.disabled} value={String(config().default ?? "")}
                onChange={(e) => setConfig({ default: e.currentTarget.value || undefined })} />
            </label>
          </Match>
        </Switch>
      </div>
    </div>
  );
}
