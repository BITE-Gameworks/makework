// Where comments begin in code, by the editor's language ids; the languages that aren't listed have // and /* */.
const hash = String.raw`#`, slashes = String.raw`\/\/+|\/\*+|\*`, markup = "<!--", dashes = "--+";
const openers: Record<string, string> = {
  python: hash, gdscript: hash, shell: hash, yaml: hash, ruby: hash, perl: hash, r: hash, julia: hash, elixir: hash, powershell: hash, dockerfile: hash, graphql: hash, tcl: hash,
  ini: `${hash}|;`, php: `${hash}|${slashes}`, plaintext: `${hash}|${slashes}`, sql: String.raw`--|\/\*+|\*`, lua: dashes, html: `${markup}|${slashes}`, xml: markup, markdown: markup,
};

// What begins a comment in a language, as the source of a pattern.
export const commentOpener = (language: string): string => openers[language] ?? slashes;
