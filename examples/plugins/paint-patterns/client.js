function number(key, label, min, max, initial) {
  return { type: "number", key, label, min, max, default: initial, suffix: "px" };
}

function rgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function pattern(label, checker) {
  return {
    label,
    category: "Patterns",
    parameters: [
      number("size", "Cell size", 2, 256, 34),
      ...(checker ? [
        { type: "color", key: "color1", label: "Color 1", default: "#404040" },
        { type: "color", key: "color2", label: "Color 2", default: "#e0e0e0" },
      ] : [
        number("thickness", "Line thickness", 1, 32, 1),
        { type: "color", key: "color", label: "Line color", default: "#000000" },
      ]),
      number("offsetX", "Offset X", -256, 256, 0),
      number("offsetY", "Offset Y", -256, 256, 0),
    ],
    apply({ data, width, height }, amount, values = {}) {
      const size = values.size ?? 4 + Math.round(amount * 60);
      const thickness = values.thickness ?? 1;
      const first = rgb(checker ? values.color1 ?? "#404040" : values.color ?? "#000000");
      const second = rgb(values.color2 ?? "#e0e0e0");
      for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) {
        const u = x - (values.offsetX ?? 0), v = y - (values.offsetY ?? 0);
        const col = Math.floor(u / size), row = Math.floor(v / size);
        if (!checker && u - col * size >= thickness && v - row * size >= thickness) continue;
        const color = checker && (col + row) % 2 ? second : first;
        data[p] = color[0];
        data[p + 1] = color[1];
        data[p + 2] = color[2];
        data[p + 3] = 255;
      }
    },
  };
}

export default {
  manifest: { id: "example.paint-patterns", name: "Paint Patterns", version: "1.1.0" },
  imageEffects: [
    pattern("Grid", false),
    pattern("Checkerboard", true),
    {
      label: "Posterize",
      category: "Style",
      parameters: [
        { type: "number", key: "levels", label: "Color levels", min: 2, max: 64, default: 8 },
        { type: "number", key: "blend", label: "Blend", min: 0, max: 100, default: 100, suffix: "%" },
      ],
      apply({ data }, amount, values = {}) {
        const levels = values.levels ?? 2 + Math.round((1 - amount) * 14);
        const step = 255 / (levels - 1);
        const blend = (values.blend ?? 100) / 100;
        for (let p = 0; p < data.length; p += 4) {
          for (let c = p; c < p + 3; c++) data[c] += (Math.round(data[c] / step) * step - data[c]) * blend;
        }
      },
    },
  ],
};
