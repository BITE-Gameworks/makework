// The two forms of a MakeWork link, apart from the app's state (core/links.ts), so plugin packages can use them.
import type { LinkTarget } from "../plugins/types";
import { copyText } from "./clipboard";

export const scheme = "makework://";
export const webLinkBase = "https://app.makework.dev/open/";
export const isLink = (url: string) => url.startsWith(scheme) || url.startsWith(webLinkBase);

// The makework:// form of a link in either form.
export function appLink(url: string): string {
  if (!url.startsWith(webLinkBase)) return url;
  const rest = url.slice(webLinkBase.length);
  const end = rest.search(/[?#]/);
  return scheme + (end < 0 ? rest : rest.slice(0, end));
}

// The form to share outside MakeWork.
export function webLink(url: string): string {
  return url.startsWith(scheme) ? webLinkBase + url.slice(scheme.length) : url;
}

// Copies a link in the form to share outside MakeWork.
export function copyLink(url: string): void {
  void copyText(webLink(url), "Link copied");
}

export interface LinkRef {
  workspaceId: string;
  channelId: number;
  target?: LinkTarget;
}

export function linkUrl(ref: LinkRef): string {
  const base = `${scheme}${encodeURIComponent(ref.workspaceId)}/${ref.channelId}`;
  return ref.target ? `${base}/${encodeURIComponent(ref.target.kind)}/${encodeURIComponent(ref.target.id)}` : base;
}

export function parseLink(url: string): LinkRef | null {
  const match = /^makework:\/\/([^/\s]+)\/(\d+)(?:\/([a-z][a-z0-9-]*)\/([^/\s]+))?\/?$/.exec(appLink(url.trim()));
  if (!match) return null;
  const [, server, channel, kind, id] = match;
  try {
    const targetId = id && decodeURIComponent(id);
    if (kind && targetId && !/^\d+$/.test(targetId) && kind !== "export") return null;
    return {
      workspaceId: decodeURIComponent(server),
      channelId: Number(channel),
      ...(kind && targetId && { target: { kind, id: /^\d+$/.test(targetId) ? Number(targetId) : targetId } }),
    };
  } catch {
    return null;
  }
}
