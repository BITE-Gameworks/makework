// Replies and forwards are embedded links in a message's markdown, anywhere in its text: `![Reply](link)` or
// `![Forwarded](link)`. Each is drawn where it stands from the message as it is now, so it follows edits, and apps
// without this show the links as link chips.
export type QuoteKind = "Reply" | "Forwarded";

// Private messages are quoted within their conversation by `makework://dm/message/<id>`.
export const privateQuotePrefix = "makework://dm/message/";

const quote = /!\[(?:Reply|Forwarded)\]\(\S+?\)[ \t]*\n?/g;

export const isQuoteLabel = (label: string): label is QuoteKind => label === "Reply" || label === "Forwarded";

export const quoteMarkdown = (kind: QuoteKind, url: string) => `![${kind}](${url})`;

// A message's own words, without the quotes in it: what previews, notifications and a quote of it show.
export const withoutQuotes = (markdown: string) => markdown.replace(quote, "").trim();
