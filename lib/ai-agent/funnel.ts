/**
 * The daily "ads to booking" picture for Slack: ad spend (Zernio), people who wrote (ZernFlow), calls (the team's
 * Google Sheet) and seats booked (Kaafila API). Plain code: every number is counted, none comes from a model.
 *
 * Each source can fail on its own. A failed one says so in the report; it never shows as zero.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { kaafilaApiUrl } from "./trip-facts";
import { loadKnowledge } from "./knowledge";
import { chatLink, esc } from "./slack";

type Db = SupabaseClient<Database>;

const DAY_MS = 24 * 3600_000;
const IST_MS = 5.5 * 3600_000;
/** Someone who left a number longer ago than this is no longer chased in the report. */
const CHASE_DAYS = 14;

/** Tags of people who are not travellers asking about a trip. */
const NOT_A_LEAD = new Set(["Creator", "Trip captain", "Agency", "Selling to us", "We messaged first"]);
const SAID_NO = new Set(["Not interested", "Opted out"]);

/** The India date of a moment, "2026-12-22". */
export function istDay(at: number | string): string {
  return new Date(new Date(at).getTime() + IST_MS).toISOString().slice(0, 10);
}

const lastTen = (s: string | null | undefined): string => {
  const d = (s ?? "").replace(/\.0$/, "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
};

/* ---------------------------------------------------------------- the calling sheet */

export interface CallRow {
  row: number;
  name: string;
  username: string;
  phone: string;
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

/** Reads the sheet by its column names, so a moved column is fine and a renamed one is an error, not a zero. Pure. */
export function parseCalls(csv: string, now: number): CallRow[] {
  const [head = [], ...body] = parseCsv(csv);
  const names = head.map((h) => h.trim().toLowerCase());
  const col = (name: string) => {
    const i = names.indexOf(name.toLowerCase());
    if (i < 0) throw new Error(`the "${name}" column is missing`);
    return i;
  };
  const c = {
    name: col("Name"),
    link: col("Instagram link"),
    phone: col("Number given"),
    response: col("Response"),
    days: col("Call Date"),
    probability: col("Probability"),
    next: col("Next Step"),
  };
  return body
    .map((r, i) => ({
      row: i + 2,
      name: (r[c.name] ?? "").trim(),
      username: (r[c.link] ?? "").match(/instagram\.com\/([^/?\s]+)/i)?.[1].toLowerCase() ?? "",
      phone: lastTen(r[c.phone]),
      response: (r[c.response] ?? "").trim(),
      callDays: callDaysOf(r[c.days] ?? "", now),
      probability: probabilityOf(r[c.probability] ?? ""),
      next: (r[c.next] ?? "").trim(),
    }))
    .filter((r) => r.name || r.phone);
}

async function fetchCalls(now: number): Promise<CallRow[]> {
  const url = process.env.CALL_SHEET_CSV_URL;
  if (!url) throw new Error("CALL_SHEET_CSV_URL is not set");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // A sheet that is no longer shared answers 200 with Google's sign-in page.
  if (!/text\/csv/i.test(res.headers.get("content-type") ?? "")) throw new Error("the sheet is not shared by link any more");
  return parseCalls(await res.text(), now);
}

/* ---------------------------------------------------------------- people who wrote */

export interface Person {
  conversationId: string;
  name: string;
  platform: string;
  username: string;
  phone: string;
  day: string;
  fromAd: boolean;
  saidNo: boolean;
}

export interface ChatRow {
  id: string;
  platform: string;
  created_at: string;
  ad_id: string | null;
  shared_phone: string | null;
  contacts: {
    display_name: string | null;
    contact_channels: { platform_sender_id: string; platform_username: string | null }[];
    contact_tags: { tags: { name: string } | null }[];
  } | null;
}

/**
 * Travellers among these chats, each once. Instagram gives some chats a second row with no account attached to it;
 * those are copies of a person already in the list, so they are left out. Pure.
 */
export function peopleOf(rows: ChatRow[]): Person[] {
  const out = new Map<string, Person>();
  for (const r of rows) {
    const account = r.contacts?.contact_channels[0];
    if (!account) continue;
    const tags = (r.contacts?.contact_tags ?? []).map((t) => t.tags?.name ?? "");
    if (tags.some((t) => NOT_A_LEAD.has(t))) continue;
    const key = `${r.platform}:${account.platform_sender_id}`;
    if (out.has(key)) continue;
    out.set(key, {
      conversationId: r.id,
      name: r.contacts?.display_name?.trim() || account.platform_username || "Someone",
      platform: r.platform,
      username: (account.platform_username ?? "").toLowerCase(),
      phone: lastTen(r.shared_phone) || (r.platform === "whatsapp" ? lastTen(account.platform_sender_id) : ""),
      day: istDay(r.created_at),
      fromAd: !!r.ad_id,
      saidNo: tags.some((t) => SAID_NO.has(t)),
    });
  }
  return [...out.values()];
}

async function fetchPeople(db: Db, workspaceId: string, now: number): Promise<Person[]> {
  const since = new Date(now - (CHASE_DAYS + 1) * DAY_MS).toISOString();
  const rows: ChatRow[] = [];
  // PostgREST gives at most 1000 rows a call.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("conversations")
      .select(
        "id, platform, created_at, ad_id, shared_phone, contacts(display_name, contact_channels(platform_sender_id, platform_username), contact_tags(tags(name)))"
      )
      .eq("workspace_id", workspaceId)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as ChatRow[]));
    if ((data ?? []).length < 1000) return peopleOf(rows);
  }
}

/* ---------------------------------------------------------------- ads and seats */

export interface AdDay {
  day: string;
  spend: number;
  /** Chats Meta counts as started from the ads; null when Zernio does not pass that number on. */
  chats: number | null;
}

const CHAT_STARTED = "onsite_conversion.messaging_conversation_started_7d";

export function adDaysOf(rows: { date: string; spend?: number; actions?: Record<string, number> }[]): AdDay[] {
  return rows.map((r) => ({ day: r.date.slice(0, 10), spend: r.spend ?? 0, chats: r.actions?.[CHAT_STARTED] ?? null }));
}

async function zernio<T>(key: string, path: string): Promise<T> {
  const res = await fetch(`https://zernio.com/api/v1${path}`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error?.slice(0, 160) || `HTTP ${res.status}`);
  return body;
}

/** Null when no ad account is connected in Zernio. */
async function fetchAds(db: Db, workspaceId: string, fromDay: string, toDay: string): Promise<AdDay[] | null> {
  const { data: ws } = await db.from("workspaces").select("late_api_key_encrypted").eq("id", workspaceId).single();
  if (!ws?.late_api_key_encrypted) throw new Error("no Zernio key");
  const key = ws.late_api_key_encrypted;
  const { accounts } = await zernio<{ accounts: { _id: string; platform: string }[] }>(key, "/accounts");
  const ads = accounts.find((a) => a.platform === "metaads");
  if (!ads) return null;
  const q = new URLSearchParams({ accountId: ads._id, fromDate: fromDay, toDate: toDay });
  if (process.env.META_AD_ACCOUNT_ID) q.set("adAccountId", process.env.META_AD_ACCOUNT_ID);
  const { rows } = await zernio<{ rows: Parameters<typeof adDaysOf>[0] }>(key, `/ads/timeline?${q}`);
  return adDaysOf(rows);
}

export interface Seats {
  trip: string;
  confirmed: number;
  held: number;
  total: number;
}

/** Read fresh, not through the 5-minute trip cache: this is the result line of the report. */
async function fetchSeats(): Promise<Seats> {
  const kb = await loadKnowledge();
  const trip = kb.trips.get(kb.routing.default ?? "");
  if (!trip?.slug) throw new Error("no default trip in the knowledge base");
  const res = await fetch(`${kaafilaApiUrl()}/v1/trips/${encodeURIComponent(trip.slug)}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, unknown> & { data?: Record<string, unknown> };
  const t = body.data ?? body;
  if (typeof t.seatsConfirmed !== "number" || typeof t.groupMax !== "number") throw new Error("the trip has no seat numbers");
  return { trip: trip.name ?? trip.slug, confirmed: t.seatsConfirmed, held: Number(t.seatsHeld ?? 0), total: t.groupMax };
}

/* ---------------------------------------------------------------- the picture */

/** A value, or why it could not be read. */
export type Source<T> = { ok: true; value: T } | { ok: false; error: string };

export interface FunnelInput {
  now: number;
  people: Source<Person[]>;
  calls: Source<CallRow[]>;
  ads: Source<AdDay[] | null>;
  seats: Source<Seats>;
}

type Verdict = "interested" | "no" | "open";
const verdict = (c: CallRow): Verdict => (c.probability === null ? "open" : c.probability > 0 ? "interested" : "no");

export interface ToCall {
  name: string;
  phone: string;
  day: string | null;
  /** What the sheet lacks: the person, or only the number they left. Empty when both are there. */
  gap: "" | "not on the sheet" | "number not on the sheet";
  conversationId: string | null;
}

/** People with a number whom nobody has called: missing from the sheet, or on it with no call date. Newest first. Pure. */
export function notCalled(people: Person[], calls: CallRow[], now: number): ToCall[] {
  const oldest = istDay(now - CHASE_DAYS * DAY_MS);
  const find = (p: Person) => calls.find((c) => (p.phone && c.phone === p.phone) || (p.username && c.username === p.username));
  const out: ToCall[] = [];
  const listed = new Set<string>();
  for (const p of people) {
    if (!p.phone || p.saidNo || p.day < oldest || listed.has(p.phone)) continue;
    const row = find(p);
    if (row && (row.callDays.length || verdict(row) === "no")) continue;
    listed.add(p.phone);
    out.push({ name: p.name, phone: p.phone, day: p.day, gap: !row ? "not on the sheet" : row.phone ? "" : "number not on the sheet", conversationId: p.conversationId });
  }
  const known = new Set(people.map((p) => p.phone));
  for (const c of calls) {
    if (!c.phone || c.callDays.length || listed.has(c.phone) || known.has(c.phone)) continue;
    listed.add(c.phone);
    out.push({ name: c.name, phone: c.phone, day: null, gap: "", conversationId: null });
  }
  return out.sort((a, b) => (b.day ?? "").localeCompare(a.day ?? ""));
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const lastNote = (s: string) => s.split(/\n+/).map((l) => l.trim()).filter(Boolean).pop() ?? "";
const MAX_LIST = 12;

function list<T>(items: T[], line: (t: T) => string): string[] {
  const out = items.slice(0, MAX_LIST).map(line);
  if (items.length > MAX_LIST) out.push(`• and ${items.length - MAX_LIST} more`);
  return out;
}

/** Pure: the Slack message. */
export function renderFunnel(input: FunnelInput): string {
  const { now, people, calls, ads, seats } = input;
  const today = istDay(now);
  const weekStart = istDay(now - 6 * DAY_MS);
  const cells = (count: (from: string) => string | number): [string, string] => [String(count(today)), String(count(weekStart))];
  const table: [string, string, string][] = [];
  const problems: string[] = [];

  if (!ads.ok) problems.push(`Ad spend could not be read: ${ads.error}`);
  else if (!ads.value) problems.push("Ad spend is missing: Meta Ads is not connected in Zernio.");
  else {
    const rows = ads.value;
    const since = (from: string) => rows.filter((r) => r.day >= from && r.day <= today);
    const spend = (from: string) => since(from).reduce((n, r) => n + r.spend, 0);
    table.push(["Ad spend (before tax)", ...cells((from) => rupees(spend(from)))]);
    if (rows.some((r) => r.chats !== null)) {
      const chats = (from: string) => since(from).reduce((n, r) => n + (r.chats ?? 0), 0);
      table.push(["Chats, by Meta's count", ...cells(chats)]);
      table.push(["Cost per chat", ...cells((from) => (chats(from) ? rupees(spend(from) / chats(from)) : "-"))]);
    }
    if (spend(weekStart) > 0 && spend(today) === 0) problems.push("The ads spent nothing today. Check Ads Manager.");
  }

  if (!people.ok) problems.push(`Chats could not be read: ${people.error}`);
  else {
    const since = (from: string) => people.value.filter((p) => p.day >= from);
    table.push(["New travellers who wrote", ...cells((from) => since(from).length)]);
    table.push(["Left a number", ...cells((from) => since(from).filter((p) => p.phone).length)]);
  }

  const calledSince = (from: string) => (calls.ok ? calls.value.filter((c) => c.callDays.some((d) => d >= from && d <= today)) : []);
  if (!calls.ok) problems.push(`The calling sheet could not be read: ${calls.error}`);
  else {
    const outcome = (v: Verdict) => cells((from) => calledSince(from).filter((c) => verdict(c) === v).length);
    table.push(["People called", ...cells((from) => calledSince(from).length)]);
    table.push(["  interested", ...outcome("interested")]);
    table.push(["  no answer / undecided", ...outcome("open")]);
    table.push(["  said no", ...outcome("no")]);
  }

  const title = new Date(now).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
  const L = [`:bar_chart: *Ads to booking, ${title}*`];
  if (table.length) {
    const wide = Math.max(...table.map((r) => r[0].length));
    const num = Math.max(7, ...table.map((r) => Math.max(r[1].length, r[2].length)));
    const line = (a: string, b: string, c: string) => `${a.padEnd(wide)}  ${b.padStart(num)}  ${c.padStart(num)}`;
    L.push("```", line("", "Today", "7 days"), ...table.map((r) => line(...r)), "```");
  }
  L.push(
    seats.ok
      ? `:ticket: *Result: ${seats.value.confirmed} of ${seats.value.total} seats booked*${seats.value.held ? `, ${seats.value.held} on hold` : ""} (${esc(seats.value.trip)})`
      : `:ticket: Seats booked could not be read: ${esc(seats.error)}`
  );
  for (const p of problems) L.push(`:warning: ${esc(p)}`);

  if (calls.ok) {
    const todays = calledSince(today);
    L.push("", `:telephone_receiver: *Called today (${todays.length})*`);
    if (!todays.length) L.push("No calls marked on the sheet today.");
    L.push(
      ...list(todays, (c) => {
        const mark = c.probability === null ? "undecided" : c.probability === 0 ? "said no" : `${Math.round(c.probability * 100)}% likely`;
        return `• *${esc(c.name)}* (${mark}): ${esc(cut(lastNote(c.response) || "no note", 170))}`;
      })
    );
    if (people.ok) {
      const waiting = notCalled(people.value, calls.value, now);
      if (waiting.length) {
        L.push("", `:rotating_light: *Left a number, not called yet (${waiting.length})*`);
        L.push(
          ...list(waiting, (w) => {
            const who = w.conversationId ? `<${chatLink(w.conversationId)}|${esc(w.name)}>` : esc(w.name);
            return `• ${who} ${w.phone}${w.day ? `, wrote ${shortDay(w.day)}` : ""}${w.gap ? `, *${w.gap}*` : ""}`;
          })
        );
      }
    }
    const missed = calls.value
      .filter((c) => c.callDays.length && verdict(c) !== "no" && !c.callDays.includes(today))
      .sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0));
    if (missed.length) {
      L.push("", `:hourglass_flowing_sand: *Still open, not called today (${missed.length})*`);
      L.push(
        ...list(missed, (c) => `• *${esc(c.name)}*, last call ${shortDay(c.callDays[c.callDays.length - 1])}${c.next ? `: ${esc(cut(c.next, 120))}` : ""}`)
      );
    }
  }
  return L.join("\n");
}

async function source<T>(read: Promise<T>): Promise<Source<T>> {
  try {
    return { ok: true, value: await read };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function funnelOn(): boolean {
  return !!process.env.CALL_SHEET_CSV_URL;
}

export async function funnelReport(db: Db, workspaceId: string, now = Date.now()): Promise<string> {
  const [people, calls, ads, seats] = await Promise.all([
    source(fetchPeople(db, workspaceId, now)),
    source(fetchCalls(now)),
    source(fetchAds(db, workspaceId, istDay(now - 6 * DAY_MS), istDay(now))),
    source(fetchSeats()),
  ]);
  return renderFunnel({ now, people, calls, ads, seats });
}
