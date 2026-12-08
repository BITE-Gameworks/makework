import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { linkRewriter, rewriteLiveText } from "../../src/core/linkRewrite";
import { webLinkBase } from "../../src/core/linkText";
import { fromBase64, toBase64 } from "../../src/core/liveText";

const rewrite = linkRewriter("old", "new", new Map([[7, { channel: 70, rows: new Map([[5, 50]]) }]]));

describe("link rewriting", () => {
  it("points links at copied channels and rows, and leaves others", () => {
    expect(rewrite("see makework://old/7/message/5 and makework://old/7")).toBe("see makework://new/70/message/50 and makework://new/70");
    expect(rewrite(`${webLinkBase}old/7/task/9`)).toBe(`${webLinkBase}new/70/task/9`);
    expect(rewrite("makework://old/8/message/5 makework://other/7")).toBe("makework://old/8/message/5 makework://other/7");
  });

  it("rewrites live text into one update", () => {
    const doc = new Y.Doc();
    doc.getText("body").insert(0, "go to makework://old/7");
    const update = rewriteLiveText([toBase64(Y.encodeStateAsUpdate(doc))], rewrite)!;
    const out = new Y.Doc();
    Y.applyUpdate(out, fromBase64(update));
    expect(out.getText("body").toString()).toBe("go to makework://new/70");
    expect(rewriteLiveText([toBase64(Y.encodeStateAsUpdate(new Y.Doc()))], rewrite)).toBeNull();
  });
});
