// The editor's side of syntax.ts: Shiki's TextMate engine, a grammar loaded per language as files of it open, and
// Monaco tokens named after their color (syntax.ts `tokenName`). Imported only by editor.ts once Monaco loads.
import { createHighlighterCore } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";
import { EncodedTokenMetadata, INITIAL, type StateStack } from "shiki/textmate";
import darkPlus from "shiki/themes/dark-plus.mjs";
import lightPlus from "shiki/themes/light-plus.mjs";
import { colorMapRules, grammars, syntaxTheme, tokenName, type SyntaxColors } from "./syntax";

// Lines longer than this are left plain, and a line stops being colored after this many ms, so a minified file
// can't stall typing.
const maxLineLength = 20_000;
const lineTimeLimit = 500;

// Monaco asks a line's end state whether it equals the one before an edit, to know where it can stop.
class LineState {
  constructor(readonly stack: StateStack) {}
  clone() { return this; }
  equals(other: unknown) { return other instanceof LineState && (other.stack === this.stack || other.stack.equals(this.stack)); }
}

export interface SyntaxHighlighter {
  // Colors this language's files with VS Code's grammar once it has loaded; false when there is none.
  use(language: string): Promise<boolean>;
  // Makes these the colors and gives the Monaco rules for them; open files are colored again.
  theme(light: boolean, colors: SyntaxColors, editor: Record<string, string>): { token: string; foreground: string; fontStyle: string }[];
}

export async function createSyntaxHighlighter(monaco: any): Promise<SyntaxHighlighter> {
  const highlighter = await createHighlighterCore({ themes: [], langs: [], engine: createOnigurumaEngine(import("shiki/wasm")) });
  // The grammar's name for each language whose grammar has loaded.
  const loaded = new Map<string, string>();
  const loading = new Map<string, Promise<boolean>>();
  // Shiki applies a theme only when its name changes, so each set of colors gets a new one.
  let themes = 0;
  let themeName: string | null = null;

  const provider = (grammarName: string) => {
    const grammar = highlighter.getLanguage(grammarName);
    return {
      getInitialState: () => new LineState(INITIAL),
      tokenize(line: string, state: LineState) {
        if (line.length > maxLineLength) return { endState: state, tokens: [{ startIndex: 0, scopes: "" }] };
        const result = grammar.tokenizeLine2(line, state.stack, lineTimeLimit);
        const tokens = [];
        for (let i = 0; i < result.tokens.length; i += 2) {
          const metadata = result.tokens[i + 1];
          tokens.push({ startIndex: result.tokens[i], scopes: tokenName(EncodedTokenMetadata.getForeground(metadata), EncodedTokenMetadata.getFontStyle(metadata)) });
        }
        return { endState: new LineState(result.ruleStack), tokens };
      },
    };
  };
  // Monaco's own grammars load late and would replace this one: a factory of ours cancels Monaco's (which may still be
  // loading), setting ours makes it the current one and colors open files again, and JSON's language mode, which sets
  // its own when it starts, is told not to.
  const register = (language: string) => {
    const grammarName = loaded.get(language);
    if (!grammarName || !themeName) return;
    const tokens = provider(grammarName);
    monaco.languages.registerTokensProviderFactory(language, { create: () => tokens });
    monaco.languages.setTokensProvider(language, tokens);
    const json = language === "json" ? monaco.json?.jsonDefaults : undefined;
    if (json?.modeConfiguration?.tokens) json.setModeConfiguration({ ...json.modeConfiguration, tokens: false });
  };

  return {
    use(language) {
      const load = grammars[language];
      if (!load) return Promise.resolve(false);
      let done = loading.get(language);
      if (!done) {
        done = load().then(async ({ default: registrations }) => {
          await highlighter.loadLanguage(...registrations);
          loaded.set(language, registrations.at(-1)!.name);
          register(language);
          return true;
        });
        loading.set(language, done);
      }
      return done;
    },
    theme(light, colors, editor) {
      themeName = `makework-${++themes}`;
      highlighter.loadThemeSync(syntaxTheme(light ? lightPlus : darkPlus, colors, editor, themeName));
      const { colorMap } = highlighter.setTheme(themeName);
      for (const language of loaded.keys()) register(language);
      return colorMapRules(colorMap);
    },
  };
}
