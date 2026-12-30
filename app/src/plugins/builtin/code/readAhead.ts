// Makes the model read the ticked docs before a suggestion needs them, and keeps it loaded with them while someone works in
// the code view: reading takes seconds, and a model holds only what it read since it was loaded.
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import type { ReadAhead, ReadAheadOptions } from "../../../core/ai";
import type { LlmReply } from "../../../core/llm";
import type { DocsKey } from "./ai";

// Ticks made one after another are read once.
const settleMs = 1000;
// A ticked page that changes is likely being written, so it is read once it rested this long. A suggestion in between makes
// the model read it as it is then.
const writtenMs = 30_000;
// Someone who pressed a key or clicked in the view within this time is at work there: what changes is read soon, else
// with their next key or click.
const atWorkMs = 60_000;
// Without a key or click for this long the model isn't kept loaded. A server that isn't kept so is taken to hold the docs
// this long after an answer.
const awayMs = 10 * 60_000;
// The model is asked again after this share of the time it stays loaded unused.
const keepShare = 0.8;
// Reading that takes longer is shown.
const shownMs = 400;
// A source that couldn't be reached may still be starting. The wait doubles each time.
const retryMs = 15_000;

// `docs`: tells when there is something new to read; null while nothing is sent along. `read` makes the model read it.
export function createReadAhead(docs: Accessor<DocsKey | null>, read: (options: ReadAheadOptions & { signal: AbortSignal }) => Promise<ReadAhead | null>) {
  const [state, setState] = createSignal<"reading" | "ready" | null>(null);
  let workedAt = -Infinity;
  // Something is to be read once someone is at work again, and not before `retryAt`.
  let missed = false;
  let retryAt = 0;
  let nextRetryMs = retryMs;
  let keptMs: ReadAhead["keptMs"] = null;
  let running: AbortController | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;
  let keeping: ReturnType<typeof setTimeout> | undefined;
  let showing: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    for (const timer of [settling, keeping, showing]) clearTimeout(timer);
    settling = undefined;
    running?.abort();
    running = undefined;
  };
  // The model has just read the docs for `reply`, so it holds them. Not every server says so.
  const holds = ({ heldTokens }: LlmReply) => {
    setState(heldTokens === undefined ? null : "ready");
    clearTimeout(keeping);
    keeping = setTimeout(keep, keptMs === null ? awayMs : keptMs * keepShare);
  };

  async function ask(ifLoaded: boolean) {
    stop();
    missed = false;
    const { signal } = (running = new AbortController());
    const onStart = () => {
      if (!ifLoaded && !signal.aborted) showing = setTimeout(() => setState("reading"), shownMs);
    };
    const done = await read({ ifLoaded, signal, onStart }).catch(() => "failed" as const);
    if (signal.aborted) return;
    clearTimeout(showing);
    running = undefined;
    if (done === "failed") {
      missed = true;
      retryAt = Date.now() + nextRetryMs;
      nextRetryMs *= 2;
    } else {
      nextRetryMs = retryMs;
      if (done) {
        keptMs = done.keptMs;
        return holds(done.reply);
      }
    }
    setState(null);
  }

  // Doesn't load the model again when something else took its memory: the next suggestion does.
  function keep() {
    if (keptMs !== null && Date.now() - workedAt < awayMs) void ask(true);
    else setState(null);
  }

  createEffect(on(docs, (now, before) => {
    stop();
    setState(null);
    keptMs = null;
    retryAt = 0;
    nextRetryMs = retryMs;
    missed = !!now && Date.now() - workedAt >= atWorkMs;
    if (now && !missed) settling = setTimeout(() => void ask(false), now.picked === before?.picked ? writtenMs : settleMs);
  }));
  onCleanup(stop);

  return {
    state,
    // A key or click in the view.
    note() {
      const now = Date.now();
      // The model may have been unloaded meanwhile. Where it isn't kept loaded, the next suggestion loads it.
      if (keptMs !== null && now - workedAt >= awayMs) missed = true;
      workedAt = now;
      if (missed && now >= retryAt) void ask(false);
    },
    // A suggestion with docs was answered. While something is still to be read, it says nothing about that.
    answered(reply: LlmReply) {
      if (docs() && !missed && !settling && !running) holds(reply);
    },
  };
}
