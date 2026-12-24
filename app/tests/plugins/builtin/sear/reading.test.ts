import { describe, expect, it, vi } from "vitest";
import { readText } from "../../../../src/plugins/builtin/sear/reading";

const link = { url: "https://www.example.org/a", title: "A page", snippet: "s" };
const search = (text: string, { url = link.url, truncated = false } = {}) => ({ read: vi.fn(async () => ({ url, text, truncated })) });

describe("a result's text in Sear, where the page itself can't be shown", () => {
  it("comes in paragraphs, as plain text, and says when that is only its start", async () => {
    const stop = new AbortController().signal;
    const asked = search("One\ntwo\n\n\n<script>alert(1)</script> & three\n\n  ", { url: "https://www.example.org/moved", truncated: true });
    expect(await readText(asked, link, stop)).toEqual({ url: "https://www.example.org/moved", paragraphs: ["One\ntwo", "<script>alert(1)</script> & three"], cut: true });
    expect(asked.read).toHaveBeenCalledWith(link.url, stop);
    expect((await readText(search("x", { url: "" }), link)).url).toBe(link.url);
  });

  it("says so when there is nothing to show", async () => {
    await expect(readText(search(" \n "), link)).rejects.toThrow("no text");
  });
});
