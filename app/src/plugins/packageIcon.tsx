// Stands in for theme/icons.tsx inside a built-in plugin's package (vite.packages.ts): the same Icon, drawn from the
// app's own icons. The real module would load a second copy of the theme store, which applies the theme as it loads.
import { isIconName, lucide, type IconName } from "../theme/iconNames";

export type { IconName };

const urls = new Map<string, string>();

function iconUrl(name: string): string {
  if (name.startsWith("data:image/svg+xml") && !/["\\\n\r]/.test(name)) return name;
  const icon: IconName = isIconName(name) ? name : "channel-other";
  let url = urls.get(icon);
  if (!url) urls.set(icon, url = `data:image/svg+xml,${encodeURIComponent(lucide[icon].trim())}`);
  return url;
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
