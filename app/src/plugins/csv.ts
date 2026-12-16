// CSV text to rows of cells and back (RFC 4180: quoted cells may hold separators, quotes and line breaks).

const quoted = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

export const csvText = (rows: string[][]): string => rows.map((row) => row.map(quoted).join(",")).join("\r\n");

function split(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[i++];
      else inQuotes = false;
    } else if (char === '"' && cell === "") inQuotes = true;
    else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) rows.push([...row, cell]);
  return rows;
}

// Office programs in many languages separate cells with semicolons, some with tabs: those count when the text has no
// comma between cells.
export function parseCsv(source: string): string[][] {
  const text = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const commas = split(text, ",");
  if (commas.some((row) => row.length > 1)) return commas;
  for (const separator of [";", "\t"]) {
    const rows = split(text, separator);
    if (rows.length > 1 && rows[0].length > 1 && rows.every((row) => row.length === rows[0].length)) return rows;
  }
  return commas;
}
