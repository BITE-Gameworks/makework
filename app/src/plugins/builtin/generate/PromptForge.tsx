// The Prompt Forge (docs/ai.md): director's notes for a video model, written or reviewed by a language model that can
// look at the pictures the video uses, with an outline and checks that need no AI.
import { For, Show, createSignal } from "solid-js";
import { addShot, forgeMessages, promptOutline, promptProblems, writtenPrompt, writtenSchema, type VideoPlan, type Written } from "../../../core/videoPrompts";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import type { ChannelContext } from "../../types";
import { WriterSelect, writerModel } from "./PromptTools";

// Long enough for the longest prompt, with room for models that think even when asked not to.
const writingTokens = 6000;

export default function PromptForge(props: {
  ctx: ChannelContext; plan: VideoPlan; prompt: string; use(prompt: string): void;
  // The prompt of the video carried on.
  before?: string;
  // The pictures the video uses, made only when asked for.
  pictures(): { url: string; label: string }[];
  fail(e: unknown): void;
}) {
  const [wish, setWish] = createSignal("");
  const [busy, setBusy] = createSignal<"write" | "review" | null>(null);
  const [notes, setNotes] = createSignal<string[]>([]);
  // The prompt before the last change, to go back to.
  const [earlier, setEarlier] = createSignal<string | null>(null);
  const canWrite = () => !!props.ctx.ai?.on("text");
  const change = (prompt: string) => {
    setEarlier(props.prompt.trim() ? props.prompt : null);
    props.use(prompt);
  };
  const work = async (kind: "write" | "review") => {
    setBusy(kind);
    setNotes([]);
    try {
      const ai = props.ctx.ai!;
      const target = { role: "fast" as const, model: writerModel() };
      const pictures = props.pictures();
      const sees = pictures.length ? await ai.seesPictures?.(target).catch(() => false) : false;
      const review = kind === "review";
      const written = await ai.json<Written>(target, forgeMessages({
        plan: props.plan, wish: wish().trim(), before: props.before, current: review ? props.prompt.trim() : undefined, pictures: sees ? pictures : [],
      }), writtenSchema(props.plan.mode, review), { temperature: 0.7, maxTokens: writingTokens, think: false });
      if (!written.shots?.some((s) => s.text.trim())) throw new Error("The language model wrote no shots. Try again, or pick another model.");
      change(writtenPrompt(written, props.plan));
      setNotes([
        ...(written.notes ?? []).map((n) => n.trim()).filter(Boolean),
        ...(pictures.length && !sees ? ["This language model can't look at pictures: say in your own words what they show."] : []),
      ]);
    } catch (e) {
      props.fail(e);
    } finally {
      setBusy(null);
    }
  };
  const problems = () => promptProblems(props.prompt, props.plan);
  return (
    <div class="paint-prompt-writer mw-box mw-fade-in">
      <Show when={canWrite()}>
        <textarea class="mw-input mw-box" rows={2} aria-label="What you want, for the prompt writer"
          placeholder={props.plan.mode === "continue" ? "What happens next, in your own words" : "What happens in the video, in your own words"} value={wish()}
          ref={(el) => autoGrow(el, wish)} onInput={(e) => setWish(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || busy() || !wish().trim()) return;
            e.preventDefault();
            void work("write");
          }} />
        <WriterSelect ctx={props.ctx} />
      </Show>
      <div class="paint-prompt-buttons">
        <Show when={canWrite()}>
          <button class="mw-button mw-box" disabled={!!busy() || !wish().trim()} title="Writes a new prompt from your words" onClick={() => void work("write")}>
            <Show when={busy() === "write"} fallback={<Icon name="ai-generate" size={14} />}><span class="mw-spinner" /></Show> Write
          </button>
          <button class="mw-button mw-box" disabled={!!busy() || !props.prompt.trim()} title="Says what the prompt lacks and improves it, with any change asked for above" onClick={() => void work("review")}>
            <Show when={busy() === "review"} fallback={<Icon name="check" size={14} />}><span class="mw-spinner" /></Show> Review
          </button>
        </Show>
        <button class="mw-button mw-box" title="The parts the model wants, around what is written, to fill in yourself" disabled={promptOutline(props.plan, props.prompt) === props.prompt.trim()}
          onClick={() => change(promptOutline(props.plan, props.prompt))}><Icon name="notes" size={14} /> Outline</button>
        <button class="mw-button mw-box" title="Another shot after the last one" onClick={() => change(addShot(props.prompt, props.plan))}><Icon name="add" size={14} /> Shot</button>
        <Show when={earlier() !== null}>
          <button class="mw-button mw-box" title="Back to the prompt before the last change" onClick={() => {
            props.use(earlier()!);
            setEarlier(null);
            setNotes([]);
          }}><Icon name="undo" size={14} /> Undo</button>
        </Show>
      </div>
      <Show when={notes().length || problems().length}>
        <ul class="paint-forge-notes">
          <For each={notes()}>{(note) => <li>{note}</li>}</For>
          <For each={problems()}>{(problem) => <li class="warning">{problem}</li>}</For>
        </ul>
      </Show>
    </div>
  );
}
