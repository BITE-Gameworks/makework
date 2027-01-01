// What documentation a file asks for by itself (code/docsWanted.ts), and which names may go to a web search.
import { describe, expect, it } from "vitest";
import { inDocsComment, publicLibraries, wantedDocs } from "../../../../src/plugins/builtin/code/docsWanted";

const queries = (text: string, language = "typescript") => wantedDocs(text, language).map(({ query }) => query);
const libraries = (text: string, language: string) => wantedDocs(text, language).map(({ library }) => library);
const allowed = (name: string, text: string, names: string[], more: { name: string; text: string }[] = []) => names.filter(publicLibraries([{ name, text }, ...more]));

describe("docs comments", () => {
  it.each([
    ["typescript", "const a = 1; // docs: solid createResource, refetch\n"],
    ["typescript", "/* docs: solid createResource refetch */\n"],
    ["typescript", "/**\n * Docs:  solid createResource refetch\n */"],
    ["python", "x = 1  # docs: solid createResource refetch"],
    ["sql", "-- docs: solid createResource refetch"],
    ["html", "<!-- docs: solid createResource refetch -->"],
    ["shell", "#docs: solid createResource refetch"],
    ["plaintext", "// docs: solid createResource refetch"],
  ])("are read in %s", (language, text) => {
    expect(wantedDocs(text, language)).toEqual([
      { key: "solid createresource refetch", words: ["solid", "createResource", "refetch"], query: "solid createResource refetch" },
    ]);
  });

  it("are only those marked so, each once and not without end", () => {
    expect(queries("// see the docs: they are long\n// a remark\nconst docs: string[] = [];\nconst url = 'http://docs: x';")).toEqual([]);
    expect(queries("# docs: a heading", "markdown")).toEqual([]);
    expect(queries("// docs: a b\n// docs: A b\n// docs:\n// docs: c")).toEqual(["a b", "c"]);
    expect(queries(Array.from({ length: 9 }, (_, i) => `// docs: word${i}`).join("\n"))).toHaveLength(5);
    expect(wantedDocs(`// docs: ${"word ".repeat(100)}`, "typescript")[0].words).toHaveLength(12);
  });

  it("take the place of the imports", () => {
    expect(queries('import { createSignal } from "solid-js";\n// docs: yjs awareness\n')).toEqual(["yjs awareness"]);
  });

  it("are told while the caret is in one", () => {
    expect(inDocsComment("a\n// docs: sol", "typescript")).toBe(true);
    expect(inDocsComment("// docs: sol\n", "typescript")).toBe(false);
    expect(inDocsComment("# docs: num", "python")).toBe(true);
  });
});

describe("imports", () => {
  it("name the library and what is taken from it in TypeScript", () => {
    const text = `import fs from "node:fs";
import path from "path";
import { createSignal, createMemo as memo, type Accessor } from "solid-js";
import { render } from "solid-js/web";
import * as Y from "yjs";
import type { Query } from "@tanstack/solid-query/build";
import { own } from "./own";
import { alias } from "~/alias";
const { z } = require("zod");`;
    expect(wantedDocs(text, "typescript")).toEqual([
      { key: "import solid-js", library: "solid-js", words: ["solid-js", "createSignal", "createMemo", "Accessor", "render"], query: "solid-js createSignal createMemo Accessor render" },
      { key: "import yjs", library: "yjs", words: ["yjs"], query: "yjs" },
      { key: "import @tanstack/solid-query", library: "@tanstack/solid-query", words: ["solid-query", "Query"], query: "@tanstack/solid-query Query" },
      { key: "import zod", library: "zod", words: ["zod", "z"], query: "zod z" },
    ]);
  });

  it("are the most used ones, in the order they are imported", () => {
    const text = `${["a", "b", "c", "d", "e"].map((name) => `import { ${name}1 } from "lib-${name}";`).join("\n")}\ne1(); c1(); b1(); d1(); e1();`;
    expect(libraries(text, "javascript")).toEqual(["lib-b", "lib-c", "lib-d", "lib-e"]);
  });

  it("keep their key while more names are used", () => {
    const key = (names: string) => wantedDocs(`import { ${names} } from "solid-js";`, "typescript")[0].key;
    expect(key("createSignal")).toBe(key("createSignal, createMemo"));
  });

  it.each([
    ["python", "import os, numpy as np\nfrom sklearn.linear_model import (\n  Ridge,\n  Lasso as L)\nfrom . import own\nfrom .near import x\n", ["sklearn Ridge Lasso", "numpy"]],
    ["rust", "use std::fs;\nuse crate::own;\npub use serde::{Deserialize, Serialize};\nuse tokio::sync::mpsc::Sender as Tx;\n", ["serde Deserialize Serialize", "tokio Sender"]],
    ["go", 'import (\n\t"fmt"\n\tr "github.com/redis/go-redis/v9"\n\t"github.com/spf13/cobra"\n)\n', ["github.com/redis/go-redis/v9", "github.com/spf13/cobra"]],
    ["java", "import java.util.List;\nimport com.google.gson.Gson;\n", ["com.google.gson Gson"]],
    ["csharp", "using System.Text;\nusing Newtonsoft.Json;\n", ["Newtonsoft.Json"]],
    ["cpp", '#include <vector>\n#include <sys/types.h>\n#include "own/x.h"\n#include <SDL2/SDL.h>\n', ["SDL2"]],
    ["css", "@import 'x';", []],
  ])("are found in %s", (language, text, found) => expect(queries(text, language)).toEqual(found));

  it("of a long file without quotes are read quickly", () => {
    const started = performance.now();
    wantedDocs("export function name() { return 1 }\n".repeat(20_000), "typescript");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("a library's name goes to a web search only when it is public", () => {
  it("by package.json", () => {
    const dependencies = {
      "solid-js": "^1.9.0", "@tanstack/solid-query": ">=5 <6", any: "*", next: "latest", "@acme/ui": "workspace:*", near: "file:../near", linked: "link:../x",
      forked: "acme/forked#main", git: "git+ssh://git@acme.dev/x.git", tar: "https://acme.dev/x.tgz", named: "npm:@acme/x@1.0.0", shared: "catalog:",
    };
    const text = JSON.stringify({ name: "acme-app", dependencies, devDependencies: { vite: "8.0.0" } });
    expect(allowed("package.json", text, [...Object.keys(dependencies), "vite", "acme-app", "unknown"])).toEqual(["solid-js", "@tanstack/solid-query", "any", "next", "vite"]);
    expect(allowed("package.json", "{ broken", ["solid-js"])).toEqual([]);
    expect(allowed("package.json", "null", ["solid-js"])).toEqual([]);
  });

  it("without scopes and registries that .npmrc names", () => {
    const text = JSON.stringify({ dependencies: { "@Acme/ui": "1.0.0", "solid-js": "1.0.0" } });
    const names = ["@Acme/ui", "solid-js"];
    expect(allowed("package.json", text, names, [{ name: ".npmrc", text: "registry=https://registry.npmjs.org/\n@acme:registry=https://npm.acme.dev/" }])).toEqual(["solid-js"]);
    expect(allowed("package.json", text, names, [{ name: ".npmrc", text: "registry = https://npm.acme.dev/" }])).toEqual([]);
  });

  it("when no manifest says otherwise", () => {
    const [near, root] = ["workspace:*", "1.0.0"].map((version) => ({ name: "package.json", text: JSON.stringify({ dependencies: { ui: version } }) }));
    expect(["ui"].filter(publicLibraries([near, root]))).toEqual([]);
    expect(["ui"].filter(publicLibraries([root, near]))).toEqual([]);
  });

  it("by requirements.txt", () => {
    const text = "# all\nnumpy==2.1.0\nscikit_learn[all]>=1.5 ; python_version > '3.9'\nrequests\nown @ git+https://acme.dev/own\n-e ./near\n./far\n";
    expect(allowed("requirements.txt", text, ["numpy", "sklearn", "requests", "own", "near", "far"])).toEqual(["numpy", "sklearn", "requests"]);
    expect(allowed("requirements.txt", `--extra-index-url https://pypi.acme.dev/\n${text}`, ["numpy"])).toEqual([]);
  });

  it("by pyproject.toml", () => {
    const text = `[project]
name = "acme"
dependencies = [
  "numpy>=2",
  "acme-core==1.0",
  "httpx[http2] (>=0.27,<1)",
]
[project.optional-dependencies]
dev = ["pytest"]
[tool.uv.sources]
acme-core = { workspace = true }
[tool.poetry.dependencies]
python = "^3.12"
pandas = "^2.2"
own = { path = "../own" }
rich = { version = "13", extras = ["x"] }
`;
    const names = ["numpy", "acme_core", "httpx", "pytest", "pandas", "own", "rich", "acme", "python"];
    expect(allowed("pyproject.toml", text, names)).toEqual(["numpy", "httpx", "pytest", "pandas", "rich"]);
    expect(allowed("pyproject.toml", `${text}\n[[tool.uv.index]]\nurl = "https://pypi.acme.dev"\n`, names)).toEqual([]);
  });

  it("by Cargo.toml", () => {
    const text = `[package]
name = "acme"
version = "1.0.0"
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1.0"
own = { path = "../own", version = "1" }
shared.workspace = true
theirs = { version = "1", registry = "acme" }
[dependencies.tokio]
version = "1"
[target.'cfg(unix)'.dependencies]
nix = "0.29"
`;
    expect(allowed("Cargo.toml", text, ["serde", "serde_json", "own", "shared", "theirs", "tokio", "nix", "acme", "version"])).toEqual(["serde", "serde_json", "tokio", "nix"]);
  });
});
