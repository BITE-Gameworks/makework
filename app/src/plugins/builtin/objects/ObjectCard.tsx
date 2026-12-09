import { For, Match, Show, Switch, createMemo, splitProps, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { ChannelFiles } from "../../types";
import { FileImage } from "./FileValue";
import { fieldsOf, isFileRef, isImage, isLinkKind, textOf, valueOf, type Catalog, type DataObject, type FileRef } from "./model";
import TypeMark from "./TypeMark";

// An object as a card: the first image as its cover, then every field under the name.
export default function ObjectCard(props: { object: DataObject; catalog: Catalog; files?: ChannelFiles } & JSX.HTMLAttributes<HTMLElement>) {
  const [own, rest] = splitProps(props, ["object", "catalog", "files", "class"]);
  const fields = () => fieldsOf(own.catalog, own.object.typeId);
  const byId = createMemo(() => new Map(own.catalog.objects.map((o) => [o.id, o])));
  const cover = createMemo(() => {
    for (const field of fields()) {
      const value = own.object.values[field.id];
      if (field.kind === "file" && isFileRef(value) && isImage(value)) return { field, file: value };
    }
    return null;
  });
  const fileIn = (value: unknown): FileRef | null => (isFileRef(value) ? value : null);
  const names = (ids: number[]) => ids.map((id) => byId().get(id)?.name ?? "?").join(", ");
  return (
    <article {...rest} class={`objects-card mw-box ${own.class ?? ""}`}>
      <Show when={cover()}>{(c) => <FileImage class="objects-card-cover" file={c().file} files={own.files} />}</Show>
      <header class="objects-card-head">
        <TypeMark type={own.catalog.types.find((t) => t.id === own.object.typeId)} />
        <strong class="objects-card-name">{own.object.name}</strong>
      </header>
      <dl class="objects-card-fields">
        <For each={fields().filter((f) => f.id !== cover()?.field.id)}>
          {(field) => {
            const value = () => valueOf(own.object, field);
            return (
              <div class="objects-card-field">
                <dt>{field.name}</dt>
                <dd classList={{ longtext: field.kind === "longtext" }}>
                  <Switch fallback={String(textOf(value())) || <span class="muted">None</span>}>
                    <Match when={isLinkKind(field.kind)}>{names(own.object.links[field.id] ?? []) || <span class="muted">None</span>}</Match>
                    <Match when={field.kind === "bool"}>{value() === true ? "Yes" : "No"}</Match>
                    <Match when={field.kind === "file" && fileIn(value())}>
                      {(file) => (
                        <Show when={isImage(file())} fallback={<span class="objects-card-file"><Icon name="file" size={14} /> {file().name}</span>}>
                          <FileImage class="objects-card-image" file={file()} files={own.files} />
                        </Show>
                      )}
                    </Match>
                  </Switch>
                </dd>
              </div>
            );
          }}
        </For>
      </dl>
    </article>
  );
}
