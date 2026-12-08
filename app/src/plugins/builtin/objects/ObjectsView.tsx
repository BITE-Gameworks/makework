import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import { userMessage } from "../../../api/client";
import { copyText } from "../../../core/clipboard";
import { copyLink } from "../../../core/linkText";
import { Icon } from "../../../theme/icons";
import Collapse from "../../../ui/Collapse";
import { saveBlob } from "../../../ui/saveBlob";
import HistoryControls from "../../../ui/HistoryControls";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import { createProgressive } from "../../../ui/progressive";
import ResizeHandle from "../../../ui/ResizeHandle";
import type { ChannelContext, MenuEntry } from "../../types";
import {
  addField, addObject, addType, createCatalog, deleteField, deleteObjects, deleteType, duplicateObject, setField, setFormat,
  setLinks, setObject, setType, setValues,
} from "./data";
import TypeMark from "./TypeMark";
import FieldsEditor, { type FieldActions, type TypeActions } from "./FieldsEditor";
import {
  exportText, fieldsOf, isLinkKind, objectMatcher, type DataObject, type ExportFormat, type Field, type ObjectType,
} from "./model";
import ObjectEditor, { type ObjectActions } from "./ObjectEditor";
import { detailWidth, lastType, rememberType, saveDetailWidth, saveTypesWidth, setDetailWidth, setTypesWidth, typesWidth } from "./panels";
import ValueInput from "./ValueInput";
import "../views.css";
import "./objects.css";

// Table columns past these many fields are left to the object's panel.
const maxColumns = 12;
const formatLabels: Record<ExportFormat, string> = { json5: "JSON5", json: "JSON" };

// Types of objects on the left, the objects of the chosen type as a table, and the chosen object (or the type's fields)
// on the right.
export default function ObjectsView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const api = ctx.api;
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  const catalog = createCatalog(api, ctx.channel.id);
  const data = () => catalog.value;
  const canEdit = () => ctx.can("edit_content");
  const panes = createPanes<"types" | "detail">();
  // null: every type.
  const [typeId, setTypeId] = createSignal<number | null>(lastType(place));
  const [selectedId, setSelectedId] = createSignal<number | null>(null);
  const [showFields, setShowFields] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [newType, setNewType] = createSignal("");
  const [newObject, setNewObject] = createSignal("");
  const [error, setError] = createSignal("");
  // The object whose panel asks whether to delete it.
  const [deleting, setDeleting] = createSignal<number | null>(null);

  const type = createMemo(() => data().types.find((t) => t.id === typeId()) ?? null);
  createEffect(() => {
    if (catalog.loaded && typeId() !== null && !type()) setTypeId(null);
  });
  createEffect(on(typeId, (id) => rememberType(place, id), { defer: true }));
  const byId = createMemo(() => new Map(data().objects.map((o) => [o.id, o])));
  const selected = () => byId().get(selectedId() ?? -1) ?? null;
  const counts = createMemo(() => {
    const map = new Map<number, number>();
    for (const o of data().objects) map.set(o.typeId, (map.get(o.typeId) ?? 0) + 1);
    return map;
  });
  const matches = createMemo(() => objectMatcher(data(), query()));
  const listed = createMemo(() => data().objects.filter((o) => (typeId() === null || o.typeId === typeId()) && matches()(o)));
  const list = createProgressive(listed, { from: "start", first: 60, key: typeId });
  const columns = createMemo(() => (type() ? fieldsOf(data(), type()!.id).slice(0, maxColumns) : []));
  const typeName = (id: number) => data().types.find((t) => t.id === id)?.name ?? "";
  const typeOf = (id: number) => data().types.find((t) => t.id === id);

  const run = (action: Promise<unknown>): Promise<void> => action.then(() => { setError(""); }, (e) => { setError(userMessage(e)); });
  const open = (id: number) => {
    const object = byId().get(id);
    if (!object) return;
    if (typeId() !== null && typeId() !== object.typeId) setTypeId(object.typeId);
    setShowFields(false);
    setSelectedId(id);
    panes.close();
  };

  let handledTarget: unknown = null;
  createEffect(() => {
    const target = ctx.target();
    if (target?.kind !== "object" || target === handledTarget || !catalog.loaded) return;
    handledTarget = target;
    if (byId().has(Number(target.id))) open(Number(target.id));
  });

  // ---- edits, each undoable where it can be put back as it was

  const edit = (label: string, apply: () => Promise<unknown>, revert: () => Promise<unknown>) =>
    run(apply().then(() => ctx.history.push({ label, undo: revert, redo: apply })));

  const objectActions: ObjectActions = {
    rename(object, name) {
      const { id, name: before } = object;
      if (name !== before) edit(`rename ${before}`, () => setObject(api, id, { name }), () => setObject(api, id, { name: before }));
    },
    rekey(object, key) {
      const { id, key: before } = object;
      if (key !== before) edit(`change the key of ${object.name}`, () => setObject(api, id, { key }), () => setObject(api, id, { key: before }));
    },
    value(object, field, value) {
      const { id } = object;
      const before = object.values[field.id] ?? null;
      edit(`edit ${field.name} of ${object.name}`, () => setValues(api, id, { [field.id]: value }), () => setValues(api, id, { [field.id]: before }));
    },
    links(object, field, targets) {
      const { id } = object;
      const before = [...(object.links[field.id] ?? [])];
      edit(`edit ${field.name} of ${object.name}`, () => setLinks(api, id, field.id, targets), () => setLinks(api, id, field.id, before));
    },
    open,
  };

  const fieldActions: FieldActions = {
    add: (name, kind) => run(addField(api, type()!.id, name, kind)),
    change(field, changes) {
      const { id, name, kind, config } = field;
      const before = { name, kind, config: { ...config } };
      // A new kind can drop values that don't fit it, so it can't be undone.
      if (changes.kind !== undefined) void run(setField(api, id, changes));
      else edit(`edit the field ${name}`, () => setField(api, id, changes), () => setField(api, id, { name: before.name, config: before.config }));
    },
    move(field, by) {
      const fields = fieldsOf(data(), field.typeId);
      const at = fields.findIndex((f) => f.id === field.id);
      const other = fields[at + by];
      if (!other) return;
      const [a, b] = [field.z, other.z];
      const [fieldId, otherId] = [field.id, other.id];
      const swap = (za: number, zb: number) => Promise.all([setField(api, fieldId, { z: za }), setField(api, otherId, { z: zb })]);
      // Two fields with the same place (made at once on two devices) get apart.
      edit(`move the field ${field.name}`, () => swap(b === a ? a + by : b, a), () => swap(a, b));
    },
    remove: (field) => run(deleteField(api, field.id)),
  };

  const createType = async (e: SubmitEvent) => {
    e.preventDefault();
    const name = newType().trim();
    if (!name) return;
    await run(addType(api, ctx.channel.id, name).then(({ id }) => {
      setNewType("");
      setTypeId(id);
      setShowFields(true);
      setSelectedId(null);
    }));
  };

  const createObject = async (e: SubmitEvent) => {
    e.preventDefault();
    const name = newObject().trim();
    const t = type();
    if (!name || !t) return;
    await run(addObject(api, t.id, name).then(({ id }) => {
      setNewObject("");
      let current = id;
      ctx.history.push({
        label: `add ${name}`,
        undo: () => deleteObjects(api, [current]),
        redo: () => addObject(api, t.id, name).then((made) => { current = made.id; }),
      });
      setShowFields(false);
      setSelectedId(id);
    }));
  };

  // ---- export

  const fileName = (format: ExportFormat, t?: ObjectType) =>
    `${(t?.name ?? ctx.channel.name).replace(/[\\/:*?"<>|\s]+/g, "-") || "objects"}.${format}`;
  const save = (format: ExportFormat, t?: ObjectType) =>
    saveBlob(new Blob([exportText(data(), format, t ? [t.id] : undefined)], { type: "application/json" }), fileName(format, t));
  const copy = (format: ExportFormat, t?: ObjectType) =>
    void copyText(exportText(data(), format, t ? [t.id] : undefined), `Copied as ${formatLabels[format]}`);
  const exportMenu = (e: MouseEvent) => {
    const formats: ExportFormat[] = data().format === "json" ? ["json", "json5"] : ["json5", "json"];
    const t = type() ?? undefined;
    ctx.openContextMenu(e, [
      ...formats.map((format) => ({ label: `Save as ${fileName(format)}`, icon: "download", action: () => save(format) })),
      ...(t ? formats.map((format) => ({ label: `Save only ${t.name} as ${formatLabels[format]}`, icon: "download", action: () => save(format, t) })) : []),
      "separator",
      ...formats.map((format) => ({ label: `Copy ${t ? t.name : "everything"} as ${formatLabels[format]}`, icon: "copy", action: () => copy(format, t) })),
      "separator",
      {
        label: "Format of the readable folder", icon: "settings", disabled: !canEdit(),
        items: (["json5", "json"] as const).map((format) => ({
          label: formatLabels[format], icon: data().format === format ? "check" : undefined,
          action: () => void run(setFormat(api, ctx.channel.id, format)),
        })),
      },
    ]);
  };

  // ---- menus

  // Menus hold plain actions only: the plugin's package draws its view with its own copy of Solid, and markup it put in
  // the app's menu would mix the two. Renaming, colors and deleting are in the panels.
  const editFields = (id: number) => {
    setTypeId(id);
    setSelectedId(null);
    setShowFields(true);
  };
  const typeMenu = (e: MouseEvent, t: ObjectType) => {
    e.preventDefault();
    const { id } = t;
    ctx.openContextMenu(e, [
      { label: canEdit() ? "Edit type and fields" : "Fields", icon: "settings", action: () => editFields(id) },
      { label: "Save as JSON5", icon: "download", action: () => save("json5", t) },
      { label: "Save as JSON", icon: "download", action: () => save("json", t) },
    ]);
  };

  const objectMenu = (e: MouseEvent, object: DataObject) => {
    e.preventDefault();
    const { id, key } = object;
    const entries: MenuEntry[] = [
      { label: "Open", icon: "info", action: () => open(id) },
      { label: "Copy link", icon: "link", action: () => copyLink(ctx.linkTo({ kind: "object", id })) },
      { label: "Copy key", icon: "copy", action: () => void copyText(key, "Key copied") },
    ];
    if (canEdit()) entries.push(
      { label: "Duplicate", icon: "add", action: () => void run(duplicateObject(api, id).then((made) => setSelectedId(made.id))) },
      "separator",
      { label: "Delete...", icon: "delete", danger: true, action: () => { open(id); setDeleting(id); } });
    ctx.openContextMenu(e, entries);
  };

  const typeActions: TypeActions = {
    rename: (t, name) => {
      const { id, name: before } = t;
      if (name !== before) edit(`rename ${before}`, () => setType(api, id, { name }), () => setType(api, id, { name: before }));
    },
    color: (t, color) => {
      const { id, color: before } = t;
      edit(`change the color of ${t.name}`, () => setType(api, id, { color }), () => setType(api, id, { color: before }));
    },
    icon: (t, icon) => {
      const { id } = t;
      const before = t.icon ? { name: t.icon, svg: t.iconSvg } : null;
      edit(icon ? `change the icon of ${t.name}` : `remove the icon of ${t.name}`, () => setType(api, id, { icon }), () => setType(api, id, { icon: before }));
    },
    remove: (t) => run(deleteType(api, t.id).then(() => {
      setShowFields(false);
      setTypeId(null);
    })),
  };

  const removeObject = (object: DataObject) => {
    const { id } = object;
    setDeleting(null);
    void run(deleteObjects(api, [id]).then(() => { if (selectedId() === id) setSelectedId(null); }));
  };

  const detailOpen = () => showFields() ? !!type() : !!selected();

  return (
    <div class="view objects-view">
      <header class="view-header">
        <PaneButton panes={panes} pane="types" icon="view-list" label="Types" />
        <div class="objects-search">
          <Icon name="search" size={16} />
          <input class="mw-input mw-box view-input" type="search" placeholder="Search, or filter like damage>10 rarity:rare"
            aria-label="Search objects" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
        </div>
        <div class="view-tools view-history mw-box">
          <HistoryControls history={ctx.history} onError={(e) => setError(userMessage(e))} />
        </div>
        <div class="view-tools mw-box">
          <Show when={type()}>
            <button class="icon-button" classList={{ on: showFields() }} title={`Fields of ${type()!.name}`} aria-label="Fields"
              aria-pressed={showFields()} onClick={() => { setShowFields(!showFields()); panes.close(); }}>
              <Icon name="settings" />
            </button>
          </Show>
          <button class="icon-button" title="Export as JSON5 or JSON" aria-label="Export" disabled={!catalog.loaded} onClick={exportMenu}>
            <Icon name="download" />
          </button>
          <PaneButton panes={panes} pane="detail" icon="info" label="Details" />
        </div>
      </header>
      <Collapse open={!!error()}><p class="view-error">{error()}</p></Collapse>
      <div class="objects-body">
        <nav class="objects-types" classList={panes.classes("types", "left")} style={{ width: typesWidth() ? `${typesWidth()}px` : undefined }}
          aria-label="Types">
          <div class="objects-type-list mw-scroll-fade">
            <button type="button" class="objects-type" classList={{ active: typeId() === null }} onClick={() => { setTypeId(null); setShowFields(false); panes.close(); }}>
              <Icon name="channel-objects" size={14} /><span class="objects-type-name">All objects</span>
              <span class="objects-count">{data().objects.length}</span>
            </button>
            <For each={data().types}>
              {(t) => (
                <button type="button" class="objects-type" classList={{ active: typeId() === t.id }} onContextMenu={(e) => typeMenu(e, t)}
                  onClick={() => { setTypeId(t.id); setSelectedId(null); setShowFields(false); panes.close(); }}>
                  <TypeMark type={t} />
                  <span class="objects-type-name">{t.name}</span>
                  <span class="objects-count">{counts().get(t.id) ?? 0}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={canEdit()}>
            <form class="objects-new-type" onSubmit={(e) => void createType(e)}>
              <input class="mw-input mw-box" placeholder="New type" aria-label="New type name" value={newType()} onInput={(e) => setNewType(e.currentTarget.value)} />
              <button type="submit" class="icon-button" title="Add type" aria-label="Add type" disabled={!newType().trim()}><Icon name="add" /></button>
            </form>
          </Show>
          <ResizeHandle edge="right" label="Resize types" setWidth={setTypesWidth} save={saveTypesWidth} />
        </nav>

        <main class="objects-main">
          <Show when={catalog.loaded && data().types.length === 0}>
            <div class="objects-empty mw-fade-in">
              <p>Make a type first, like Item, Enemy or Character, then give it fields and add objects of it.</p>
              <p class="objects-hint">Everything exports as JSON5 or JSON for a game to read, and shows in the workspace's readable folder.</p>
            </div>
          </Show>
          <Show when={data().types.length > 0}>
            <Show when={type() && canEdit()}>
              <form class="objects-new-object" onSubmit={(e) => void createObject(e)}>
                <input class="mw-input mw-box" placeholder={`New ${type()!.name}`} aria-label={`New ${type()!.name} name`} value={newObject()}
                  onInput={(e) => setNewObject(e.currentTarget.value)} />
                <button type="submit" class="mw-button primary mw-box" disabled={!newObject().trim()}><Icon name="add" /> Add</button>
              </form>
            </Show>
            <div class="objects-table-wrap mw-scroll-fade">
              <table class="objects-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <Show when={!type()}><th>Type</th><th>Key</th></Show>
                    <For each={columns()}>{(field) => <th classList={{ number: field.kind === "number" }}>{field.name}</th>}</For>
                  </tr>
                </thead>
                <tbody>
                  <For each={list.shown()}>
                    {(object) => (
                      <tr classList={{ selected: selectedId() === object.id && !showFields() }} onContextMenu={(e) => objectMenu(e, object)}>
                        <td class="objects-name-cell">
                          <button type="button" class="objects-open" onClick={() => open(object.id)}>{object.name}</button>
                        </td>
                        <Show when={!type()}>
                          <td><TypeMark type={typeOf(object.typeId)} /> {typeName(object.typeId)}</td>
                          <td class="objects-key">{object.key}</td>
                        </Show>
                        <For each={columns()}>
                          {(field) => <TableCell field={field} object={object} />}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <Show when={catalog.loaded && data().types.length > 0 && listed().length === 0}>
                <p class="objects-hint objects-none">{query().trim() ? "Nothing matches." : type() ? `No ${type()!.name} yet.` : "No objects yet."}</p>
              </Show>
            </div>
          </Show>
        </main>

        <Show when={detailOpen()}>
          <aside class="objects-detail mw-scroll-fade" classList={panes.classes("detail", "right")}
            style={{ width: detailWidth() ? `${detailWidth()}px` : undefined }}>
            <ResizeHandle edge="left" label="Resize details" setWidth={setDetailWidth} save={saveDetailWidth} />
            <Switch>
              <Match when={showFields() && type()}>
                {(t) => (
                  <div class="objects-detail-inner mw-fade-in">
                    <FieldsEditor catalog={data()} type={t()} count={counts().get(t().id) ?? 0} disabled={!canEdit()}
                      actions={fieldActions} typeActions={typeActions} />
                  </div>
                )}
              </Match>
              <Match when={selected()}>
                {(object) => (
                  <div class="objects-detail-inner">
                    <ObjectEditor context={ctx} catalog={data()} object={object()} disabled={!canEdit()} actions={objectActions}
                      deleting={deleting() === object().id} onDeleting={(asking) => setDeleting(asking ? object().id : null)}
                      onDelete={() => removeObject(object())} />
                  </div>
                )}
              </Match>
            </Switch>
          </aside>
        </Show>
      </div>
    </div>
  );

  function TableCell(cell: { field: Field; object: DataObject }) {
    return (
      <td classList={{ number: cell.field.kind === "number", longtext: cell.field.kind === "longtext" }}>
        <Show when={!isLinkKind(cell.field.kind) && cell.field.kind !== "longtext"} fallback={
          <Show when={cell.field.kind === "longtext"} fallback={
            <ValueInput catalog={data()} object={cell.object} field={cell.field} disabled compact onValue={() => undefined}
              onLinks={() => undefined} onOpen={open} />
          }>
            <button type="button" class="objects-open objects-excerpt" onClick={() => open(cell.object.id)}>
              {String(cell.object.values[cell.field.id] ?? cell.field.config.default ?? "")}
            </button>
          </Show>
        }>
          <ValueInput catalog={data()} object={cell.object} field={cell.field} disabled={!canEdit()} compact
            onValue={(value) => objectActions.value(cell.object, cell.field, value)}
            onLinks={(targets) => objectActions.links(cell.object, cell.field, targets)} onOpen={open} />
        </Show>
      </td>
    );
  }
}
