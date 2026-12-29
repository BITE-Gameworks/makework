import { For, Show, createMemo } from "solid-js";
import { relativeTime } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import type { ChannelContext } from "../../types";
import { commitName } from "./commitName";
import type { FieldValue } from "./data";
import { backlinks, fieldsOf, type Catalog, type DataObject, type Field } from "./model";
import ValueInput from "./ValueInput";

export interface ObjectActions {
  // Whether it was saved.
  rename(object: DataObject, name: string): Promise<boolean>;
  rekey(object: DataObject, key: string): Promise<boolean>;
  value(object: DataObject, field: Field, value: FieldValue): void;
  links(object: DataObject, field: Field, targets: number[]): void;
  open(objectId: number): void;
}

// Every field of one object, the objects linking to it and who made it.
export default function ObjectEditor(props: {
  context: ChannelContext; catalog: Catalog; object: DataObject; disabled: boolean; actions: ObjectActions;
  deleting: boolean; onDeleting: (asking: boolean) => void; onDelete: () => void;
}) {
  const type = () => props.catalog.types.find((t) => t.id === props.object.typeId);
  const fields = () => fieldsOf(props.catalog, props.object.typeId);
  const linkedFrom = createMemo(() => backlinks(props.catalog, props.object.id));
  return (
    <div class="objects-editor mw-fade-in">
      <div class="objects-editor-head">
        <input class="mw-input mw-box objects-editor-name" aria-label="Name" value={props.object.name} disabled={props.disabled}
          onChange={(e) => void commitName(e.currentTarget, () => props.object.name, (name) => props.actions.rename(props.object, name))}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <label class="objects-editor-key">Key
          <input class="mw-input mw-box" aria-label="Key" value={props.object.key} disabled={props.disabled} spellcheck={false}
            onChange={(e) => void commitName(e.currentTarget, () => props.object.key, (key) => props.actions.rekey(props.object, key))}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        </label>
      </div>
      <div class="objects-editor-fields">
        <For each={fields()} fallback={<p class="objects-hint">{type()?.name ?? "This type"} has no fields yet.</p>}>
          {(field) => (
            <div class="objects-editor-field" classList={{ wide: field.kind === "longtext" || field.kind === "links" || field.kind === "file" }}>
              <span class="objects-editor-label">{field.name}</span>
              <ValueInput catalog={props.catalog} object={props.object} field={field} disabled={props.disabled}
                onValue={(value) => props.actions.value(props.object, field, value)}
                onLinks={(targets) => props.actions.links(props.object, field, targets)}
                onOpen={props.actions.open} files={props.context.files} />
            </div>
          )}
        </For>
      </div>
      <Show when={linkedFrom().length > 0}>
        <div class="objects-backlinks">
          <span class="objects-editor-label">Linked from</span>
          <div class="objects-links">
            <For each={linkedFrom()}>
              {(link) => (
                <span class="objects-chip mw-box">
                  <button type="button" class="objects-chip-name" onClick={() => props.actions.open(link.object.id)}>
                    {link.object.name} <span class="objects-chip-detail">{link.field.name}</span>
                  </button>
                </span>
              )}
            </For>
          </div>
        </div>
      </Show>
      <p class="objects-meta">
        Added by {props.context.users.get(props.object.authorId).displayName}, changed {relativeTime(props.object.updatedAt)}
      </p>
      <Show when={!props.disabled}>
        <div>
          <button type="button" class="mw-button mw-box" classList={{ confirming: props.deleting }} aria-expanded={props.deleting}
            onClick={() => props.onDeleting(!props.deleting)}>
            <Icon name="delete" /> Delete
          </button>
          <ConfirmPrompt open={props.deleting} confirmLabel="Delete" question={`Delete "${props.object.name}"? Links to it are removed too.`}
            onCancel={() => props.onDeleting(false)} onConfirm={props.onDelete} />
        </div>
      </Show>
    </div>
  );
}
