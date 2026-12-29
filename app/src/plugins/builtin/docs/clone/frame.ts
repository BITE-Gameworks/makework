// A saved page as a document for a sandboxed frame. It runs no scripts and fetches nothing: its pictures, fonts and
// stylesheets come out of the archive. Any member could have stored it, so its HTML is made safe again each time.
import { mimeOfName } from "../../../../core/fileNames";
import { toBase64 } from "../../../../core/liveText";
import { escapeHtml, letGoCss, sanitizePage, withoutTags } from "../../../pageCopy";
import type { SiteArchive, SitePage } from "./archive";

const policy = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:";
const cssUrl = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
const keptAttribute = /^(class|id|lang|dir|data-[\w-]+)$/;

const attributes = (values: Record<string, string> | undefined) => Object.entries(values ?? {})
  .filter(([name]) => keptAttribute.test(name)).map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join("");

export class SiteFrames {
  private readonly urls = new Map<string, string>();
  private readonly sheets = new Map<string, string>();

  constructor(private readonly archive: SiteArchive) {}

  // Object URLs of pictures in the archive.
  private load(names: Iterable<string>): void {
    for (const [name, bytes] of this.archive.files([...names].filter((name) => !this.urls.has(name))))
      this.urls.set(name, URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOfName(name) })));
  }

  picture(name: string): string | null {
    this.load([name]);
    return this.urls.get(name) ?? null;
  }

  // Fonts are written in: the app's policy takes them from no object URL.
  private sheet(file: string): string {
    const known = this.sheets.get(file);
    if (known !== undefined) return known;
    const css = (this.archive.text(file) ?? "").replaceAll(/@import[^;]*;/gi, "");
    const named = new Set([...css.matchAll(cssUrl)].map((m) => `assets/${m[1] ?? m[2] ?? m[3] ?? ""}`));
    const isFont = (name: string) => name.endsWith(".font");
    this.load([...named].filter((name) => !isFont(name)));
    const fonts = this.archive.files([...named].filter(isFont));
    const made = withoutTags(css.replaceAll(cssUrl, (all, a?: string, b?: string, c?: string) => {
      const href = a ?? b ?? c ?? "";
      if (/^data:/i.test(href)) return all;
      const font = fonts.get(`assets/${href}`);
      if (font) return `url("data:font/woff2;base64,${toBase64(font)}")`;
      const url = this.urls.get(`assets/${href}`);
      return url ? `url("${url}")` : "none";
    }));
    this.sheets.set(file, made);
    return made;
  }

  // Null when the page has no HTML of its own.
  document(page: SitePage): string | null {
    const html = page.html && page.file ? this.archive.text(`${page.file}.html`) : null;
    if (html === null) return null;
    const body = sanitizePage(html);
    const picture = /data-mw-src="([^"#]+)(#[\w-]+)?"/g;
    this.load([...body.matchAll(picture)].map((m) => m[1]));
    const styles = (page.styles ?? []).map(({ file, media }) => `<style${media ? ` media="${escapeHtml(media)}"` : ""}>${this.sheet(file)}</style>`);
    return `<!doctype html><html${attributes(page.htmlAttributes)}><head><meta charset="utf-8">`
      + `<meta http-equiv="Content-Security-Policy" content="${policy}"><base target="_blank">${styles.join("")}<style>${letGoCss}</style></head>`
      + `<body${attributes(page.bodyAttributes)}>${body.replaceAll(picture, (_all, name: string, part = "") => (this.urls.has(name) ? `src="${this.urls.get(name)}${part}"` : ""))}</body></html>`;
  }

  dispose(): void {
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.sheets.clear();
  }
}
