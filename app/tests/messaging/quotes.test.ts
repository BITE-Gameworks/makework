import { describe, expect, it } from "vitest";
import { withoutQuotes } from "../../src/messaging/quotes";

describe("message quotes", () => {
  const a = "makework://w/1/message/10";
  const b = "makework://w/1/message/11";
  it("takes quotes out wherever they are", () => {
    expect(withoutQuotes(`![Reply](${a}) Yeah I agree\n![Reply](${b}) no we don't`)).toBe("Yeah I agree\nno we don't");
    expect(withoutQuotes(`![Forwarded](${a})`)).toBe("");
  });
  it("leaves other embeds", () => {
    expect(withoutQuotes("![picture](mwc:abc)\ntext")).toBe("![picture](mwc:abc)\ntext");
  });
});
