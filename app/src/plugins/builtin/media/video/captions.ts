export interface Caption { start: number; end: number; text: string }

function seconds(value: string) {
  const parts = value.replace(",", ".").split(":").map(Number);
  return parts.reduce((time, part) => time * 60 + part, 0);
}

export function parseCaptions(text: string): Caption[] {
  const cues: Caption[] = [];
  const timing = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})(?:\s|$)/;
  for (const block of text.replace(/\r\n?/g, "\n").trim().split(/\n(?:[ \t]*\n)+/)) {
    const lines = block.trim().split("\n");
    if (/^(WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0]!)) continue;
    const index = lines[0]!.includes("-->") ? 0 : 1;
    const match = timing.exec(lines[index]?.trim() ?? "");
    if (!match) continue;
    const start = seconds(match[1]!), end = seconds(match[2]!);
    const body = lines.slice(index + 1).join("\n").replace(/<\/?[a-z][^>]*>|\{\\[^}]*\}/gi, "")
      .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").trim();
    if (body && start < end) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function timestamp(time: number, separator: string) {
  const ms = Math.max(0, Math.round(time * 1000));
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return [pad(ms / 3600000), pad(ms / 60000 % 60), pad(ms / 1000 % 60)].join(":")
    + separator + String(ms % 1000).padStart(3, "0");
}

function write(captions: readonly Caption[], separator: string) {
  return captions.map(({ start, end, text }, i) => {
    const id = separator === "," ? (i + 1) + "\n" : "";
    // Only WebVTT has escapes; players show them as they are in SRT.
    const body = separator === "," ? text : text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return id + timestamp(start, separator) + " --> " + timestamp(end, separator) + "\n" + body + "\n";
  }).join("\n");
}

export function writeSrt(captions: readonly Caption[]): string {
  return write(captions, ",");
}

export function writeVtt(captions: readonly Caption[]): string {
  return "WEBVTT\n\n" + write(captions, ".");
}

export function splitCaption(text: string, start: number, end: number,
  options: { characters?: number; lines?: number } = {}): Caption[] {
  const width = Math.max(1, Math.floor(options.characters || 42));
  const count = Math.max(1, Math.floor(options.lines || 2));
  const lines: string[] = [];
  let line = "";
  for (const word of text.match(/\S+/g) ?? []) {
    if (line && [...line].length + 1 + [...word].length <= width) {
      line += " " + word;
      continue;
    }
    if (line) lines.push(line);
    const letters = Array.from(word);
    let offset = 0;
    for (; offset + width < letters.length; offset += width) lines.push(letters.slice(offset, offset + width).join(""));
    line = letters.slice(offset).join("");
  }
  if (line) lines.push(line);
  const cues: Caption[] = [];
  const total = lines.reduce((sum, value) => sum + Array.from(value).length, 0);
  let elapsed = 0, time = start;
  for (let i = 0; i < lines.length; i += count) {
    const group = lines.slice(i, i + count);
    for (const value of group) elapsed += Array.from(value).length;
    const next = elapsed === total ? end : start + (end - start) * elapsed / total;
    cues.push({ start: time, end: next, text: group.join("\n") });
    time = next;
  }
  return cues;
}
