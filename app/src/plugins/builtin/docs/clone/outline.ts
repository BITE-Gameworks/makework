// The page list of a cloned site: in the order of the site's own menus, with what no menu names put under the page its
// address is below.

// A line of a menu: a page, or only a label over others (no `key`). `parent` is the index of the line it is under.
export interface MenuLine { key: string | null; title: string; parent: number | null }

export interface OutlinePage { key: string; title: string }
// `key` is null for a label. `parent` is an index into the list; parents come before what is under them.
export interface OutlineRow { key: string | null; title: string; parent: number | null }

interface Place { key: string | null; title: string; under: Place | null; kids: Place[] }

// Menus differ from page to page (many only unfold where the reader is), so they are read together: a page stays where
// the first menu had it, and later ones add what is missing.
export class Outline {
  private readonly top: Place = { key: null, title: "", under: null, kids: [] };
  private readonly places = new Map<string, Place>();

  addMenu(lines: readonly MenuLine[]): void {
    const placed: Place[] = [];
    for (const line of lines) {
      const under = line.parent === null ? this.top : placed[line.parent] ?? this.top;
      const existing = line.key !== null ? this.places.get(line.key) : under.kids.find((k) => k.key === null && k.title === line.title);
      if (existing) {
        placed.push(existing);
        continue;
      }
      const place: Place = { key: line.key, title: line.title, under, kids: [] };
      under.kids.push(place);
      if (line.key !== null) this.places.set(line.key, place);
      placed.push(place);
    }
  }

  // The rows of the pages that were cloned. A menu's name for a page wins over the page's own title. Lines whose page is
  // missing stay as labels while there are pages under them.
  rows(pages: readonly OutlinePage[], start: string): OutlineRow[] {
    const byKey = new Map(pages.map((p) => [p.key, p]));
    const paths = new Map<string, OutlinePage[]>();
    const loose: OutlinePage[] = [];
    for (const page of pages) {
      if (this.places.has(page.key)) continue;
      const above = page.key === start ? null : this.above(page.key, byKey);
      if (above === null) loose.push(page);
      else paths.set(above, [...(paths.get(above) ?? []), page]);
    }
    const rows: OutlineRow[] = [];
    const addPage = (page: OutlinePage, title: string, parent: number | null, kids: readonly Place[]) => {
      const at = rows.push({ key: page.key, title, parent }) - 1;
      for (const kid of kids) addPlace(kid, at);
      for (const below of paths.get(page.key) ?? []) addPage(below, below.title, at, []);
    };
    const addPlace = (place: Place, parent: number | null) => {
      const page = place.key === null ? undefined : byKey.get(place.key);
      if (page) return addPage(page, place.title || page.title, parent, place.kids);
      const at = rows.push({ key: null, title: place.title, parent }) - 1;
      for (const kid of place.kids) addPlace(kid, at);
      if (rows.length === at + 1) rows.pop();
    };
    const first = loose.find((p) => p.key === start);
    if (first) addPage(first, first.title, null, []);
    for (const kid of this.top.kids) addPlace(kid, null);
    for (const page of loose) if (page !== first) addPage(page, page.title, null, []);
    return rows;
  }

  // The closest cloned page whose address this one's is below.
  private above(key: string, pages: ReadonlyMap<string, OutlinePage>): string | null {
    for (let end = key.lastIndexOf("/"); end > 0; end = key.lastIndexOf("/", end - 1)) {
      const parent = key.slice(0, end);
      // The site's front page is above everything, which would say nothing.
      if (!parent.includes("/")) return null;
      if (pages.has(parent)) return parent;
    }
    return null;
  }
}
