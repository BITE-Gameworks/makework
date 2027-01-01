// A cloned site as one .zip: `site.json` (its pages, their order and how each looks), every page as HTML and markdown in
// `pages/`, and the pictures, fonts and stylesheets they share in `assets/`. Unpacked, the markdown reads on its own.
import { Zip, ZipDeflate, ZipPassThrough, strFromU8, strToU8, unzipSync } from "fflate";
import { ShownError } from "../../../../api/client";
import { isWebAddress } from "../../../../core/addresses";
import type { CloneScope } from "./scope";

const format = 1;
const siteFile = "site.json";
// What one file, and all that are read at once, may unpack to: a member could have stored anything.
const maxUnpacked = 40_000_000;
const maxUnpackedTogether = 250_000_000;

// A stylesheet of a page, in the order the page has them; `media` when it only counts for some screens.
export interface PageStyle { file: string; media?: string }

export interface SitePage {
  title: string;
  // An index into `pages`; parents come before what is under them.
  parent: number | null;
  // The rest is missing for a label that only holds other pages.
  key?: string;
  url?: string;
  // Its place in the archive without the ending; `.md` is always there, `.html` when `html` is set.
  file?: string;
  html?: boolean;
  styles?: PageStyle[];
  // Attributes the page's html and body elements had, which its styles go by.
  htmlAttributes?: Record<string, string>;
  bodyAttributes?: Record<string, string>;
}

export interface SiteInfo {
  format: number;
  url: string;
  title: string;
  scope: CloneScope;
  made: string;
  pages: SitePage[];
  // Keys of addresses that lead to another page.
  moved: Record<string, string>;
}

export class ArchiveWriter {
  private readonly parts: Uint8Array[] = [];
  private failed: Error | null = null;
  private packed = 0;
  private readonly names = new Set<string>();
  private readonly zip = new Zip((error, chunk) => {
    if (error) {
      this.failed ??= error;
      return;
    }
    this.parts.push(chunk);
    this.packed += chunk.length;
  });

  // Bytes so far.
  get size(): number {
    return this.packed;
  }

  // Packed at once, so pages don't pile up in memory. `packed`: a file that is compressed already.
  add(name: string, content: Uint8Array | string, packed = false): void {
    if (this.names.has(name)) return;
    this.names.add(name);
    const file = packed ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    this.zip.add(file);
    file.push(typeof content === "string" ? strToU8(content) : content, true);
    if (this.failed) throw this.failed;
  }

  finish(site: Omit<SiteInfo, "format">): Blob {
    this.add(siteFile, JSON.stringify({ format, ...site }));
    this.zip.end();
    if (this.failed) throw this.failed;
    return new Blob(this.parts as BlobPart[], { type: "application/zip" });
  }
}

const isText = (value: unknown): value is string => typeof value === "string";
const isWeb = (value: unknown): value is string => isText(value) && isWebAddress(value);
const attributes = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(value && typeof value === "object" ? value : {}).filter(([, text]) => isText(text))) as Record<string, string>;

// Any member could have written it, so everything is checked.
function readSite(text: string): SiteInfo {
  const site = JSON.parse(text) as Partial<SiteInfo>;
  if (typeof site.format !== "number" || !Array.isArray(site.pages) || !isWeb(site.url)) throw new Error("no site");
  if (site.format > format) throw new ShownError("This site was cloned by a newer version of MakeWork. Update the app to read it.");
  const pages = site.pages.map((page: Partial<SitePage>, i): SitePage => ({
    title: isText(page.title) ? page.title : "",
    parent: typeof page.parent === "number" && page.parent >= 0 && page.parent < i ? page.parent : null,
    ...(isText(page.key) && isWeb(page.url) && isText(page.file) && {
      key: page.key, url: page.url, file: page.file, html: page.html === true,
      styles: (Array.isArray(page.styles) ? page.styles : []).filter((s) => isText(s?.file)).map((s) => ({ file: s.file, ...(isText(s.media) && { media: s.media }) })),
      htmlAttributes: attributes(page.htmlAttributes), bodyAttributes: attributes(page.bodyAttributes),
    }),
  }));
  return {
    format: site.format, url: site.url, title: isText(site.title) ? site.title : "", scope: site.scope ?? "section",
    made: isText(site.made) ? site.made : "", pages, moved: attributes(site.moved),
  };
}

const isPageText = (name: string) => name.startsWith("pages/") && name.endsWith(".md");
const pageFile = (name: string) => name.slice(0, -".md".length);

export class SiteArchive {
  private constructor(readonly info: SiteInfo, private readonly bytes: Uint8Array) {}

  static async open(blob: Blob): Promise<SiteArchive> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      const found = unpack(bytes, (name) => name === siteFile)[siteFile];
      if (!found) throw new Error("no site");
      return new SiteArchive(readSite(strFromU8(found)), bytes);
    } catch (e) {
      if (e instanceof ShownError) throw e;
      throw new ShownError("This saved site can't be read. Update it to clone it again.");
    }
  }

  file(name: string): Uint8Array | null {
    return this.files([name]).get(name) ?? null;
  }

  // Several at once, which reads the archive's list of files only once.
  files(names: Iterable<string>): Map<string, Uint8Array> {
    const wanted = new Set(names);
    return new Map(wanted.size ? Object.entries(unpack(this.bytes, (name) => wanted.has(name))) : []);
  }

  text(name: string): string | null {
    const found = this.file(name);
    return found && strFromU8(found);
  }

  // The markdown of some pages, by their files.
  pageTexts(files: readonly string[]): Map<string, string> {
    return new Map([...this.files(files.map((file) => `${file}.md`))].map(([name, content]) => [pageFile(name), strFromU8(content)]));
  }

  // The markdown of every page, by its file.
  texts(): Map<string, string> {
    return new Map(Object.entries(unpack(this.bytes, isPageText)).map(([name, content]) => [pageFile(name), strFromU8(content)]));
  }

  // The bytes of every page's markdown, by its file, without unpacking any.
  sizes(): Map<string, number> {
    const sizes = new Map<string, number>();
    unzipSync(this.bytes, { filter: ({ name, originalSize }) => (isPageText(name) && sizes.set(pageFile(name), originalSize), false) });
    return sizes;
  }

  // The page an address leads to, by its key.
  pageAt(key: string | null): SitePage | null {
    if (key === null) return null;
    const { pages, moved } = this.info;
    const find = (wanted: string) => pages.find((p) => p.key === wanted) ?? null;
    return find(key) ?? (Object.hasOwn(moved, key) ? find(moved[key]) : null);
  }
}

function unpack(bytes: Uint8Array, wanted: (name: string) => boolean) {
  let together = 0;
  return unzipSync(bytes, {
    filter: (file) => wanted(file.name) && file.originalSize <= maxUnpacked && (together += file.originalSize) <= maxUnpackedTogether,
  });
}
