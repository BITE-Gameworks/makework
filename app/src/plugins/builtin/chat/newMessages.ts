// Where a chat's new messages start: after what was read here before the member last looked at it. Messages that come
// in while they look are read at once, and the divider stays until they look again.
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { noteAllRead, noteRead, readPlace } from "../../../core/readPlaces";
import type { ChatMessage } from "./data";

type Read = Pick<ChatMessage, "id" | "authorId" | "createdAt">;

// The first message of someone else after `place`, of those that were there at `until`.
export function firstNew(messages: readonly Read[], place: number | undefined, until: number, me: number | null): number | undefined {
  if (place === undefined) return undefined;
  const from = messages.findIndex((m) => m.id > place && m.authorId !== me && Date.parse(m.createdAt) <= until);
  return from < 0 ? undefined : messages[from].id;
}

export function createNewMessages(workspaceId: string, channelId: number, state: { value: ChatMessage[]; loaded: boolean }, active: Accessor<boolean>, me: Accessor<number | null>): Accessor<number | undefined> {
  const [focused, setFocused] = createSignal(document.hasFocus());
  const update = () => setFocused(document.hasFocus());
  for (const event of ["focus", "blur"]) window.addEventListener(event, update);
  onCleanup(() => {
    for (const event of ["focus", "blur"]) window.removeEventListener(event, update);
  });
  const looking = createMemo(() => active() && focused());

  const [look, setLook] = createSignal<{ place: number | undefined; until: number }>({ place: readPlace(workspaceId, channelId), until: Date.now() });
  const start = createMemo<number | undefined>((found) => {
    const { place, until } = look();
    // Kept once found, while its message is there.
    if (found !== undefined && place !== undefined && found > place && state.value.some((m) => m.id === found)) return found;
    return firstNew(state.value, place, until, me());
  });

  let left = false;
  createEffect(on([looking, active], ([now, shown]) => {
    if (!shown) left = true;
    if (!now) return;
    const place = readPlace(workspaceId, channelId);
    // Back in the window without anything new: the divider they may still be reading from stays.
    if (left || firstNew(untrack(() => state.value), place, Date.now(), untrack(me)) !== undefined) setLook({ place, until: Date.now() });
    left = false;
  }, { defer: true }));

  createEffect(() => {
    if (!looking() || !state.loaded) return;
    const last = state.value.at(-1);
    if (last) noteRead(workspaceId, channelId, last.id);
    noteAllRead(workspaceId, channelId);
  });

  return start;
}
