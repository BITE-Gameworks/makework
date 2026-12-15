import { onCleanup, onMount } from "solid-js";
import "./Tooltip.css";

export default function Tooltip() {
  let tip!: HTMLDivElement;
  onMount(() => {
    let timer: ReturnType<typeof setTimeout>;
    let anchor: Element | null = null;
    let restore: (() => void) | undefined;
    const hide = () => {
      clearTimeout(timer);
      if (tip.matches(":popover-open")) tip.hidePopover();
    };
    const leave = () => {
      hide();
      restore?.();
      restore = undefined;
      anchor = null;
    };
    const hover = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons) return leave();
      for (const node of event.composedPath()) {
        if (!(node instanceof Element)) continue;
        if (anchor === node) return;
        const svg = node instanceof SVGElement ? node.querySelector(":scope > title") : null;
        if (!svg && !node.hasAttribute("title")) continue;
        leave();
        const read = () => svg ? svg.textContent : node.getAttribute("title");
        const write = (value: string) => {
          if (svg) svg.textContent = value;
          else node.setAttribute("title", value);
        };
        let text = read();
        if (!text) return;
        anchor = node;
        // Suppress the browser tooltip only while hovered. Reactive titles can change under a stationary pointer.
        node.setAttribute("data-mw-title", text);
        write("");
        const observer = new MutationObserver(() => {
          const next = read();
          text = next;
          if (!next) {
            node.removeAttribute("data-mw-title");
            return hide();
          }
          node.setAttribute("data-mw-title", next);
          observer.disconnect();
          write("");
          watch();
          tip.textContent = next;
          if (tip.matches(":popover-open")) place();
        });
        const watch = () => observer.observe(svg ?? node, svg
          ? { childList: true, characterData: true, subtree: true }
          : { attributeFilter: ["title"] });
        const place = () => {
          const box = node.getBoundingClientRect();
          const gap = parseFloat(getComputedStyle(tip).paddingTop);
          const left = box.left + box.width / 2 - tip.offsetWidth / 2;
          const maxLeft = document.documentElement.clientWidth - tip.offsetWidth - gap;
          const below = box.bottom + gap;
          const top = below + tip.offsetHeight < innerHeight ? below : box.top - gap - tip.offsetHeight;
          tip.style.left = Math.max(gap, Math.min(left, maxLeft)) + "px";
          tip.style.top = Math.max(gap, Math.min(top, innerHeight - tip.offsetHeight - gap)) + "px";
        };
        watch();
        restore = () => {
          observer.disconnect();
          node.removeAttribute("data-mw-title");
          if (read() === "" && text) write(text);
        };
        timer = setTimeout(() => {
          if (!node.isConnected || !node.getClientRects().length) return leave();
          tip.textContent = text;
          tip.showPopover();
          place();
        }, 400);
        return;
      }
      leave();
    };
    const out = (e: PointerEvent) => {
      if (!(e.relatedTarget instanceof Node) || !anchor?.contains(e.relatedTarget)) leave();
    };
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener("pointerover", hover, options);
    document.addEventListener("pointerout", out, options);
    document.addEventListener("pointerdown", hide, options);
    document.addEventListener("scroll", hide, options);
    window.addEventListener("keydown", hide, options);
    window.addEventListener("resize", leave, options);
    window.addEventListener("blur", leave, options);
    onCleanup(() => {
      events.abort();
      leave();
    });
  });
  return <div ref={tip} popover="manual" role="tooltip" class="mw-tooltip mw-box mw-fade-in" />;
}
