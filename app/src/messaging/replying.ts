import { createSignal } from "solid-js";
import type { QuoteKind } from "./quotes";

// Asks a message box (by its place, MessageComposer's `place`) to put a quote of a message at its caret.
export interface QuoteRequest {
  place: string;
  kind: QuoteKind;
  url: string;
  // Shown in the box's chip: "Replying to Ana: the start of it".
  text: string;
}

const [quoteRequest, setQuoteRequest] = createSignal<QuoteRequest | null>(null);
export { quoteRequest };

export function replyTo(place: string, to: { url: string; author: string; excerpt: string }): void {
  setQuoteRequest({ place, kind: "Reply", url: to.url, text: `Replying to ${to.author}: ${to.excerpt}` });
}
