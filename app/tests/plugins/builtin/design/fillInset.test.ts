import { describe, expect, it } from "vitest";
import { fillInset } from "../../../../src/plugins/builtin/design/render";
import { defaultProps, solid, stroke, type DesignNode, type Stroke } from "../../../../src/plugins/builtin/design/model";

const shape = (strokes: Stroke[], extra: Partial<DesignNode["props"]> = {}): DesignNode => ({
  id: 1, parentId: null, name: "body", z: 1, x: 0, y: 0, width: 100, height: 60, rotation: 0,
  props: { ...defaultProps("ellipse"), fills: [solid("#6699dd")], strokes, ...extra },
} as DesignNode);

describe("fillInset", () => {
  it("ends the fill under the middle of an opaque, solid inside stroke", () => {
    expect(fillInset(shape([stroke("#112244", "inside", 12)]))).toBe(6);
    expect(fillInset(shape([stroke("#112244", "inside", 4), stroke("#112244", "inside", 10)]))).toBe(5);
  });

  it("keeps the whole fill where it could show", () => {
    expect(fillInset(shape([]))).toBe(0);
    expect(fillInset(shape([stroke("#112244", "center", 12), stroke("#112244", "outside", 12)]))).toBe(0);
    expect(fillInset(shape([{ ...stroke("#112244", "inside", 12), opacity: 0.5 }]))).toBe(0);
    expect(fillInset(shape([{ ...stroke("#112244", "inside", 12), dash: [4, 4] }]))).toBe(0);
    expect(fillInset(shape([stroke("#112244", "inside", 12)], {
      effects: [{ kind: "drop-shadow", visible: true, color: "#000000", opacity: 0.25, x: 0, y: 4, blur: 4, spread: 0 }],
    }))).toBe(0);
  });
});
