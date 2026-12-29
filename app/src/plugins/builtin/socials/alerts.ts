// What needs a person in a socials channel, as the bot tells it in a chat channel. What outsiders wrote is never repeated
// there: it could name members or look like news.
import { linkUrl } from "../../../core/linkText";
import { stateOf, type AlertKind, type Socials } from "./model";
import { platformOf } from "./platforms/list";

export interface Alert { key: string; kind: AlertKind; text: string; postId?: number }

const quiet = (text: string) => text.replace(/[<>@[\]()*_`#\n]+/g, " ").trim().slice(0, 60) || "a post";

export function alertsOf(socials: Socials, now: number): Alert[] {
  const alerts: Alert[] = [];
  const nameOf = (id: number) => {
    const account = socials.accounts.find((a) => a.id === id);
    return account ? `${quiet(account.handle)} (${platformOf(account.platform)!.label})` : "a removed account";
  };
  for (const post of socials.posts) {
    const name = quiet(post.title || post.text);
    const state = stateOf(post, socials.accounts, now);
    if (state === "hand") alerts.push({ key: `hand:${post.id}:${post.scheduledAt}`, kind: "hand", postId: post.id, text: `is due and waits for someone to post it by hand|${name}` });
    if (state === "approval") alerts.push({ key: `approval:${post.id}:${post.targets.map((t) => t.id).join()}`, kind: "approval", postId: post.id, text: `needs approval|${name}` });
    for (const t of post.targets) if (t.status === "failed" || t.status === "unsure")
      alerts.push({ key: `problem:${t.id}:${t.status}:${t.error.slice(0, 80)}`, kind: "problem", postId: post.id, text: `${t.status === "failed" ? "wasn't posted to" : "may not have been posted to"} ${nameOf(t.accountId)}|${name}` });
  }
  for (const a of socials.accounts) if (a.error) alerts.push({ key: `account:${a.id}:${a.error.slice(0, 80)}`, kind: "problem", text: `${nameOf(a.id)} has a problem: ${quiet(a.error)}` });
  for (const m of socials.messages) if (!m.done) alerts.push({ key: `message:${m.id}`, kind: "message", text: nameOf(m.accountId) });
  return alerts;
}

const mostLines = 10;
export function wordsFor(alerts: Alert[], mention: number[], workspaceId: string, channelId: number): string {
  const link = (label: string, postId?: number) => `[${label}](${linkUrl({ workspaceId, channelId, target: postId === undefined ? undefined : { kind: "post", id: postId } })})`;
  const lines = alerts.filter((a) => a.kind !== "message").map((a) => {
    const [text, name] = a.text.split("|");
    return name === undefined ? `${text} ${link("Look", a.postId)}` : `${link(name, a.postId)} ${text}.`;
  });
  const messages = alerts.filter((a) => a.kind === "message");
  if (messages.length) lines.push(`${messages.length} new ${messages.length === 1 ? "message" : "messages"} for ${[...new Set(messages.map((m) => m.text))].slice(0, 5).join(", ")}. ${link("Open the inbox")}`);
  const shown = lines.length > mostLines ? [...lines.slice(0, mostLines), `And ${lines.length - mostLines} more.`] : lines;
  return [...(mention.length ? [mention.map((id) => `<@${id}>`).join(" ")] : []), ...shown].join("\n");
}
