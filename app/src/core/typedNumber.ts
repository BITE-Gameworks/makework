const seconds: Record<string, number> = { ms: 0.001, s: 1 };
const units: Record<string, string> = { deg: "°", seconds: "s" };

// A number as people type it in a field: with a unit, a decimal comma, or as a sum such as 1920/2+10. Null when it isn't one.
// `unit` is what the field counts in: times are converted to it, and other units than its own aren't taken.
export function typedNumber(text: string, unit = ""): number | null {
  const own = units[unit.toLowerCase()] ?? unit.toLowerCase();
  const inOwn = (all: string, amount: string, typed: string) => {
    const name = units[typed.toLowerCase()] ?? typed.toLowerCase();
    if (name === own || (!own && !seconds[name])) return amount;
    return seconds[name] && seconds[own] ? String(Number((Number(amount) * seconds[name] / seconds[own]).toPrecision(12))) : all;
  };
  const source = text
    // 1,920 has a thousands separator, 1,5 and 0,125 a decimal comma.
    .replace(/(?<![\d.,])[1-9]\d{0,2}(?:,\d{3})+(?![\d,])/g, (all) => all.replaceAll(",", "")).replaceAll(",", ".")
    .replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-")
    .replace(/(\d+\.?\d*|\.\d+)\s*(px|deg|dB|bpm|ms|Hz|st|s|x|%|°)(?![a-z\d.])/gi, inOwn);
  const tokens = source.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[-+*/()]|\S/gi) ?? [];
  let at = 0;
  const value = (): number => {
    const token = tokens[at++];
    if (token === "-") return -value();
    if (token === "+") return value();
    if (token === "(") {
      const inner = sum();
      return tokens[at++] === ")" ? inner : NaN;
    }
    return token === undefined ? NaN : Number(token);
  };
  const product = (): number => {
    let result = value();
    while (tokens[at] === "*" || tokens[at] === "/") result = tokens[at++] === "*" ? result * value() : result / value();
    return result;
  };
  const sum = (): number => {
    let result = product();
    while (tokens[at] === "+" || tokens[at] === "-") result = tokens[at++] === "+" ? result + product() : result - product();
    return result;
  };
  const result = sum();
  return at === tokens.length && Number.isFinite(result) ? result : null;
}
