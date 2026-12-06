// Sets up the user server or the TURN server on a Cloudflare account, or updates it: runs every wrangler step and asks
// only for what it can't find or make. scripts/pack-servers.mjs puts it in each server's download as setup.mjs, next to
// a package.json that names the server and pins wrangler. It runs from there, so it imports nothing but node:.
//   node setup.mjs
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

export const databaseName = "makework-users";
const placeholderId = "PUT-YOUR-DATABASE-ID-HERE";
const placeholderMail = "accounts@your-domain.example";
const leastNode = 22;

const tomlString = (value) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** The database id in wrangler.toml, or null while it is the download's placeholder. */
export function databaseIdOf(toml) {
  const id = /^database_id = "(.*)"$/m.exec(toml)?.[1];
  return id && id !== placeholderId ? id : null;
}

export function withDatabaseId(toml, id) {
  if (!/^database_id = ".*"$/m.test(toml)) throw new Error("wrangler.toml has no database_id line.");
  return toml.replace(/^database_id = ".*"$/m, `database_id = ${tomlString(id)}`);
}

/** A `[vars]` value, or null when it is missing or commented out. */
export function varOf(toml, name) {
  const match = new RegExp(`^${name} = "(.*)"$`, "m").exec(toml);
  return match ? match[1] : null;
}

/** Sets a `[vars]` value: in place of its line (commented out or not), else first in `[vars]`. */
export function withVar(toml, name, value) {
  const line = `${name} = ${tomlString(value)}`;
  const existing = new RegExp(`^(# )?${name} = ".*"$`, "m");
  if (existing.test(toml)) return toml.replace(existing, line);
  if (/^\[vars\]$/m.test(toml)) return toml.replace(/^\[vars\]$/m, `[vars]\n${line}`);
  return `${toml.trimEnd()}\n\n[vars]\n${line}\n`;
}

/** The custom domains in wrangler.toml. */
export function customDomainsOf(toml) {
  return [...toml.matchAll(/^\[\[routes\]\]\npattern = "(.*)"\ncustom_domain = true$/gm)].map((m) => m[1]);
}

/** Serves the worker at `domain` (a zone on the same Cloudflare account); wrangler sets the DNS record. */
export function withCustomDomain(toml, domain) {
  if (customDomainsOf(toml).includes(domain)) return toml;
  return `${toml.trimEnd()}\n\n[[routes]]\npattern = ${tomlString(domain)}\ncustom_domain = true\n`;
}

const folder = new URL("./", import.meta.url);
const configFile = new URL("wrangler.toml", folder);
const wranglerJs = fileURLToPath(new URL("node_modules/wrangler/bin/wrangler.js", folder));
const env = { ...process.env };

const say = (text = "") => console.log(text);
function fail(text) {
  console.error(`\n${text}`);
  process.exit(1);
}

// A prompt open while wrangler runs would take the keys typed for wrangler's own questions: one per question.
async function ask(question) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(`${question} `)).trim();
  } finally {
    prompt.close();
  }
}
async function askYes(question) {
  return /^(y|yes)$/i.test(await ask(`${question} [y/N]`));
}

/** Runs wrangler in this folder with the terminal: it shows its progress and asks its own questions. */
function wrangler(...args) {
  const result = spawnSync(process.execPath, [wranglerJs, ...args], { cwd: folder, env, stdio: "inherit" });
  if (result.status !== 0) fail(`wrangler ${args.join(" ")} failed.`);
}

/** Runs wrangler and returns its output, or null when it fails. `input` goes to its stdin. */
function wranglerOutput(args, input) {
  const result = spawnSync(process.execPath, [wranglerJs, ...args], {
    cwd: folder, env, input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
  });
  return result.status === 0 ? result.stdout : null;
}

/** Runs wrangler with its output shown and kept, for what it prints at the end (the worker's address). */
function wranglerShown(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [wranglerJs, ...args], { cwd: folder, env, stdio: ["inherit", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      text += chunk;
    });
    child.on("close", (status) => (status === 0 ? resolve(text) : fail(`wrangler ${args.join(" ")} failed.`)));
  });
}

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function installWrangler() {
  if (existsSync(wranglerJs)) return;
  say("Installing wrangler, Cloudflare's tool for workers (once)...");
  // npm is a .cmd on Windows, which Node runs only through a shell; the arguments are fixed.
  const result = spawnSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: folder, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) fail("Installing wrangler failed (needs npm, which comes with Node.js).");
}

async function signIn() {
  let user = json(wranglerOutput(["whoami", "--json"]));
  if (!user?.loggedIn) {
    say("Sign in to Cloudflare in the browser that opens.");
    wrangler("login");
    user = json(wranglerOutput(["whoami", "--json"]));
    if (!user?.loggedIn) fail("Not signed in to Cloudflare.");
  }
  const accounts = user.accounts ?? [];
  if (env.CLOUDFLARE_ACCOUNT_ID || accounts.length < 2) return env.CLOUDFLARE_ACCOUNT_ID || accounts[0]?.id || null;
  say("\nYour Cloudflare accounts:");
  accounts.forEach((a, i) => say(`  ${i + 1}. ${a.name}`));
  const picked = accounts[Number(await ask("Which one should it run on? Number:")) - 1];
  if (!picked) fail("No such account.");
  env.CLOUDFLARE_ACCOUNT_ID = picked.id;
  return picked.id;
}

function findDatabase() {
  const list = json(wranglerOutput(["d1", "list", "--json"]));
  if (!Array.isArray(list)) fail("Couldn't list your D1 databases.");
  return list.find((db) => db.name === databaseName)?.uuid ?? null;
}

function existingSecrets() {
  const list = json(wranglerOutput(["secret", "list", "--format", "json"]));
  return new Set(Array.isArray(list) ? list.map((s) => s.name) : []);
}

function putSecret(name, value) {
  if (value === undefined) {
    wrangler("secret", "put", name);
    return;
  }
  if (wranglerOutput(["secret", "put", name], value) === null) fail(`Couldn't set ${name}.`);
}

async function checkAddress(output, toml, expect) {
  const domain = customDomainsOf(toml)[0];
  const url = domain ? `https://${domain}` : /https:\/\/[\w.-]+\.workers\.dev/.exec(output)?.[0];
  if (!url) return null;
  const body = await fetch(url).then((r) => r.json()).catch(() => null);
  if (expect(body)) say(`\n${url} answers: ${JSON.stringify(body)}`);
  else say(`\n${url} doesn't answer as expected yet${domain ? " (a new custom domain can take a few minutes)" : ""}. Open it later to check.`);
  return url;
}

async function setUpUserServer(toml, firstRun) {
  let id = databaseIdOf(toml) ?? findDatabase();
  if (!id) {
    wrangler("d1", "create", databaseName);
    id = findDatabase();
    if (!id) fail(`The database ${databaseName} was created but can't be found.`);
  }
  toml = withDatabaseId(toml, id);

  if (!varOf(toml, "MAIL_FROM") || varOf(toml, "MAIL_FROM") === placeholderMail) {
    say("\nSign-up and sign-in codes are mailed through Resend (resend.com) from an address on a domain you verified there.");
    const from = await ask("Address they come from, like accounts@example.com (Enter to set it later in wrangler.toml):");
    if (from) toml = withVar(toml, "MAIL_FROM", from);
  }
  if (firstRun && !varOf(toml, "FEEDBACK_TO")) {
    const to = await ask("Address feedback and crash reports from the app go to (Enter for none):");
    if (to) toml = withVar(toml, "FEEDBACK_TO", to);
  }
  toml = await askDomain(toml, firstRun, "me.example.com");
  writeFileSync(configFile, toml);

  say("\nApplying the database's migrations...");
  wrangler("d1", "migrations", "apply", databaseName, "--remote");
  say("\nDeploying...");
  const output = await wranglerShown("deploy");

  const secrets = existingSecrets();
  if (!secrets.has("RECOVERY_SECRET")) {
    // Encrypts recovery copies; replacing it would break every one, so it is made once and never asked for.
    putSecret("RECOVERY_SECRET", randomBytes(48).toString("base64url"));
    say("Made RECOVERY_SECRET.");
  }
  if (!secrets.has("RESEND_API_KEY") && (firstRun || (await askYes("RESEND_API_KEY isn't set, so no emails go out. Set it now?")))) {
    say("\nResend > API Keys > Create, with \"Sending access\". Paste it here:");
    putSecret("RESEND_API_KEY");
  }
  if (firstRun && !secrets.has("GITHUB_CLIENT_ID") && (await askYes("Set up Sign in with GitHub (see README.md first)?"))) {
    putSecret("GITHUB_CLIENT_ID");
    putSecret("GITHUB_CLIENT_SECRET");
  }

  const url = await checkAddress(output, toml, (body) => body?.makework === "user-server");
  say(`\nDone. In the app, pick ${url ?? "its address"} as the user server: the sign-in screen and Settings > Account have "Change".`);
}

async function setUpTurnServer(toml, firstRun, accountId) {
  const id = findDatabase();
  if (!id) fail(`There is no ${databaseName} database on this account: set up the user server first (its setup makes it).`);
  toml = withDatabaseId(toml, id);
  if (firstRun) {
    const cap = await ask(`Stop handing out TURN credentials past this many GB a month (Enter for ${varOf(toml, "CAP_GB")}):`);
    if (cap) {
      if (!/^\d+$/.test(cap)) fail("The cap is a number of GB.");
      toml = withVar(toml, "CAP_GB", cap);
    }
  }
  toml = await askDomain(toml, firstRun, "turn.example.com");
  writeFileSync(configFile, toml);

  say("\nDeploying...");
  const output = await wranglerShown("deploy");

  const secrets = existingSecrets();
  const asked = [
    ["TURN_KEY_ID", "Cloudflare dashboard > Realtime > TURN Server > Create: its Turn Token ID."],
    ["TURN_KEY_API_TOKEN", "The same TURN key's API Token."],
    ["ANALYTICS_API_TOKEN", "My Profile > API Tokens > Create Token > Custom token with Account > Account Analytics > Read."],
  ];
  for (const [name, where] of asked) {
    if (secrets.has(name)) continue;
    say(`\n${name}: ${where}`);
    putSecret(name);
  }
  if (!secrets.has("ACCOUNT_ID")) {
    const account = accountId ?? (await ask("Your Cloudflare account id (the 32 characters after dash.cloudflare.com/):"));
    putSecret("ACCOUNT_ID", account);
  }

  const url = await checkAddress(output, toml, (body) => body?.reason === "not signed by an account");
  say(`\nDone. Everyone who should use it enters ${url ?? "its address"} in Settings > Connections > TURN server.`);
}

async function askDomain(toml, firstRun, example) {
  if (!firstRun || customDomainsOf(toml).length > 0) return toml;
  const domain = await ask(`Its own address on a domain on this Cloudflare account, like ${example} (Enter for a workers.dev address):`);
  return domain ? withCustomDomain(toml, domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "")) : toml;
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    say("node setup.mjs: sets this server up on your Cloudflare account, or updates it. Run it again any time: it skips what is done.");
    return;
  }
  if (Number(process.versions.node.split(".")[0]) < leastNode) fail(`Needs Node.js ${leastNode} or newer.`);
  const server = JSON.parse(readFileSync(new URL("package.json", folder), "utf8")).name;
  if (server !== "makework-user-server" && server !== "makework-turn-server") fail(`package.json names "${server}", not a MakeWork server.`);
  installWrangler();
  const accountId = await signIn();
  const toml = readFileSync(configFile, "utf8");
  // A download's first setup asks for the optional parts too; later runs (updates) only for what is missing.
  const firstRun = !databaseIdOf(toml);
  if (server === "makework-user-server") await setUpUserServer(toml, firstRun);
  else await setUpTurnServer(toml, firstRun, accountId);
}

// Started with node rather than imported by a test. Compares real paths, as scripts/isMain.mjs explains (that file
// isn't in the download).
function started() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (started()) await main();
