import type { Result } from "./types.js";
import { fail } from "./types.js";

/** Parse delimited text (RFC 4180 quotes, CRLF, BOM) into string rows. Stops with an error past maxRows.
 * @complexity O(characters) time, O(cells) space.
 */
export function parseDelimited(required: { text: string; delimiter: string; maxRows: number }): Result<string[][]> {
  const { delimiter, maxRows } = required;
  const text = required.text.charCodeAt(0) === 0xfeff ? required.text.slice(1) : required.text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      if (rows.length > maxRows + 1) return fail({ code: "too_many_rows", message: "The file has more than " + maxRows + " rows. Upload a smaller export." });
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  if (rows.length > maxRows + 1) return fail({ code: "too_many_rows", message: "The file has more than " + maxRows + " rows. Upload a smaller export." });
  return { ok: true, value: rows };
}

/** Comma, tab or semicolon: whichever appears most in the header line. */
export function detectDelimiter(required: { text: string; name?: string }): string {
  if (required.name && /\.tsv$/i.test(required.name)) return "\t";
  const header = required.text.slice(0, 4096).split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", "\t", ";"].map(d => ({ d, n: header.split(d).length - 1 }));
  return counts.sort((a, b) => b.n - a.n)[0]!.d;
}
