/**
 * The team's calling sheet (Google Sheets): reading it, and adding people to it.
 *
 * Reading works from the shared link alone (CALL_SHEET_CSV_URL). Writing needs a Google service account that the
 * sheet is shared with as Editor: CALL_SHEET_ID, CALL_SHEET_TAB and GOOGLE_SHEETS_SA (its JSON key, base64). With
 * those set, reading uses the account too, so the sheet no longer has to be open to anyone with the link.
 */

import { createSign } from "node:crypto";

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
    }))
    .filter((r) => r.name || r.phone || r.username);
}

/** Every row as shown on screen, the header first. */
export async function readSheet(): Promise<string[][]> {
  if (sheetWritable()) {
    const { values } = await sheets<{ values?: string[][] }>("GET", `/values/${range("A:Z")}`);
    return values ?? [];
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

/* ---------------------------------------------------------------- writing */

export function sheetWritable(): boolean {
  return !!process.env.CALL_SHEET_ID && !!process.env.GOOGLE_SHEETS_SA;
}

const range = (cells: string) => encodeURIComponent(`'${(process.env.CALL_SHEET_TAB || "Kashmir enquiries").replace(/'/g, "''")}'!${cells}`);

let token: { value: string; until: number } | null = null;

async function accessToken(): Promise<string> {
  if (token && token.until > Date.now()) return token.value;
  const sa = JSON.parse(Buffer.from(process.env.GOOGLE_SHEETS_SA || "", "base64").toString("utf8")) as {
    client_email: string;
    private_key: string;
  };
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claim = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`;
  const signed = `${claim}.${createSign("RSA-SHA256").update(claim).sign(sa.private_key, "base64url")}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signed }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in: ${body.error_description ?? `HTTP ${res.status}`}`);
  token = { value: body.access_token, until: Date.now() + 50 * 60_000 };
  return token.value;
}

async function sheets<T>(method: "GET" | "POST" | "PUT", path: string, body?: object): Promise<T> {
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${process.env.CALL_SHEET_ID}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Google Sheets: ${json.error?.message ?? `HTTP ${res.status}`}`);
  return json;
}

/**
 * Text as a cell. The leading ' makes Sheets keep it as plain text: names and messages come from strangers, and one
 * that starts with = would otherwise run as a formula in the team's sheet. Pure.
 */
export function textCell(s: string): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean ? `'${clean}` : "";
}

/** 0 -> "A", 26 -> "AA". Pure. */
export function columnLetter(i: number): string {
  return (i >= 26 ? columnLetter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
}

/** Adds rows under the last one. Never changes a row that is there. */
export async function appendRows(rows: string[][]): Promise<void> {
  if (!rows.length) return;
  await sheets("POST", `/values/${range("A:Z")}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { values: rows });
}

export async function writeCell(column: number, row: number, value: string): Promise<void> {
  await sheets("PUT", `/values/${range(`${columnLetter(column)}${row}`)}?valueInputOption=USER_ENTERED`, { values: [[value]] });
}
