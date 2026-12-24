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

const frameSeconds = 0.02;
const shortCaption = 20;

// Subtitles from what a speech model heard, whose parts can be long: cut between sentences and into lines, at the time
// their share of the letters takes of the time somebody speaks, moved to the quietest moment around it.
export function speechCaptions(parts: readonly Caption[], sound: Float32Array, rate: number): Caption[] {
  const size = Math.round(rate * frameSeconds);
  const loudness = Float32Array.from({ length: Math.ceil(sound.length / size) }, (_, i) => {
    const frame = sound.subarray(i * size, (i + 1) * size);
    return Math.sqrt(frame.reduce((sum, v) => sum + v * v, 0) / frame.length);
  });
  return parts.flatMap((part) => {
    const from = Math.max(0, Math.floor(part.start / frameSeconds));
    const to = Math.min(loudness.length, Math.ceil(part.end / frameSeconds));
    const spoken = loudness.subarray(from, to);
    const loud = spoken.reduce((a, b) => Math.max(a, b), 0) / 10;
    const voiced = [...spoken.keys()].filter((i) => spoken[i]! > loud);
    if (!voiced.length) return [part];
    const texts: string[] = [];
    for (const sentence of part.text.match(/.+?(?:[.!?…]+["'”’)\]]*(?=\s|$)|[。！？]+|$)/gs) ?? []) {
      const next = sentence.trim();
      const last = texts.at(-1);
      if (last && last.length < shortCaption && last.length + next.length < 42) texts[texts.length - 1] = `${last} ${next}`;
      else if (next) texts.push(...splitCaption(next, 0, 1).map((c) => c.text));
    }
    const letters = texts.reduce((sum, text) => sum + text.length, 0);
    const near = Math.round(0.6 / frameSeconds);
    const level = (i: number) => { let sum = 0; for (let j = i - 4; j <= i + 4; j++) sum += spoken[j] ?? 0; return sum; };
    const cuts = [voiced[0]!];
    let passed = 0;
    for (const text of texts.slice(0, -1)) {
      passed += text.length;
      const guess = voiced[Math.min(voiced.length - 1, Math.round((passed / letters) * voiced.length))]!;
      let best = Math.max(guess, cuts.at(-1)! + 1);
      for (let i = Math.max(cuts.at(-1)! + near, guess - near); i <= guess + near && i < spoken.length; i++) if (level(i) < level(best)) best = i;
      cuts.push(best);
    }
    cuts.push(voiced.at(-1)! + 1);
    return texts.map((text, i) => ({ text, start: (from + cuts[i]!) * frameSeconds, end: Math.max((from + cuts[i + 1]!) * frameSeconds, (from + cuts[i]! + 1) * frameSeconds) }));
  });
}
