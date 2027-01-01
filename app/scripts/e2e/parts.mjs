// What run.mjs does in each kind of channel: `make` once, `check` after the app was opened again, `again` one more
// change there, since an update has to leave old data writable too. `type` is how the new channel dialog starts its name.
async function sees(p, ...texts) {
  for (const text of texts)
    await p.waitFor(`(document.querySelector(".kept-view:not(.hidden)")?.innerText ?? "").includes(${JSON.stringify(text)})`, 6000)
      .catch(() => { throw new Error(`"${text}" isn't there`); });
}
const cell = (row, col) => ({ css: `.mw-sheets-cell[data-row="${row}"][data-col="${col}"]` });
const say = async (p, text) => {
  await p.click({ css: "[role=textbox]", starts: "Message " });
  await p.type(`${text}\n`);
  await sees(p, text);
};
const addTask = async (p, title) => {
  await p.click({ css: "button", text: "Add to To do" });
  await p.type(`${title}\n`);
  await sees(p, title);
  await p.press("Escape");
};
const bookmark = async (p, text) => {
  await p.click({ css: "input,textarea", has: "Add a link or a note" });
  await p.type(`${text}\n`);
  await sees(p, text);
};
const addObject = async (p, name) => {
  await p.click({ css: "input", has: "New Enemy" });
  await p.type(`${name}\n`);
  await sees(p, name);
};

export const parts = [
  {
    name: "talk", type: "Text chat",
    make: async (p) => { await say(p, "Hello from the first day"); await say(p, "And a second message"); },
    check: (p) => sees(p, "Hello from the first day", "And a second message"),
    again: (p) => say(p, "Still here"),
  },
  {
    name: "board", type: "Tasks",
    make: async (p) => { await addTask(p, "Buy milk"); await addTask(p, "Water plants"); },
    check: (p) => sees(p, "Buy milk", "Water plants"),
    again: (p) => addTask(p, "Added after opening again"),
  },
  {
    name: "pages", type: "Write",
    async make(p) {
      await p.click("Add the first page");
      await p.type("Handbook\n");
      await p.click({ css: "button", text: "Edit page" });
      await p.sleep(500);
      await p.type("The first chapter");
      await p.click({ css: "button", text: "Preview" });
      await sees(p, "Handbook", "The first chapter");
    },
    check: (p) => sees(p, "Handbook", "The first chapter"),
  },
  {
    name: "table", type: "Sheets",
    async make(p) {
      await p.click(cell(0, 0));
      await p.type("12\n30\n=A1+A2\n");
      await sees(p, "42");
    },
    check: (p) => sees(p, "12", "30", "42"),
    async again(p) {
      await p.click(cell(0, 0));
      await p.type("70\n");
      await sees(p, "100");
    },
  },
  {
    name: "folder", type: "Files",
    async make(p) {
      await p.click({ css: "button", text: "New" });
      await p.click({ css: "button,[role=menuitem]", text: "New folder" });
      await p.sleep(300);
      await p.type("Invoices\n");
      await sees(p, "Invoices");
    },
    check: (p) => sees(p, "Invoices"),
  },
  {
    name: "marks", type: "Bookmarks",
    make: (p) => bookmark(p, "Remember the umbrella"),
    check: (p) => sees(p, "Remember the umbrella"),
    again: (p) => bookmark(p, "And the coat"),
  },
  {
    name: "chart", type: "Diagrams",
    async make(p) {
      await p.click({ css: "button", starts: "Rectangle" });
      await p.waitFor(`document.querySelector(".kept-view:not(.hidden)").innerText.includes("128")`, 5000);
      await p.click({ css: "button", starts: "Rounded rectangle" });
    },
    // The shapes' names, apart from those on the buttons that add them.
    check: (p) => p.waitFor(`["Rectangle", "Roundedrectangle"].every((name) => [...document.querySelectorAll(".kept-view:not(.hidden) *")]
      .some((e) => !e.closest("button") && e.textContent.replace(/\\s/g, "") === name))`, 6000),
  },
  {
    name: "program", type: "Code",
    async make(p) {
      await p.click("New file");
      await p.type("hello.txt\n");
      await p.sleep(1500);
      await p.click({ css: ".monaco-editor" }, { timeoutMs: 20_000 });
      await p.type("a line of code");
      await p.sleep(1500);
    },
    async check(p) {
      await p.click("hello.txt");
      await p.waitFor(`(document.querySelector(".kept-view:not(.hidden) .monaco-editor .view-lines")?.innerText ?? "").replace(/\\u00a0/g, " ").includes("a line of code")`, 20_000);
    },
    // An error's box stays open for a mouse that goes into it, up to its quick fixes.
    async again(p) {
      await p.click({ css: "button", text: "New file" });
      await p.type("broken.ts\n");
      await p.sleep(1500);
      await p.click({ css: ".kept-view:not(.hidden) .monaco-editor" }, { timeoutMs: 20_000 });
      await p.type("\n\n\n\n\n\nmissing(1);");
      await p.waitFor(`!!document.querySelector(".kept-view:not(.hidden) .squiggly-error")`, 20_000);
      const fix = { css: ".monaco-hover .action", starts: "Quick Fix" };
      await p.hover({ css: ".view-line span", text: "missing" }, `[...document.querySelectorAll("${fix.css}")].some((e) => e.textContent.trim().startsWith("${fix.starts}"))`, fix);
      await p.click(fix, { timeoutMs: 2000 });
      await p.waitFor(`document.querySelector(".action-widget")?.innerText.includes("Add missing function declaration")`, 5000);
      await p.press("Escape");
    },
  },
  {
    name: "things", type: "Objects",
    async make(p) {
      await p.click({ css: "input", has: "New type name" });
      await p.type("Enemy\n");
      await addObject(p, "Goblin");
    },
    check: (p) => sees(p, "Enemy", "Goblin"),
  },
];
