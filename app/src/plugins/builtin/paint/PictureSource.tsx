// Where a model's picture comes from: the picture as it shows, the layer in use, or a file.
import { readPicture } from "../canvas/loadImage";
import { FileButton } from "../generate/FileButton";
import type { GenerationHooks } from "./GeneratePanel";

export type SourceKind = "picture" | "layer" | "file";

export function sourceLayer(generation: GenerationHooks) {
  const layer = generation.layer();
  if (!layer) throw new Error("Pick a painted, unlocked layer first.");
  return layer;
}

// `value`: the one in use, for a choice that stays; without it each button only picks.
export function SourceButtons(props: { value?: SourceKind; onPick(kind: "picture" | "layer"): void; onFile(pixels: HTMLCanvasElement, name: string): void; fail(e: unknown): void }) {
  const on = (kind: SourceKind) => (props.value ? props.value === kind : undefined);
  return <>
    <button class="mw-button mw-box" classList={{ on: on("picture") }} aria-pressed={on("picture")} title="The picture as it shows, all visible layers" onClick={() => props.onPick("picture")}>Picture</button>
    <button class="mw-button mw-box" classList={{ on: on("layer") }} aria-pressed={on("layer")} title="Only the layer in use" onClick={() => props.onPick("layer")}>Layer</button>
    <FileButton accept="image/*" label="Pick a picture file" on={on("file")}
      onFile={(file) => void readPicture(file).then((pixels) => props.onFile(pixels, file.name)).catch(props.fail)} />
  </>;
}
