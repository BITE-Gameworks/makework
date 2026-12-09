import { Show, createSignal } from "solid-js";
import { formatBytes } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import type { ChannelFiles, StoredFile } from "../../types";
import { isImage, type FileRef } from "./model";

// Files dragged in from outside the app (another program, the desktop), not items dragged within it.
export const hasOutsideFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

// Stores a dropped or picked file in the channel's content and hands it on as a value.
export const uploadFile = (files: ChannelFiles, file: File, onFile: (stored: StoredFile) => void | Promise<unknown>) =>
  files.upload(file, async (stored) => { await onFile(stored); });

// The image itself, or the stored preview while the content isn't on this device.
export function FileImage(props: { file: FileRef; files?: ChannelFiles; class?: string }) {
  const src = () => props.files?.src(props.file.url) ?? props.file.thumb ?? null;
  return (
    <Show when={src()} fallback={<span class={`objects-file-missing ${props.class ?? ""}`}><Icon name="image" size={20} /></span>}>
      {(url) => <img class={props.class} src={url()} alt={props.file.name} draggable={false} />}
    </Show>
  );
}

// A file field: the image or the file's name, a way to pick or drop another, and to take it off.
export default function FileValue(props: {
  file: FileRef | null;
  files?: ChannelFiles;
  label: string;
  disabled: boolean;
  compact?: boolean;
  onFile: (file: FileRef | null) => void | Promise<unknown>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [over, setOver] = createSignal(false);
  const [failed, setFailed] = createSignal("");
  let picker!: HTMLInputElement;
  const editable = () => !props.disabled && !!props.files;
  const take = async (file: File | undefined) => {
    if (!file || !props.files) return;
    setBusy(true);
    setFailed("");
    try {
      await uploadFile(props.files, file, props.onFile);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const open = (file: FileRef) => props.files?.open(file);
  return (
    <div class="objects-file" classList={{ compact: props.compact, over: over() }}
      onDragOver={(e) => {
        if (!editable() || !hasOutsideFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!editable() || !hasOutsideFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        void take(e.dataTransfer?.files[0]);
      }}>
      <Show when={props.file} fallback={
        <Show when={!props.compact || !editable()}><span class="objects-file-none">{busy() ? "Uploading..." : "No file"}</span></Show>
      }>
        {(file) => (
          <Show when={isImage(file()) && !props.compact} fallback={
            <button type="button" class="objects-file-name" title={`Open ${file().name}`} onClick={() => open(file())}>
              <Icon name={isImage(file()) ? "image" : "file"} size={14} />
              <span>{file().name}</span>
              <Show when={!props.compact}><span class="muted">{formatBytes(file().size)}</span></Show>
            </button>
          }>
            <button type="button" class="objects-file-image" title={`Open ${file().name}`} onClick={() => open(file())}>
              <FileImage file={file()} files={props.files} />
            </button>
          </Show>
        )}
      </Show>
      <Show when={editable()}>
        <div class="objects-file-actions">
          <button type="button" class="icon-button" title={props.file ? "Replace the file" : "Choose a file"} aria-label={`Choose ${props.label}`}
            disabled={busy()} onClick={() => picker.click()}>
            <Icon name="upload" size={14} />
          </button>
          <Show when={props.file && !props.compact}>
            <button type="button" class="icon-button" title="Remove the file" aria-label={`Remove ${props.label}`} disabled={busy()}
              onClick={() => void props.onFile(null)}>
              <Icon name="close" size={14} />
            </button>
          </Show>
        </div>
        <input ref={picker} type="file" hidden onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          void take(file);
        }} />
      </Show>
      <Show when={failed()}><span class="warning">{failed()}</span></Show>
    </div>
  );
}
