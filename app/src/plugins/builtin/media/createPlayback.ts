// Plays a timeline's mix: the transport's state, the meters, looping the selected range, and hearing edits while playing.
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js";
import { Player, mixTail, type Mix } from "./audioEngine";
import type { TimelineView } from "./createTimeline";

export function createPlayback(options: { timeline: TimelineView; mix(): Mix; loading(): boolean; onNotice(text: string): void }) {
  const { timeline, mix } = options;
  const { cursor, setCursor, range, loop, end, onError } = timeline;
  const player = new Player();
  const [playing, setPlaying] = createSignal(false);
  const [levels, setLevels] = createSignal<Record<number, number>>({});
  const [level, setLevel] = createSignal(0);
  const [clipped, setClipped] = createSignal(false);
  let frame = 0;
  let restart = 0;
  let follow = true;
  const loopRange = () => (loop() ? range() : null);
  const lastSound = () => Math.max(end(), 0.1);

  async function play(from = untrack(cursor)) {
    if (options.loading()) options.onNotice("Some sounds are still loading and will be silent.");
    const looped = untrack(loopRange);
    const to = looped?.to ?? lastSound();
    const start = looped?.from ?? 0;
    if (looped && (from < start || from >= to)) from = start;
    await player.play(mix(), from, Math.max(from + 0.001, to), !!looped, start);
    setPlaying(true);
    follow = true;
    cancelAnimationFrame(frame);
    const tick = () => {
      const t = player.position();
      const peak = player.level();
      setLevel(peak);
      setLevels(Object.fromEntries(timeline.tracks().map((track) => [track.id, player.level(track.id)])));
      if (peak >= 1) setClipped(true);
      if (!looped && t >= lastSound() + mixTail(mix()) + 0.2) { stop(); setCursor(0); return; }
      setCursor(t);
      if (follow) timeline.reveal(t);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  function stop(reset = false) {
    clearTimeout(restart);
    cancelAnimationFrame(frame);
    const at = reset ? loopRange()?.from ?? 0 : player.position();
    player.stop(at);
    setCursor(at);
    setPlaying(false);
    setLevels({});
    setLevel(0);
  }
  const start = (from?: number) => void play(from).catch(onError);

  // Changes made while playing are heard right away.
  createEffect(on(mix, () => {
    if (!untrack(playing)) return;
    clearTimeout(restart);
    restart = window.setTimeout(() => start(player.position()), 120);
  }, { defer: true }));
  createEffect(on(loopRange, () => { if (untrack(playing)) start(); }, { defer: true }));
  onCleanup(() => { stop(); player.close(); });

  return {
    playing, level, clipped, clearClipped: () => setClipped(false), stop,
    levelOf: (trackId: number) => levels()[trackId] ?? 0,
    toggle: () => (playing() ? stop() : start()),
    // Moves the sound to where the cursor was put.
    seek: (time: number) => (playing() ? start(time) : player.stop(time)),
    // Scrolling by hand stops the view from following the cursor until the next play.
    stopFollowing: () => { follow = false; },
  };
}

export type Playback = ReturnType<typeof createPlayback>;
