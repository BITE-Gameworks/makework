// Draws part of the page into a PNG: the element is copied with its computed styles, pictures and fonts made inline,
// into an SVG foreignObject. Pseudo-elements (::before, ::after) are not copied.
import { loadedFontFaces } from "../theme/fontFaces";

const readAsDataUrl = (blob: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result));
  reader.onerror = () => fail(reader.error);
  reader.readAsDataURL(blob);
});

async function dataUrl(url: string): Promise<string | null> {
  if (url.startsWith("data:")) return url;
  try {
    const response = await fetch(url);
    return response.ok ? readAsDataUrl(await response.blob()) : null;
  } catch {
    return null;
  }
}

// Sizes measured to the pixel would wrap text that comes out a hair wider in the picture.
const sizes = new Set(["width", "height", "inline-size", "block-size"]);

// Text that fits on one line here.
function oneLine(element: Element): boolean {
  const range = document.createRange();
  range.selectNodeContents(element);
  const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
  return lines.size <= 1;
}

function copyStyles(from: Element, to: Element, root = true) {
  const computed = getComputedStyle(from);
  const style = (to as HTMLElement | SVGElement).style;
  const text = !root && from.children.length === 0 && !!from.textContent?.trim() && !(from instanceof SVGElement);
  if (style) {
    for (const name of computed) {
      if (text && sizes.has(name)) continue;
      style.setProperty(name, computed.getPropertyValue(name), computed.getPropertyPriority(name));
    }
    if (text && oneLine(from)) style.setProperty("white-space", "nowrap");
  }
  for (let i = 0; i < from.children.length; i++) copyStyles(from.children[i], to.children[i], false);
}

async function inlineMedia(from: Element, to: Element) {
  const pairs: [Element, Element][] = [[from, to]];
  const froms = from.querySelectorAll("*");
  const tos = to.querySelectorAll("*");
  froms.forEach((f, i) => pairs.push([f, tos[i]]));
  await Promise.all(pairs.map(async ([f, t]) => {
    if (f instanceof HTMLImageElement && f.currentSrc) {
      const url = await dataUrl(f.currentSrc);
      if (url) t.setAttribute("src", url);
      else t.removeAttribute("src");
      t.removeAttribute("srcset");
    } else if (f instanceof HTMLCanvasElement) {
      const img = document.createElement("img");
      img.setAttribute("src", f.toDataURL());
      img.setAttribute("style", (t as HTMLElement).style.cssText);
      t.replaceWith(img);
    } else if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) {
      t.setAttribute("value", f.value);
      if (t instanceof HTMLTextAreaElement) t.textContent = f.value;
    }
  }));
}

// The page's @font-face rules for the families used, their files made inline.
async function fontFaces(families: Set<string>): Promise<string> {
  const rules: CSSFontFaceRule[] = [];
  for (const sheet of document.styleSheets) {
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of list)
      if (rule instanceof CSSFontFaceRule && families.has(rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim())) rules.push(rule);
  }
  const loaded = [...loadedFontFaces.values()].filter((f) => families.has(f.family)).map(async (f) => {
    const inline = await dataUrl(new URL(f.url, location.href).href);
    return inline ? `@font-face { font-family: "${f.family}"; src: url("${inline}"); }` : "";
  });
  const css = await Promise.all([...loaded, ...rules.map(async (rule) => {
    let text = rule.cssText;
    for (const [whole, url] of text.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      const inline = await dataUrl(new URL(url, rule.parentStyleSheet?.href ?? location.href).href);
      if (inline) text = text.replace(whole, `url("${inline}")`);
    }
    return text;
  })]);
  return css.join("\n");
}

export async function elementPng(element: HTMLElement, scale = 2): Promise<Blob> {
  await document.fonts.ready;
  const rect = element.getBoundingClientRect();
  const width = Math.max(1, Math.ceil(rect.width));
  const height = Math.max(1, Math.ceil(rect.height));
  const copy = element.cloneNode(true) as HTMLElement;
  copyStyles(element, copy);
  await inlineMedia(element, copy);
  copy.style.margin = "0";
  const families = new Set<string>();
  for (const el of [element, ...element.querySelectorAll("*")])
    for (const family of getComputedStyle(el).fontFamily.split(",")) families.add(family.replace(/["']/g, "").trim());
  const markup = new XMLSerializer().serializeToString(copy);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">`
    + `<style>${await fontFaces(families)}</style>${markup}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d")!;
  context.scale(scale, scale);
  context.drawImage(image, 0, 0);
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("The picture couldn't be drawn."))), "image/png"));
}
