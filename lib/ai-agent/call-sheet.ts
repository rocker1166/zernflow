/**
 * The team's calling sheet (Google Sheets): reading it, and adding people to it.
 *
 * Both go through a small script that lives inside the sheet (integrations/call-sheet.gs) and can reach only that
 * sheet: CALL_SHEET_URL is its address, CALL_SHEET_KEY the key it asks for. Without them, reading alone still works
 * from the shared link (CALL_SHEET_CSV_URL).
 */

const DAY_MS = 24 * 3600_000;
const IST_MS = 5.5 * 3600_000;

/** The India date of a moment, "2026-12-22". */
export function istDay(at: number | string): string {
  return new Date(new Date(at).getTime() + IST_MS).toISOString().slice(0, 10);
}

/** The last ten digits, which is how numbers are compared; "" when there are fewer. */
export function lastTen(s: string | null | undefined): string {
  const d = (s ?? "").replace(/\.0$/, "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

/* ---------------------------------------------------------------- reading */

export interface CallRow {
  /** Its row number in the sheet. */
  row: number;
  name: string;
  username: string;
  phone: string;
  /** The number cell has something in it, even if it is not a number we can read. */
  phoneFilled: boolean;
  response: string;
  /** India dates they were called on, oldest first. */
  callDays: string[];
  /** 0 to 1 as the caller judged it; null when not judged yet. */
  probability: number | null;
  next: string;
  /** The Status column; "" on a sheet without one. */
  status: string;
}

/** Splits CSV text, with quoted cells that hold commas and line breaks. Pure. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (c !== "\r") cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "19th Dec | 21st Dec" -> dates. The sheet has no year: a date over a month ahead belongs to last year. Pure. */
export function callDaysOf(text: string, now: number): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(\d{1,2})(?:st|nd|rd|th)?\s*([a-z]{3})[a-z]*/gi)) {
    const month = MONTHS.indexOf(m[2].toLowerCase());
    if (month < 0) continue;
    const year = Number(istDay(now).slice(0, 4));
    let at = Date.UTC(year, month, Number(m[1]));
    if (at > now + 31 * DAY_MS) at = Date.UTC(year - 1, month, Number(m[1]));
    out.add(new Date(at).toISOString().slice(0, 10));
  }
  return [...out].sort();
}

function probabilityOf(text: string): number | null {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*(%?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] || n > 1 ? n / 100 : n;
}

/** Where a column is, by its name: a moved column is fine, a renamed one is an error and not a zero. Pure. */
export function columnOf(head: string[], name: string): number {
  const i = head.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  if (i < 0) throw new Error(`the "${name}" column is missing`);
  return i;
}

export function callsOf(rows: string[][], now: number): CallRow[] {
  const [head = [], ...body] = rows;
  const c = {
    name: columnOf(head, "Name"),
    link: columnOf(head, "Instagram link"),
    phone: columnOf(head, "Number given"),
    response: columnOf(head, "Response"),
    days: columnOf(head, "Call Date"),
    probability: columnOf(head, "Probability"),
    next: columnOf(head, "Next Step"),
    status: head.findIndex((h) => h.trim().toLowerCase() === "status"),
  };
  return body
    .map((r, i) => ({
      row: i + 2,
      name: (r[c.name] ?? "").trim(),
      username: (r[c.link] ?? "").match(/instagram\.com\/([^/?\s]+)/i)?.[1].toLowerCase() ?? "",
      phone: lastTen(r[c.phone]),
      phoneFilled: !!(r[c.phone] ?? "").trim(),
      response: (r[c.response] ?? "").trim(),
      callDays: callDaysOf(r[c.days] ?? "", now),
      probability: probabilityOf(r[c.probability] ?? ""),
      next: (r[c.next] ?? "").trim(),
      status: (c.status >= 0 ? (r[c.status] ?? "") : "").trim(),
    }))
    .filter((r) => r.name || r.phone || r.username);
}

/** Every row as shown on screen, the header first. */
export async function readSheet(): Promise<string[][]> {
  if (sheetWritable()) {
    return (await script<{ rows: string[][] }>({ op: "read" })).rows;
  }
  const url = process.env.CALL_SHEET_CSV_URL;
  if (!url) throw new Error("no calling sheet is set");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // A sheet that is no longer shared answers 200 with Google's sign-in page.
  if (!/text\/csv/i.test(res.headers.get("content-type") ?? "")) throw new Error("the sheet is not shared by link any more");
  return parseCsv(await res.text());
}

export function sheetReadable(): boolean {
  return !!process.env.CALL_SHEET_CSV_URL || sheetWritable();
}

/* ---------------------------------------------------------------- the script in the sheet */

export function sheetWritable(): boolean {
  return !!process.env.CALL_SHEET_URL && !!process.env.CALL_SHEET_KEY;
}

async function script<T>(ask: object): Promise<T> {
  const res = await fetch(process.env.CALL_SHEET_URL!, {
    method: "POST",
    // The key goes in the body: Apps Script does not pass headers on, and an address ends up in logs.
    body: JSON.stringify({ ...ask, key: process.env.CALL_SHEET_KEY }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let body: T & { ok?: boolean; error?: string };
  try {
    body = JSON.parse(text);
  } catch {
    // Google answers with a web page when the script is off, or its owner lost access to the sheet.
    throw new Error(`the script in the sheet did not answer (HTTP ${res.status})`);
  }
  if (!body.ok) throw new Error(body.error || "the script in the sheet failed");
  return body;
}

/** Values by column name. Columns the sheet does not have are skipped by the script. */
export type SheetValues = Record<string, string>;

export interface SheetFill {
  username: string;
  phone: string;
  values: SheetValues;
}

/**
 * Adds people under the last row and fills cells that are still empty. The script looks everybody up again first, so
 * a person the team added a moment ago is not added twice, and a cell with something in it is never changed.
 */
export async function applyToSheet(add: SheetValues[], fill: SheetFill[]): Promise<{ added: number; filled: number }> {
  return add.length || fill.length ? script({ op: "apply", add, fill }) : { added: 0, filled: 0 };
}
