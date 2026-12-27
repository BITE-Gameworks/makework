// A theme is plain data (JSON), so it is safe to share. Every value is validated in parseTheme.

export const colorKeys = [
  "accent", "accentText", "text", "textMuted", "textDisabled", "border",
  "link", "warning", "success", "danger", "light", "dark", "darker",
] as const;
export type ColorKey = (typeof colorKeys)[number];

// Colors a theme may leave out: each then takes the default for the theme's scheme.
export const severityKeys = ["severityLow", "severityMedium", "severityHigh", "severitySevere"] as const;
export type SeverityKey = (typeof severityKeys)[number];
// Issue severities as a heat scale (light yellow, deep yellow, orange, deep red) that reads the same in every theme:
// most themes' warning color sits close to their danger color. Light themes get stronger tones for a pale background.
export const defaultSeverityColors: Record<"dark" | "light", Record<SeverityKey, string>> = {
  dark: { severityLow: "#fff176", severityMedium: "#fbc02d", severityHigh: "#fb8c00", severitySevere: "#d32f2f" },
  light: { severityLow: "#e3c13b", severityMedium: "#d39e00", severityHigh: "#e65100", severitySevere: "#b71c1c" },
};

// Colors for code (the code editor, code blocks in text), optional like the severities. The defaults are VS Code's
// Dark+ and Light+ colors, so code looks as it does there; the code editor colors VS Code's own grammars with them.
export const syntaxKeys = [
  "syntaxComment", "syntaxString", "syntaxNumber", "syntaxKeyword", "syntaxControl", "syntaxFunction", "syntaxType",
  "syntaxVariable", "syntaxConstant", "syntaxRegexp", "syntaxEscape", "syntaxTag", "syntaxAttribute",
  "syntaxBracket1", "syntaxBracket2", "syntaxBracket3",
] as const;
export type SyntaxKey = (typeof syntaxKeys)[number];
export const defaultSyntaxColors: Record<"dark" | "light", Record<SyntaxKey, string>> = {
  dark: {
    syntaxComment: "#6a9955", syntaxString: "#ce9178", syntaxNumber: "#b5cea8", syntaxKeyword: "#569cd6", syntaxControl: "#c586c0",
    syntaxFunction: "#dcdcaa", syntaxType: "#4ec9b0", syntaxVariable: "#9cdcfe", syntaxConstant: "#4fc1ff", syntaxRegexp: "#d16969",
    syntaxEscape: "#d7ba7d", syntaxTag: "#569cd6", syntaxAttribute: "#9cdcfe",
    syntaxBracket1: "#ffd700", syntaxBracket2: "#da70d6", syntaxBracket3: "#179fff",
  },
  light: {
    syntaxComment: "#008000", syntaxString: "#a31515", syntaxNumber: "#098658", syntaxKeyword: "#0000ff", syntaxControl: "#af00db",
    syntaxFunction: "#795e26", syntaxType: "#267f99", syntaxVariable: "#001080", syntaxConstant: "#0070c1", syntaxRegexp: "#811f3f",
    syntaxEscape: "#ee0000", syntaxTag: "#800000", syntaxAttribute: "#e50000",
    syntaxBracket1: "#0431fa", syntaxBracket2: "#319331", syntaxBracket3: "#7b3814",
  },
};

export type Corners = "rounded" | "square" | "cut";
export type BarMode = "docked" | "floating";

export const soundNames = [
  "mention", "notification", "join", "leave", "peer-join", "peer-leave", "mute", "unmute", "deafen", "undeafen",
  "stream-start", "stream-stop", "disconnect", "task-done", "upload-done", "error", "snap", "finish",
] as const;
export type SoundName = (typeof soundNames)[number];

export interface Bar {
  width: number;    // px
  mode: BarMode;
}

export interface Theme {
  id: string;
  name: string;
  author?: string;
  scheme: "dark" | "light";
  colors: Record<ColorKey, string> & Partial<Record<SeverityKey, string>> & Partial<Record<SyntaxKey, string>>;
  // width: px. outlines: grey lines around boxes and panels. brackets: accent corners on panels (theme/brackets.css)
  border: { width: number; outlines?: boolean; brackets?: boolean };
  // Translucent panels. opacity: 0 to 1. blur: px, under menus and dialogs. glow: soft light on the backdrop (default on)
  glass?: { opacity: number; blur: number; glow?: boolean };
  shadow: { panel: string; popup: string };
  fonts: { ui: string; heading?: string; code: string; size: number; files: { family: string; url: string }[] };
  shape: { corners: Corners; size: number };    // size: radius or cut length, px
  // margin: the gutter every view's content snaps to, px (inside boxes, half of it).
  layout: { serverBar: Bar; channelBar: Bar; gap: number; margin: number };
  icons: { set: string; overrides: Record<string, string> };    // overrides: icon name -> data:image/svg+xml URL
  sounds: Partial<Record<SoundName, string>>;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

// What a theme file contains: any subset of Theme, on top of the theme named in extends.
export type ThemeFile = DeepPartial<Theme> & { id: string; name: string; extends?: string };
