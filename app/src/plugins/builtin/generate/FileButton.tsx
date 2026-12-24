// Picks a file for a model to work from.
export function FileButton(props: { accept: string; label: string; text?: string; on?: boolean; onFile(file: File): void }) {
  let picker!: HTMLInputElement;
  return <>
    <button class="mw-button mw-box" classList={{ on: props.on }} aria-pressed={props.on} title={props.label} onClick={() => picker.click()}>{props.text ?? "File"}</button>
    <input ref={picker} type="file" hidden accept={props.accept} onChange={(e) => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = "";
      if (file) props.onFile(file);
    }} />
  </>;
}
