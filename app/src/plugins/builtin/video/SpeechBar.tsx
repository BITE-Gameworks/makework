// Subtitles written from what is said in the timeline, by the speech model on this device.
import { Show, createResource, createSignal, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelAi } from "../../types";

export function SpeechBar(props: {
  speech: NonNullable<ChannelAi["speech"]>; busy: boolean; ranged: boolean;
  onWrite(language: string | undefined): void; onClose(): void; onError(e: unknown): void;
}) {
  const [language, setLanguage] = createSignal("");
  const [download, setDownload] = createSignal<{ share: number; stop: AbortController } | null>(null);
  const [plan] = createResource(() => props.speech.plan());
  onCleanup(() => download()?.stop.abort());
  const names = new Intl.DisplayNames(undefined, { type: "language" });
  const nameOf = (code: string) => { try { return names.of(code) ?? code; } catch { return code; } };
  const languages = [
    { value: "", label: "Language: heard from the speech" },
    ...props.speech.languages.map((code) => ({ value: code, label: nameOf(code) })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const fetchModel = async () => {
    const stop = new AbortController();
    setDownload({ share: 0, stop });
    try {
      await props.speech.download((share) => setDownload({ share, stop }), stop.signal);
    } catch (e) {
      if (!stop.signal.aborted) props.onError(e);
    } finally {
      setDownload(null);
    }
  };
  return (
    <div class="video-captions video-speech">
      <Show when={props.speech.downloaded()} fallback={
        <Show when={download()} fallback={<>
          <span class="media-hint">Writes subtitles from what is said, on this device. It needs a speech model.</span>
          <button class="mw-button primary mw-box" disabled={!plan()} onClick={() => void fetchModel()}><Icon name="download" size={14} />Download it{plan() ? ` (${Math.round(plan()!.size / 1e6)} MB)` : ""}</button>
        </>}>{(d) => <>
          <ProgressBar value={d().share} label="Downloading the speech model" />
          <button class="mw-button mw-box" onClick={() => d().stop.abort()}>Stop</button>
        </>}</Show>
      }>
        <Select label="Language" value={language()} options={languages} onChange={setLanguage} />
        <button class="mw-button primary mw-box" disabled={props.busy} onClick={() => props.onWrite(language() || undefined)}>
          {props.ranged ? "Write subtitles for the selected time" : "Write subtitles"}</button>
      </Show>
      <button class="mw-button mw-box" onClick={() => props.onClose()}>Close</button>
    </div>
  );
}
