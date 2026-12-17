// Packs the user server and TURN server for people to run on their own Cloudflare account, into
// dist-servers/makework-user-server.tar.gz and makework-turn-server.tar.gz (server-release.yml). Each is released on
// its own: `--only user-server` or `--only turn-server` packs one, and `--version` names its version (the app's when
// left out). The user server's is the one its worker reports; the TURN server has none of its own and takes the app's. The configs in the repo are
// MakeWork's own deployment, so what is ours comes out, and packing fails if any of it would stay. In the READMEs,
// everything from "## With the source" on stays behind. Each gets the guided setup (scripts/server-setup.mjs) as
// setup.mjs, and a package.json naming the server and pinning wrangler.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isMain } from "./isMain.mjs";

// The wrangler a download's setup.mjs installs and runs.
export const wranglerVersion = "4.169.1";

const databaseId = /^database_id = ".*"$/m;
const mailFrom = /^MAIL_FROM = ".*"$/m;
const feedbackTo = /^FEEDBACK_TO = ".*"$/m;

function replaced(text, pattern, replacement) {
  if (!pattern.test(text)) throw new Error(`Nothing in wrangler.toml matches ${pattern}.`);
  return text.replace(pattern, replacement);
}

export function publicConfig(toml) {
  let text = replaced(toml, databaseId, 'database_id = "PUT-YOUR-DATABASE-ID-HERE"');
  if (mailFrom.test(text)) {
    text = replaced(text, mailFrom, 'MAIL_FROM = "accounts@your-domain.example"');
    text = replaced(text, feedbackTo, '# FEEDBACK_TO = "you@your-domain.example"');
  }
  // The hosted web app's addresses stay: it is the web app people can use with their own server.
  const leftOver = text.split("\n").filter((line) => !line.startsWith("APP_ORIGINS"))
    .find((line) => /makework\.dev|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/.test(line));
  if (leftOver) throw new Error(`wrangler.toml would ship "${leftOver}".`);
  return text;
}

export function publicReadme(readme) {
  const text = readme.split("## With the source")[0].trimEnd();
  const leftOver = text.split("\n").find((line) => /app\/(src|tests|\.env)/.test(line));
  if (leftOver) throw new Error(`README would send people to the source: "${leftOver}".`);
  return `${text}\n`;
}

/** The download's package.json: its name tells setup.mjs which server it sets up. */
export function serverPackage(name, version) {
  return {
    name,
    version,
    private: true,
    type: "module",
    scripts: { setup: "node setup.mjs" },
    devDependencies: { wrangler: wranglerVersion },
  };
}

const repo = new URL("../../", import.meta.url);
const app = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const output = new URL("../dist-servers/", import.meta.url);

const parts = {
  "user-server": { folder: "user-server", name: "makework-user-server", extras: ["migrations"] },
  "turn-server": { folder: "turn-worker", name: "makework-turn-server", extras: [] },
};

// The user server reports its version to the app, so a release of it must carry the same number.
function checkUserServerVersion(version) {
  const worker = readFileSync(new URL("user-server/worker.js", repo), "utf8");
  const reported = /^const serverVersion = "([^"]+)";$/m.exec(worker)?.[1];
  if (reported !== version) throw new Error(`user-server/worker.js reports ${reported}, but this release is ${version}.`);
}

function pack(folder, name, extras, version) {
  const stage = new URL(`${name}/`, output);
  mkdirSync(stage, { recursive: true });
  const source = new URL(`${folder}/`, repo);
  cpSync(new URL("worker.js", source), new URL("worker.js", stage));
  for (const extra of extras) cpSync(new URL(extra, source), new URL(extra, stage), { recursive: true });
  writeFileSync(new URL("wrangler.toml", stage), publicConfig(readFileSync(new URL("wrangler.toml", source), "utf8")));
  writeFileSync(new URL("README.md", stage), publicReadme(readFileSync(new URL("README.md", source), "utf8")));
  cpSync(new URL("server-setup.mjs", import.meta.url), new URL("setup.mjs", stage));
  writeFileSync(new URL("package.json", stage), `${JSON.stringify(serverPackage(name, version), null, 2)}\n`);
  execFileSync("tar", ["-czf", `${name}.tar.gz`, name], { cwd: output });
  console.log(`dist-servers/${name}.tar.gz`);
}

if (isMain(import.meta.url)) {
  const { values: args } = parseArgs({ options: { only: { type: "string" }, version: { type: "string" } } });
  if (args.only && !parts[args.only]) throw new Error(`--only takes ${Object.keys(parts).join(" or ")}.`);
  const version = args.version ?? app.version;
  rmSync(output, { recursive: true, force: true });
  for (const [id, part] of Object.entries(parts)) {
    if (args.only && args.only !== id) continue;
    if (id === "user-server" && args.version) checkUserServerVersion(version);
    if (id === "turn-server" && version !== app.version) throw new Error(`Tag the commit whose app version is ${version}.`);
    pack(part.folder, part.name, part.extras, version);
  }
}
