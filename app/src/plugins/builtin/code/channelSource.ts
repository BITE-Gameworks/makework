// A code view's files when they are the channel's: shared with its members, live, and saved by themselves.
import { createStore } from "solid-js/store";
import { onCleanup } from "solid-js";
import { contentBlob, hasContent, refHash, whenKept } from "../../../core/content";
import { safeName } from "../../../core/fileNames";
import { openLiveText } from "../../../core/liveText";
import type { ChannelContext } from "../../types";
import { copyEntry } from "./copying";
import { addFile, addFolder, isTextBlob, moveFile, removeFiles, renameFile, restoreFiles, saveTextCopy, setLanguage } from "./data";
import { exchangeText, prepareFix } from "./fixFiles";
import { rememberedExpanded, rememberedOpen, rememberExpanded, rememberOpen } from "./panels";
import type { CodeSource, CodeText } from "./source";
import { createCodeTree } from "./tree";

const textLimit = 1024 * 1024;
// A text is saved as a plain copy this long after typing stops, in milliseconds.
const saveDelay = 3000;

export function createChannelSource(ctx: ChannelContext, place: string, onError: (error: unknown) => void, onSaved: (id: number, text: string) => void): CodeSource {
  const api = ctx.api;
  const channelId = ctx.channel.id;
  const [dirty, setDirty] = createStore<Record<number, boolean>>({});
  const edited = new Map<number, { name: string; text: CodeText; timer?: ReturnType<typeof setTimeout> }>();
  onCleanup(() => edited.forEach(({ timer }) => clearTimeout(timer)));
  const texts = new Map<number, ReturnType<typeof openLiveText>>();
  // The file opened last follows others' changes as they come; the other open ones take them in when opened again.
  let followed: number | undefined;

  const save = async (id: number) => {
    const unsaved = edited.get(id);
    if (!unsaved) return "saved" as const;
    clearTimeout(unsaved.timer);
    edited.delete(id);
    const text = unsaved.text.ytext.toString();
    setDirty(id, false);
    try {
      await saveTextCopy(api, id, unsaved.name, text, ctx.workspace.id);
      onSaved(id, text);
    } catch (e) {
      if (!edited.has(id)) edited.set(id, { name: unsaved.name, text: unsaved.text });
      setDirty(id, true);
      onError(e);
    }
    return "saved" as const;
  };
  const added = (id: number) => ({ id, undo: () => removeFiles(api, [id]), redo: () => restoreFiles(api, [id]) });

  return {
    local: false,
    tree: createCodeTree(api, channelId),
    ready: Promise.resolve([]),
    remembered: { open: rememberedOpen(place), expanded: rememberedExpanded(place) },
    rememberOpen: (ids) => rememberOpen(place, ids),
    rememberExpanded: (ids) => rememberExpanded(place, ids),
    // electron/codeTools.js writes each name through the same safeName.
    diskName: (file) => safeName(file.name),
    alone: () => null,

    addFile: async (parent, name) => added((await addFile(api, channelId, parent, name)).id),
    addFolder: async (parent, name) => added((await addFolder(api, channelId, parent, name)).id),
    async rename({ id, name: old }, name) {
      await renameFile(api, id, name);
      return { undo: () => renameFile(api, id, old), redo: () => renameFile(api, id, name) };
    },
    async move({ id, parentId: old }, parent) {
      await moveFile(api, id, parent);
      return { undo: () => moveFile(api, id, old), redo: () => moveFile(api, id, parent) };
    },
    copy: async (file, parent) => added(await copyEntry(api, channelId, file, parent, async (ids) => {
      const unsaved = ids.filter((id) => edited.has(id));
      await Promise.all(unsaved.map(save));
      if (unsaved.some((id) => dirty[id])) throw new Error("Its newest text couldn't be saved, so it wasn't copied.");
    })),
    async remove({ id }) {
      await removeFiles(api, [id]);
      return { undo: () => restoreFiles(api, [id]), redo: () => removeFiles(api, [id]) };
    },
    setLanguage: (file, language) => setLanguage(api, file.id, language),

    hasContent: (file) => !!file.hash,
    blob: (file, mime) => contentBlob(file.hash!, mime),
    async openText(file, cancelled, fetching) {
      followed = file.id;
      const hash = refHash(file.hash);
      if (hash && !(await hasContent(hash))) {
        fetching();
        const arrived = await whenKept(ctx.workspace.id, file.hash!);
        if (cancelled()) return "cancelled";
        if (!arrived) return "unavailable";
      }
      if (file.size > textLimit) return "unsupported";
      let seed = "";
      if (file.hash) {
        const blob = await contentBlob(file.hash, "text/plain");
        if (blob.size > textLimit || !(await isTextBlob(blob))) return "unsupported";
        seed = await blob.text();
      }
      const known = texts.get(file.id);
      if (known) {
        await known.refresh();
        return cancelled() ? "cancelled" : { text: known, readOnly: null };
      }
      const live = openLiveText({
        list: async () => (await api.call<{ rows: { id: number; data: string }[] }>("list-updates", { file_id: file.id })).rows,
        add: async (data, replaces) => (await api.call<{ id: number }>("add-update", { file_id: file.id, data, ...(replaces.length ? { replaces: JSON.stringify(replaces) } : {}) })).id,
        seed: async () => seed,
        subscribe: (refresh) => api.onEvent((event) => event.table === "code_updates" && followed === file.id && refresh()),
        onError,
      });
      await live.ready;
      if (cancelled()) {
        await live.close();
        return "cancelled";
      }
      const close = () => {
        // At once, so that opening the file meanwhile makes a text of its own.
        texts.delete(file.id);
        return live.close();
      };
      const text = { ...live, close };
      texts.set(file.id, text);
      return { text, readOnly: null };
    },
    edited(file, text) {
      clearTimeout(edited.get(file.id)?.timer);
      setDirty(file.id, true);
      edited.set(file.id, { name: file.name, text, timer: setTimeout(() => void save(file.id), saveDelay) });
    },
    dirty: (id) => !!dirty[id],
    save,

    prepareFix: (fixes) => prepareFix(api, ctx.workspace.id, fixes),
    exchangeText: (file, from, to) => exchangeText(api, ctx.workspace.id, file, from, to),
  };
}
