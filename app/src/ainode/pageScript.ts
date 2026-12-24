// Runs in every page and frame of the AI Node's browser, in a world of its own that the page can't see into. It tells what
// a picture of the page can't: its title, the cursor, whether typing goes somewhere, and the options of a list, which
// Chromium would open in a window of its own.
export const world = "makework";
export const binding = "makeworkTell";

function inPage() {
  const page = globalThis as unknown as { makeworkTell(text: string): void; makeworkPick(option: number): void; makeworkSelected(): string };
  const tell = (what: object) => page.makeworkTell(JSON.stringify(what));
  const notText = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;
  const takesText = (e: Element | null) =>
    !!e && ((e as HTMLElement).isContentEditable || e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !notText.test(e.type)));
  const under = (e: Event) => e.composedPath()[0] as Element | undefined;
  // The element with the keyboard, also inside a component's shadow.
  const focused = () => {
    let e = document.activeElement;
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    return e;
  };

  const followTitle = () => {
    let title = "";
    const note = () => {
      if (document.title !== title) tell({ title: title = document.title });
    };
    note();
    if (document.head) new MutationObserver(note).observe(document.head, { childList: true, subtree: true, characterData: true });
  };
  if (top === self) {
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", followTitle);
    else followTitle();
  }

  let cursor = "";
  addEventListener("mousemove", (e) => {
    const at = under(e);
    if (!(at instanceof Element)) return;
    const set = getComputedStyle(at).cursor.split(",").pop()!.trim();
    const now = set === "auto" ? (takesText(at) ? "text" : "default") : set;
    if (now !== cursor) tell({ cursor: cursor = now });
  }, { capture: true, passive: true });

  let typing = false;
  const noteTyping = () => {
    const now = takesText(focused());
    if (now !== typing) tell({ typing: typing = now });
  };
  addEventListener("focusin", noteTyping, true);
  addEventListener("focusout", () => setTimeout(noteTyping), true);
  // A phone's keyboard may take the place the field was in.
  addEventListener("resize", () => typing && focused()?.scrollIntoView({ block: "nearest" }));

  let open: HTMLSelectElement | null = null;
  const listAt = (e: Event) => {
    const select = under(e)?.closest?.("select");
    return select && !select.multiple && select.size < 2 && !select.disabled ? select : null;
  };
  const show = (e: Event, select: HTMLSelectElement) => {
    e.preventDefault();
    select.focus();
    open = select;
    tell({ list: { options: [...select.options].map((o) => ({ label: o.label || o.text, off: o.disabled || o.hidden })), picked: select.selectedIndex } });
  };
  addEventListener("mousedown", (e) => {
    const select = e.button === 0 && listAt(e);
    if (select) show(e, select);
  }, true);
  addEventListener("keydown", (e) => {
    const select = (e.key === " " || (e.altKey && /^Arrow(Up|Down)$/.test(e.key))) && listAt(e);
    if (select) show(e, select);
  }, true);
  page.makeworkPick = (option) => {
    if (!open || open.selectedIndex === option) return;
    open.selectedIndex = option;
    for (const type of ["input", "change"]) open.dispatchEvent(new Event(type, { bubbles: true }));
  };

  page.makeworkSelected = () => {
    const field = focused();
    if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type !== "password" && field.selectionStart !== null))
      return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
    return String(getSelection() ?? "");
  };

  // A blinking caret would be a new picture each time.
  const still = new CSSStyleSheet();
  still.replaceSync("* { caret-animation: manual }");
  document.adoptedStyleSheets.push(still);
}

export const pageScript = `(${inPage.toString()})()`;
