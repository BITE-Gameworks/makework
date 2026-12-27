// A small poster to take apart: a frame with shapes, text and a button.
import type { NewNode } from "./data";
import { defaultProps, solid, type NodeKind, type Props } from "./model";
import { measureText } from "./render";

const looks = [
  { paper: "#fff3e0", big: "#ff7a59", small: "#2d3047", ink: "#2d3047", button: "#2d3047", label: "#fff3e0" },
  { paper: "#1f2544", big: "#7b6cf6", small: "#ffd166", ink: "#ffffff", button: "#ffd166", label: "#1f2544" },
  { paper: "#e4f3ec", big: "#2a9d8f", small: "#f4a261", ink: "#16423c", button: "#16423c", label: "#e4f3ec" },
];
const [width, height, side] = [600, 800, 56];

export function posterNodes(at: { x: number; y: number }, look = looks[Math.floor(Math.random() * looks.length)]!): NewNode[] {
  const layer = (kind: NodeKind, name: string, box: [number, number, number, number], props: Partial<Props>): NewNode =>
    ({ parent_ref: "poster", kind, name, x: box[0], y: box[1], width: box[2], height: box[3], props: { ...defaultProps(kind), ...props } });
  const text = (name: string, words: string, y: number, size: number, weight: number, color: string, x = side, wide = width - side * 2) => {
    const base = defaultProps("text");
    const props: Props = { ...base, text: words, fills: [solid(color)], sizing: "height", textStyle: { ...base.textStyle, size, weight } };
    return layer("text", name, [x, y, wide, typeof document === "undefined" ? size * 1.3 : measureText(props, wide).height], props);
  };
  return [
    { ref: "poster", kind: "frame", name: "Poster", x: at.x - width / 2, y: at.y - height / 2, width, height, props: { ...defaultProps("frame"), fills: [solid(look.paper)], radius: 24 } },
    layer("ellipse", "Sun", [250, -70, 440, 440], { fills: [solid(look.big)] }),
    layer("ellipse", "Moon", [90, 210, 150, 150], { fills: [solid(look.small)] }),
    layer("rect", "Bar", [side, 430, 90, 12], { fills: [solid(look.big)], radius: 6 }),
    text("Title", "Make something\nyou like", 462, 60, 800, look.ink),
    text("Text", "Move things, change the words, pick other colors.", 628, 22, 400, look.ink),
    layer("rect", "Button", [side, 700, 190, 56], { fills: [solid(look.button)], radius: 28 }),
    text("Button text", "Start here", 715, 20, 700, look.label, side + 42, 120),
  ];
}
