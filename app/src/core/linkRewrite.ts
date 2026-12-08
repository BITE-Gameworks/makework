// Links in text pointed at channels that were copied (a category imported from a .zip): made to point at the copies,
// and at the copies of the rows they name. Other links stay as they are.
import * as Y from "yjs";
import { fromBase64, toBase64 } from "./liveText";
import { scheme, webLinkBase } from "./linkText";

export interface CopiedChannel {
  channel: number;
  rows: Map<number, number>;
}

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const linkPattern = new RegExp(`(${escapePattern(scheme)}|${escapePattern(webLinkBase)})([^/\\s)"'\\]>]+)/(\\d+)(?:/([a-z][a-z0-9-]*)/(\\d+))?`, "g");

export function linkRewriter(fromWorkspace: string, toWorkspace: string, copied: Map<number, CopiedChannel>): (text: string) => string {
  return (text) => text.replace(linkPattern, (whole, prefix: string, workspace: string, channel: string, kind?: string, id?: string) => {
    let name: string;
    try {
      name = decodeURIComponent(workspace);
    } catch {
      return whole;
    }
    const copy = copied.get(Number(channel));
    if (name !== fromWorkspace || !copy) return whole;
    const base = `${prefix}${encodeURIComponent(toWorkspace)}/${copy.channel}`;
    return kind && id ? `${base}/${kind}/${copy.rows.get(Number(id)) ?? id}` : base;
  });
}

// Live text (Yjs updates of a "body" text, as core/liveText.ts stores them) with its links rewritten: one update
// holding the new text, or null when nothing changed or the rows aren't live text.
export function rewriteLiveText(updates: string[], rewrite: (text: string) => string): string | null {
  const doc = new Y.Doc();
  try {
    for (const update of updates) Y.applyUpdate(doc, fromBase64(update));
  } catch {
    return null;
  }
  const before = doc.getText("body").toString();
  const after = rewrite(before);
  if (after === before) return null;
  const fresh = new Y.Doc();
  fresh.getText("body").insert(0, after);
  return toBase64(Y.encodeStateAsUpdate(fresh));
}
