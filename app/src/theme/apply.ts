// Writes a theme to CSS variables and data attributes on <html>. Styles read only these.
import { loadedFontFaces } from "./fontFaces";
import { defaultSeverityColors, defaultSyntaxColors, type Theme } from "./schema";

const loadedFonts = new Set<string>();
let applied = false;
let switchTimer: ReturnType<typeof setTimeout> | undefined;

// The CSS variable a theme color is written to: `syntaxComment` -> `--mw-syntax-comment`.
export const colorVariable = (key: string) => `--mw-${kebab(key)}`;

// Styles draw some of these beside a shadow of their own, and `none` can't be one of several.
const shadow = (value: string) => (value.trim() === "none" ? "0 0 transparent" : value);

export function themeVariables(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {
    "--mw-border-width": `${theme.border.width}px`,
    "--mw-shadow-panel": shadow(theme.shadow.panel),
    "--mw-shadow-popup": shadow(theme.shadow.popup),
    "--mw-font-ui": theme.fonts.ui,
    "--mw-font-heading": theme.fonts.heading ?? theme.fonts.ui,
    "--mw-font-code": `"Fira Code Variable", ${theme.fonts.code}`,
    "--mw-font-size": `${theme.fonts.size}px`,
    "--mw-corner": `${theme.shape.size}px`,
    "--mw-workspace-bar-width": `${theme.layout.serverBar.width}px`,
    "--mw-channel-bar-width": `${theme.layout.channelBar.width}px`,
    "--mw-gap": `${theme.layout.gap}px`,
    "--mw-margin": `${theme.layout.margin}px`,
  };
  const colors = { ...defaultSeverityColors[theme.scheme], ...defaultSyntaxColors[theme.scheme], ...theme.colors };
  for (const [key, value] of Object.entries(colors)) vars[colorVariable(key)] = value;
  return vars;
}

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  if (applied) fadeSwitch(root);
  applied = true;
  for (const [name, value] of Object.entries(themeVariables(theme))) root.style.setProperty(name, value);

  root.dataset.theme = theme.id;
  root.dataset.corners = theme.shape.corners;
  root.toggleAttribute("data-outlines", theme.border.outlines === true);
  root.toggleAttribute("data-brackets", theme.border.brackets === true);
  root.toggleAttribute("data-glass", theme.glass !== undefined);
  if (theme.glass) {
    root.style.setProperty("--mw-glass-opacity", `${theme.glass.opacity * 100}%`);
    root.style.setProperty("--mw-glass-blur", `${theme.glass.blur}px`);
  }
  if (theme.glass?.glow === false) root.style.setProperty("--mw-glass-backdrop", "none");
  else root.style.removeProperty("--mw-glass-backdrop");
  root.dataset.workspaceBar = theme.layout.serverBar.mode;
  root.dataset.channelBar = theme.layout.channelBar.mode;
  root.style.colorScheme = theme.scheme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.colors.darker);

  for (const { family, url } of theme.fonts.files) loadFont(family, url);
}

function fadeSwitch(root: HTMLElement) {
  root.classList.add("theme-switching");
  clearTimeout(switchTimer);
  switchTimer = setTimeout(() => root.classList.remove("theme-switching"), 400);
}

function loadFont(family: string, url: string) {
  const key = `${family}\n${url}`;
  if (loadedFonts.has(key)) return;
  loadedFonts.add(key);
  loadedFontFaces.set(key, { family, url });
  const face = new FontFace(family, `url("${url}")`);
  document.fonts.add(face);
  face.load().catch((e) => console.warn(`Theme font '${family}' failed to load:`, e));
}

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}
