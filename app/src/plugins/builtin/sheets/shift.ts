// A formula's cell references after rows or columns of a sheet were inserted or deleted: references past the change
// move, references into deleted cells become #REF!. `sheetNames` maps the workbook's sheet names (lowercase) to ids.
export function shiftReferences(formula: string, formulaSheet: number, targetSheet: number, sheetNames: Map<string, number>,
  axis: "row" | "col", at: number, count: number, deleting: boolean): string {
  if (!formula.startsWith("=")) return formula;
  const columnIndex = (label: string) => [...label].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0) - 1;
  const ref = (columnAbs: string, column: string, rowAbs: string, row: string) => {
    const original = Number(axis === "row" ? row : columnIndex(column)) - (axis === "row" ? 1 : 0);
    if (deleting && original >= at && original < at + count) return "#REF!";
    const next = deleting && original >= at + count ? original - count : !deleting && original >= at ? original + count : original;
    if (axis === "row") return `${columnAbs}${column}${rowAbs}${next + 1}`;
    let n = next + 1;
    let label = "";
    while (n > 0) { label = String.fromCodePoint(65 + (n - 1) % 26) + label; n = Math.floor((n - 1) / 26); }
    return `${columnAbs}${label}${rowAbs}${row}`;
  };
  const rangeRef = (first: RegExpExecArray, second: RegExpExecArray) => {
    const start = Number(axis === "row" ? first[4] : columnIndex(first[2]));
    const end = Number(axis === "row" ? second[4] : columnIndex(second[2]));
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    let nextLow = low;
    let nextHigh = high;
    if (deleting) {
      const startAt = at + (axis === "row" ? 1 : 0);
      if (high < startAt) { /* unchanged */ }
      else if (low >= startAt + count) { nextLow -= count; nextHigh -= count; }
      else if (low >= startAt && high < startAt + count) return "#REF!";
      else {
        if (low >= startAt) nextLow = startAt;
        if (high >= startAt + count) nextHigh = high - count;
        else nextHigh = startAt - 1;
        if (nextHigh < nextLow) return "#REF!";
      }
    } else if (low >= at + (axis === "row" ? 1 : 0)) {
      nextLow += count;
      nextHigh += count;
    } else if (high >= at + (axis === "row" ? 1 : 0)) {
      nextHigh += count;
    }
    const firstNext = start <= end ? nextLow : nextHigh;
    const secondNext = start <= end ? nextHigh : nextLow;
    const make = (match: RegExpExecArray, value: number) => axis === "row"
      ? `${match[1]}${match[2]}${match[3]}${value}`
      : `${match[1]}${columnName(value)}${match[3]}${match[4]}`;
    const columnName = (col: number) => {
      let n = col + 1;
      let label = "";
      while (n > 0) { label = String.fromCodePoint(65 + (n - 1) % 26) + label; n = Math.floor((n - 1) / 26); }
      return label;
    };
    return `${make(first, firstNext)}:${make(second, secondNext)}`;
  };
  const adjustedReference = (match: RegExpExecArray, applies: boolean) =>
    applies ? ref(match[1], match[2].toUpperCase(), match[3], match[4]) : match[0];
  let output = "";
  for (let i = 0; i < formula.length;) {
    if (formula[i] === '"') {
      const start = i++;
      while (i < formula.length) {
        if (formula[i++] === '"' && formula[i] !== '"') break;
        if (formula[i - 1] === '"' && formula[i] === '"') i++;
      }
      output += formula.slice(start, i);
      continue;
    }
    if (formula[i] === "'") {
      const start = i++;
      let name = "";
      while (i < formula.length) {
        if (formula[i] !== "'") { name += formula[i++]; continue; }
        i++;
        if (formula[i] === "'") { name += "'"; i++; continue; }
        break;
      }
      const quoted = formula.slice(start, i);
      output += quoted;
      if (formula[i] === "!") {
        output += formula[i++];
        const match = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i));
        if (match) {
          const applies = sheetNames.get(name.toLowerCase()) === targetSheet;
          const tail = /^:(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i + match[0].length));
          if (applies && tail) output += rangeRef(match, tail);
          else output += adjustedReference(match, applies);
          i += match[0].length + (applies && tail ? tail[0].length : 0);
        }
      }
      continue;
    }
    const named = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(formula.slice(i));
    if (named) {
      output += named[0];
      i += named[0].length;
      const match = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i));
      if (match) {
        const applies = sheetNames.get(named[1].toLowerCase()) === targetSheet;
        const tail = /^:(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i + match[0].length));
        if (applies && tail) output += rangeRef(match, tail);
        else output += adjustedReference(match, applies);
        i += match[0].length + (applies && tail ? tail[0].length : 0);
      }
      continue;
    }
    const match = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i));
    const previous = formula[i - 1] ?? "";
    if (match && !/[A-Za-z0-9_.]/.test(previous)) {
      const applies = formulaSheet === targetSheet;
      const tail = /^:(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)/i.exec(formula.slice(i + match[0].length));
      if (applies && tail) output += rangeRef(match, tail);
      else output += adjustedReference(match, applies);
      i += match[0].length + (applies && tail ? tail[0].length : 0);
      continue;
    }
    output += formula[i++];
  }
  return output;
}

// A formula after sheets got other names. `renamed` maps the old names (lowercase) to the new ones.
export function renameReferences(formula: string, renamed: Map<string, string>): string {
  if (!formula.startsWith("=")) return formula;
  return formula.replace(/"(?:[^"]|"")*"|'((?:[^']|'')*)'!|(?<![\w.$'])([A-Za-z_][\w.]*)!/g, (all: string, quoted?: string, plain?: string) => {
    const name = renamed.get((quoted?.replaceAll("''", "'") ?? plain ?? "").toLowerCase());
    if (name === undefined) return all;
    // A name that could be read as a cell needs quotes too.
    const bare = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name);
    return bare ? `${name}!` : `'${name.replaceAll("'", "''")}'!`;
  });
}
