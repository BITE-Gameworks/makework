// Fonts the theme loaded from code (not from a stylesheet): family and file, for drawing parts of the page into
// pictures (ui/rasterize.ts), which must carry their fonts.
export const loadedFontFaces = new Map<string, { family: string; url: string }>();
