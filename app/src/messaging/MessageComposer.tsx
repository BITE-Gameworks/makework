// The message box under chats and private conversations: rich text, emoji, files (picked, pasted or dropped on the
// view through `ref`), each copied in with progress and a cancel button before the message is sent.
import Notice from "../ui/Notice";
import { showToast } from "../core/notices";
import { For, Show, createEffect, createSignal, on, onCleanup, type JSX } from "solid-js";
import { userMessage } from "../api/client";
import { uploadAndPost, type Upload } from "../core/files";
import { formatBytes } from "../core/time";
import { cancelUpload, uploadsIn } from "../core/uploads";
import RichEditor, { type EditorApi } from "../editor/RichEditor";
import { namedEmoji } from "../markdown/emoji";
import { playSound } from "../theme/sounds";
import { Icon } from "../theme/icons";
import Popover from "../ui/Popover";
import { EmojiGrid } from "../ui/Reactions";
import PictureSearch from "../ui/PictureSearch";
import { fetchPicture, findPictures, pictureSearchOn, suggestGifTerms, type FoundPicture } from "../core/pictureSearch";
import { ProgressBar } from "../ui/UploadList";
import { clearDraft, draftOf, setDraft } from "./drafts";
import { requestEdit } from "./editing";
import { ScheduleButton, ScheduledList } from "./Scheduling";
import { quoteRequest } from "./replying";

export interface ComposerApi {
  addFiles(files: File[]): void;
}

function FilePreview(props: { file: File }) {
  const [broken, setBroken] = createSignal(false);
  if (!props.file.type.startsWith("image/")) return <Icon name="file" />;
  const url = URL.createObjectURL(props.file);
  onCleanup(() => URL.revokeObjectURL(url));
  return <Show when={!broken()} fallback={<Icon name="image" />}><img class="chat-upload-preview" src={url} alt="" onError={() => setBroken(true)} /></Show>;
}

export default function MessageComposer(props: {
  // Where uploads are listed and the draft is kept, "<server>:<channel>:<thread>" or "dm:<peer>".
  place: string;
  // For mentions in the editor; "" outside servers.
  workspaceId: string;
  placeholder: string;
  send: (markdown: string, uploads: Upload[]) => Promise<void>;
  ref?: (api: ComposerApi) => void;
  onInput?: (markdown: string) => void;
  // Your last message here that can be edited; Up in the empty box edits it.
  lastOwn?: () => string | number | undefined;
  // Called after a send (also a failed one), e.g. to stop "is typing".
  onSent?: () => void;
  // Extra buttons before the emoji button, something above the editor (a poll form) and below it (typing line).
  actions?: JSX.Element;
  above?: JSX.Element;
  below?: JSX.Element;
  // Why sending isn't possible right now, shown instead of the editor.
  unavailable?: string | null;
  // Text only: no attach button, pasted files are ignored.
  noFiles?: boolean;
  // Sending later: puts the text in the place's scheduled messages (messaging/scheduled.ts), with where it goes from.
  schedule?: { send: (markdown: string, at: number) => Promise<void>; note: string };
}) {
  const [files, setFiles] = createSignal<File[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [emojiOpen, setEmojiOpen] = createSignal(false);
  const [gifOpen, setGifOpen] = createSignal(false);
  let editor!: EditorApi;
  let picker!: HTMLInputElement;
  createEffect(on(quoteRequest, (request) => {
    if (request?.place === props.place) editor.insertEmbed(request.url, request.kind, request.text);
  }, { defer: true }));
  props.ref?.({ addFiles: (added) => !props.noFiles && setFiles([...files(), ...added]) });

  const send = async (markdown: string) => {
    if (busy() || (!markdown.trim() && files().length === 0)) return;
    setBusy(true);
    // What goes now; the box stays editable while files copy in, and anything typed or added meanwhile stays for the
    // next message.
    const sending = files();
    try {
      // A file cancelled while it is copied in is left out; the rest of the message still goes.
      const copied = await Promise.all(sending.map((f) => uploadAndPost(props.place, f, async (upload) => upload)));
      const uploads = copied.filter((u): u is Upload => u !== null);
      if (markdown.trim() || uploads.length) await props.send(markdown, uploads);
      props.onSent?.();
      // What was typed after sending stays (the text that went is taken out); a box changed elsewhere is left as it is.
      const now = editor.markdown();
      if (now === markdown) {
        editor.clear();
        clearDraft(props.place);
      } else if (now.startsWith(markdown)) editor.setMarkdown(now.slice(markdown.length).replace(/^\s+/, ""));
      setFiles(files().filter((f) => !sending.includes(f)));
      setError("");
    } catch (e) {
      setError(userMessage(e));
      playSound("error");
    } finally {
      setBusy(false);
      editor.focus();
    }
  };

  // Scheduled messages are text only: files are copied from this device when sent, which may be off by then.
  const sendLater = async (at: number) => {
    const markdown = editor.markdown();
    if (!markdown.trim()) {
      showToast("Write the message first.");
      return false;
    }
    if (files().length) {
      showToast("Scheduled messages can't carry files. Remove them, or send it now.");
      return false;
    }
    try {
      await props.schedule!.send(markdown, at);
      editor.clear();
      clearDraft(props.place);
      setError("");
      return true;
    } catch (e) {
      setError(userMessage(e));
      playSound("error");
      return false;
    }
  };

  // A GIF goes at once, with whatever was typed.
  const sendGif = async (picture: FoundPicture) => {
    setGifOpen(false);
    try {
      setFiles([...files(), await fetchPicture("gifs", picture)]);
      await send(editor.markdown());
    } catch (e) {
      setError(userMessage(e));
      playSound("error");
    }
  };

  const actions = (
    <>
      <Show when={!props.noFiles}>
        <button type="button" class="icon-button" title="Attach files" aria-label="Attach files" onClick={() => picker.click()}>
          <Icon name="attach" />
        </button>
      </Show>
      {props.actions}
      <Show when={!props.noFiles && pictureSearchOn("gifs")}>
        <div class="mw-popover-anchor">
          <button type="button" class="icon-button" classList={{ on: gifOpen() }} title="GIF" aria-label="GIF" aria-expanded={gifOpen()}
            onMouseDown={(e) => e.preventDefault()} onClick={() => setGifOpen(!gifOpen())}>
            <Icon name="gif" />
          </button>
          <Popover open={gifOpen()} onClose={() => setGifOpen(false)} label="GIF" align="end">
            <div class="mw-gif-picker">
              <PictureSearch placeholder="Search KLIPY" browse focus disabled={busy()} search={(q, page) => findPictures("gifs", q, page)}
                suggest={(q) => suggestGifTerms(q, "related")} context={editor.markdown()}
                onPick={(p) => void sendGif(p)} fail={(e) => setError(userMessage(e))} />
            </div>
          </Popover>
        </div>
      </Show>
      <div class="mw-popover-anchor">
        <button type="button" class="icon-button" title="Emoji" aria-label="Emoji" aria-expanded={emojiOpen()}
          onMouseDown={(e) => e.preventDefault()} onClick={() => setEmojiOpen(!emojiOpen())}>
          <Icon name="emoji" />
        </button>
        <Popover open={emojiOpen()} onClose={() => setEmojiOpen(false)} label="Emoji" align="end">
          <EmojiGrid workspaceId={props.workspaceId} onPick={(code) => {
            setEmojiOpen(false);
            editor.insertText(namedEmoji[code] ?? `:${code}:`);
          }} />
        </Popover>
      </div>
      <Show when={props.schedule}>{(schedule) => (
        <ScheduleButton disabled={busy()} note={schedule().note} onPick={sendLater} />
      )}</Show>
      <button type="button" class="icon-button accent mw-send" title="Send (Enter)" aria-label="Send" disabled={busy()}
        onClick={() => void send(editor.markdown())}>
        <Icon name="send" />
      </button>
    </>
  );

  return (
    <div class="chat-composer">
      <Show when={props.schedule}>
        <ScheduledList place={props.place} onEdit={(text) => {
          editor.setMarkdown(text);
          setDraft(props.place, text);
          editor.focus();
        }} />
      </Show>
      {props.above}
      <Show when={files().length > 0}>
        <div class="chat-uploads">
          <For each={files()}>
            {(file) => {
              // While sending: its copy in progress, and the X cancels it.
              const running = () => uploadsIn(props.place).find((u) => u.file === file);
              return (
                <span class="chat-upload mw-box mw-fade-in">
                  <FilePreview file={file} />
                  {file.name} <span class="muted">{running() ? `${Math.floor(running()!.progress * 100)}%` : formatBytes(file.size)}</span>
                  <button class="icon-button" aria-label={running() ? `Cancel uploading ${file.name}` : `Remove ${file.name}`}
                    title={running() ? "Cancel upload" : undefined}
                    onClick={() => {
                      const upload = running();
                      if (upload) cancelUpload(upload.id);
                      setFiles(files().filter((f) => f !== file));
                    }}>
                    <Icon name="close" />
                  </button>
                  <Show when={running()}>{(u) => <ProgressBar value={u().progress} label={`Uploading ${file.name}`} />}</Show>
                </span>
              );
            }}
          </For>
        </div>
      </Show>
      <input ref={picker} type="file" multiple hidden
        onChange={(e) => {
          setFiles([...files(), ...Array.from(e.currentTarget.files ?? [])]);
          e.currentTarget.value = "";
        }} />
      <Show when={!props.unavailable} fallback={<p class="warning chat-composer-error">{props.unavailable}</p>}>
        <RichEditor workspaceId={props.workspaceId} value={draftOf(props.place)} placeholder={props.placeholder}
          class="chat-editor" minRows={1} ref={(api) => (editor = api)} actions={actions}
          onSubmit={(md) => void send(md)} onKeyDown={(e) => {
            if (e.key !== "ArrowUp" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || editor.markdown().trim() || files().length) return;
            const id = props.lastOwn?.();
            if (id === undefined) return;
            e.preventDefault();
            requestEdit(props.place, id);
          }}
          onInput={(md) => {
            setError("");
            setDraft(props.place, md);
            props.onInput?.(md);
          }}
          onPasteFiles={(pasted) => !props.noFiles && setFiles([...files(), ...pasted])} />
      </Show>
      {props.below}
      <Notice message={error()} onDismiss={() => setError("")} />
    </div>
  );
}
