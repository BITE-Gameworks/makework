// A small burst of colored bits where something was just finished, with the theme's sound for it.
import type { SoundName } from "../theme/schema";

const bits = 22;
const flightMs = 900;
const colors = ["--mw-accent", "--mw-success", "--mw-warning", "--mw-text"];

export function flourish(play: (name: SoundName) => void, from: Element | null = document.activeElement) {
  play("finish");
  const moves = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mw-duration")) > 0;
  if (!moves || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const box = from && from !== document.body ? from.getBoundingClientRect() : null;
  const [x, y] = box?.width ? [box.left + box.width / 2, box.top + box.height / 2] : [innerWidth / 2, innerHeight / 2];
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: "fixed", left: `${x}px`, top: `${y}px`, zIndex: "9999", pointerEvents: "none" });
  for (let i = 0; i < bits; i++) {
    const bit = document.createElement("span");
    const size = 4 + Math.random() * 5;
    Object.assign(bit.style, { position: "absolute", width: `${size}px`, height: `${size}px`, background: `var(${colors[i % colors.length]})`, borderRadius: i % 3 ? "1px" : "50%" });
    layer.append(bit);
    const angle = (i / bits) * Math.PI * 2 + Math.random() * 0.4;
    const reach = 50 + Math.random() * 90;
    const [dx, dy] = [Math.cos(angle) * reach, Math.sin(angle) * reach - 30];
    bit.animate([
      { transform: "translate(-50%, -50%) scale(0.4)", opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) rotate(${Math.random() * 270}deg) scale(1)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx * 1.15}px, ${dy + 50}px) rotate(${Math.random() * 540}deg) scale(0.6)`, opacity: 0 },
    ], { duration: flightMs, easing: "cubic-bezier(0.15, 0.7, 0.4, 1)", fill: "forwards" });
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), flightMs);
}
