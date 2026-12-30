// `npm run test:e2e`: a person's first day in the built app, with real mouse and key events (app.mjs). Each part makes
// something; then the app is quit and opened again, and everything has to be there. Fails on any error in the console
// and on freezes. With --from=<tag> the work is done in that release and opened in this one, as an update does.
// Needs a screen (a virtual one is enough: `xvfb-run -a npm run test:e2e`). Options: --from=<tag>, --no-build,
// --only=<part,part>, --shots=<folder> (a picture after each part), --freeze=<ms>.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appDir, startApp } from "./app.mjs";
import { parts } from "./parts.mjs";

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// Opening something new loads and compiles its code, so this leaves room: it is for what freezes, not for what is slow.
const freezeMs = Number(arg("freeze") ?? 1500);
// What a computer without a network says.
const expected = [/TURN credentials not loaded/, /Failed to fetch/, /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED/];
// An update that adds tables or columns replays the history once.
if (arg("from")) expected.push(/Workspace checkpoint is invalid/);

const work = mkdtempSync(path.join(os.tmpdir(), "makework-e2e-"));
const shots = arg("shots");
if (shots) mkdirSync(shots, { recursive: true });
const chosen = parts.filter((part) => !arg("only") || arg("only").split(",").includes(part.name));
const problems = [];

// The app as `tag` had it, built with the packages installed here.
function release(tag) {
  const root = path.join(work, tag);
  mkdirSync(root);
  const files = execFileSync("git", ["archive", tag, "."], { cwd: path.dirname(appDir), maxBuffer: 2 ** 30 });
  execFileSync("tar", ["x", "-C", root], { input: files });
  const dir = path.join(root, "app");
  symlinkSync(path.join(appDir, "node_modules"), path.join(dir, "node_modules"));
  build(dir);
  return dir;
}

function build(dir) {
  const built = spawnSync("npx", ["vite", "build", "--configLoader", "runner", "--logLevel", "error"], { cwd: dir, stdio: "inherit" });
  if (built.status !== 0) throw new Error(`The build of ${dir} failed.`);
}

async function session(name, app, steps) {
  const page = await startApp({ dir: work, app, args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
  try {
    for (const [step, run] of steps) {
      const from = await page.evaluate("performance.now()");
      const started = Date.now();
      let failure = null;
      await run(page).catch((e) => (failure = e.message));
      if (shots) await page.shot(path.join(shots, `${name}-${step}.png`)).catch(() => {});
      const freezes = (await page.longTasks(freezeMs)).filter((task) => task.at >= from).map((task) => `froze for ${task.ms} ms`);
      const errors = page.errors.splice(0).filter((e) => !expected.some((known) => known.test(e)));
      const wrong = [failure, ...freezes, ...errors].filter(Boolean);
      console.log(`${wrong.length ? "FAIL" : "ok  "} ${name}: ${step} (${Date.now() - started} ms)`);
      for (const problem of wrong) problems.push(`${name}: ${step}: ${problem}`);
      // An open menu or dialog would be in the way of the next part.
      if (failure) await page.press("Escape");
    }
    await page.quit();
  } catch (e) {
    problems.push(`${name}: ${e.message}`);
    page.kill();
  }
}

try {
  if (!process.argv.includes("--no-build") || !existsSync(path.join(appDir, "dist", "index.html"))) build(appDir);
  const from = arg("from");
  await session(from ?? "first day", from ? release(from) : appDir, [
    ["start", async (p) => {
      await p.click("Skip, use MakeWork offline", { timeoutMs: 30_000 });
      await p.click({ css: "input" }, { timeoutMs: 15_000 });
      await p.type("Test place");
      await p.click({ css: "button", text: "Create" });
      await p.click("Add category", { timeoutMs: 15_000 });
      await p.type("Main\n");
    }],
    ...chosen.map((part) => [part.name, async (p) => {
      await p.addChannel(part.type, part.name);
      await part.make(p);
    }]),
  ]);
  await session("opened again", appDir, [
    ["start", (p) => p.waitFor(`document.querySelectorAll(".channel-row").length >= ${chosen.length}`, 30_000)],
    ...chosen.map((part) => [part.name, async (p) => {
      await p.openChannel(part.name);
      await part.check(p);
      await part.again?.(p);
    }]),
  ]);
} catch (e) {
  problems.push(e.message);
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (problems.length) {
  console.error(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}:\n${problems.map((p) => `- ${p.slice(0, 1500)}`).join("\n")}`);
  process.exit(1);
}
console.log("Everything was there again.");
