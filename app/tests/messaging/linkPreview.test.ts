import { describe, expect, it } from "vitest";
import { previewLinks } from "../../src/messaging/linkPreview";

describe("link previews", () => {
  it("previews web links once each, not videos, at most three", () => {
    const body = "https://a.rs/x https://a.rs/x, https://youtu.be/dQw4w9WgXcQ https://b.rs/y https://c.rs/z https://d.rs/w";
    expect(previewLinks(body)).toEqual(["https://a.rs/x", "https://b.rs/y", "https://c.rs/z"]);
  });
});
