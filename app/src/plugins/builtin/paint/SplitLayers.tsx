// Takes a drawn character apart into layers with an AI Node that has See-through (docs/ai.md, Layers).
import { Show, createResource, createSignal } from "solid-js";
import type { ImageProgress } from "../../../core/imageGen";
import { Icon } from "../../../theme/icons";
import type { ChannelContext } from "../../types";
import { Section } from "../design/fields";
import { shareBusy, type GenerationHooks } from "./GeneratePanel";
import { sharedStep } from "./generate";
import type { PaintDoc } from "./raster";
import { layerCanvases, splitCredits } from "./layerSplit";

export function SplitLayersSection(props: { ctx: ChannelContext; doc: PaintDoc; generation: GenerationHooks; canEdit: boolean; fail(e: unknown): void }) {
  const ai = () => (props.ctx.ai?.on("image") && props.ctx.ai.layers ? props.ctx.ai : null);
  const [models] = createResource(ai, (from) => from.imageModels().catch(() => []));
  const offered = () => !!ai() && !!models()?.some((m) => m.kind === "layers");
  const [working, setWorking] = createSignal<AbortController | null>(null);
  const [progress, setProgress] = createSignal<ImageProgress | null>(null);
  shareBusy(props.ctx, () => (working() ? props.doc.file.id : null), () => sharedStep(progress()));
  const split = async () => {
    const current = working();
    if (current) return current.abort();
    const stop = new AbortController();
    setWorking(stop);
    try {
      const { w, h } = props.doc;
      const made = await ai()!.layers!({ image: props.generation.picture().toDataURL("image/png") }, stop.signal, setProgress);
      const layers = await layerCanvases(made, w, h);
      if (!stop.signal.aborted) await props.generation.placeGroup("Split into layers", layers, [...props.generation.credits("picture"), ...splitCredits]);
    } catch (e) {
      if (!stop.signal.aborted) props.fail(e);
    } finally {
      setWorking(null);
      setProgress(null);
    }
  };
  const share = () => progress()?.share;
  return (
    <Show when={offered()}>
      <Section title="Split into layers">
        <div class="paint-generate">
          <p class="design-hint">Takes a drawn character apart (hair, face, eyes, clothes) and paints what each part hid. Takes a few minutes.</p>
          <button class="mw-button mw-box paint-generate-run" disabled={!props.canEdit} onClick={() => void split()}
            title={working() ? "Stop" : "Puts the parts in a new group of layers on top"}>
            <Show when={working()} fallback={<Icon name="paint-layers" size={15} />}><span class="mw-spinner" /></Show>
            {working() ? `Stop${share() ? ` (${Math.round(share()! * 100)}%)` : ""}` : "Split into layers"}
          </button>
        </div>
      </Section>
    </Show>
  );
}
