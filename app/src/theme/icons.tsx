// Icons are drawn as CSS masks from data URLs, so any icon set (or a theme override) is just data,
// takes the text color, and never runs as markup in the page.
import { createSignal } from "solid-js";
import { theme } from "./store";
import { iconPack } from "./packs";
import { isIconName, lucide, type IconName } from "./iconNames";

export { iconNames, isIconName, type IconName } from "./iconNames";

const toDataUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg.trim())}`;

// Icon packs: Lucide (built in), and others loaded the first time they are chosen. Icons a pack lacks come from
// Lucide.
type IconSet = { name: string; icons: Partial<Record<IconName, string>>; fallback?: string; credit?: string };
const iconSets = new Map<string, IconSet>([
  ["lucide", { name: "Lucide", icons: Object.fromEntries(Object.entries(lucide).map(([name, svg]) => [name, toDataUrl(svg)])) }],
]);
// `fallback`: the pack that draws what this one lacks (else Lucide).
const lazySets: Record<string, { name: string; credit?: string; load: () => Promise<{ icons: Record<string, string>; fallback?: string }> }> = {
  sharp: { name: "Sharp", credit: "Material Symbols by Google (Apache 2.0)", load: () => import("./iconPacks/sharp") },
  phosphor: { name: "Phosphor", credit: "Phosphor Icons (MIT)", load: () => import("./iconPacks/phosphor") },
  runic: { name: "Runic", credit: "game-icons.net by Lorc, Delapouite and contributors (CC BY 3.0)", load: () => import("./iconPacks/runic") },
};
const loading = new Set<string>();
const [setsChanged, setSetsChanged] = createSignal(0);

function ensureSet(id: string) {
  const lazy = lazySets[id];
  if (iconSets.has(id) || !lazy || loading.has(id)) return;
  loading.add(id);
  void lazy.load().then(({ icons, fallback }) => {
    iconSets.set(id, { name: lazy.name, credit: lazy.credit, fallback, icons: Object.fromEntries(Object.entries(icons).map(([name, svg]) => [name, toDataUrl(svg)])) });
    setSetsChanged((n) => n + 1);
  }, (e) => console.warn(`Icon pack '${id}' not loaded:`, e));
}

// For icon set plugins: values are data:image/svg+xml URLs. Icons a set lacks come from Lucide.
export function registerIconSet(id: string, icons: Partial<Record<IconName, string>>, name = id): void {
  iconSets.set(id, { name, icons });
  setSetsChanged((n) => n + 1);
}

export function iconSetList(): { id: string; name: string; credit?: string }[] {
  setsChanged();
  const listed = [...iconSets].map(([id, set]) => ({ id, name: set.name, credit: set.credit }));
  return [...listed, ...Object.entries(lazySets).filter(([id]) => !iconSets.has(id)).map(([id, set]) => ({ id, name: set.name, credit: set.credit }))];
}

// A name from the icon set, or a plugin's own data:image/svg+xml URL.
export function iconUrl(name: string): string {
  if (name.startsWith("data:image/svg+xml") && !/["\\\n\r]/.test(name)) return name;
  const icon: IconName = isIconName(name) ? name : "channel-other";
  // The icon pack picked in Settings > Appearance, or the theme's set and its own icons.
  const picked = iconPack();
  const { set, overrides } = theme().icons;
  const fromTheme = picked === "theme";
  const id = fromTheme ? set : picked;
  ensureSet(id);
  setsChanged();
  const pack = iconSets.get(id);
  if (pack?.fallback) ensureSet(pack.fallback);
  return (fromTheme ? overrides[icon] : undefined) ?? pack?.icons[icon]
    ?? (pack?.fallback ? iconSets.get(pack.fallback)?.icons[icon] : undefined) ?? iconSets.get("lucide")!.icons[icon]!;
}

export function Icon(props: { name: IconName | (string & {}); size?: number; label?: string }) {
  return (
    <span
      class="mw-icon"
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
      style={{ "--mw-icon": `url("${iconUrl(props.name)}")`, "--mw-icon-size": props.size ? `${props.size}px` : undefined }}
    />
  );
}
