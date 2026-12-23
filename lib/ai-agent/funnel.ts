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
import { callsOf, istDay, lastTen, readSheet, sheetReadable, type CallRow } from "./call-sheet";

type Db = SupabaseClient<Database>;

const DAY_MS = 24 * 3600_000;
/** Someone who left a number longer ago than this is no longer chased in the report. */
const CHASE_DAYS = 14;

/**
 * Only people tagged as travellers count. Someone not tagged yet, or whom the tags can't place, is left out until they
 * are: a creator on the calling sheet costs the team a call, a traveller only shows up a few minutes later.
 */
const LEAD = "Traveller";
/** These win even next to the Traveller tag. */
const NOT_A_LEAD = new Set(["Creator", "Trip captain", "Agency", "Selling to us", "We messaged first"]);
const SAID_NO = new Set(["Not interested", "Opted out"]);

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
  late_conversation_id?: string | null;
  sheet_added_at?: string | null;
  channels?: { late_account_id: string } | null;
  ad_id: string | null;
  ad_title?: string | null;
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
    if (!tags.includes(LEAD) || tags.some((t) => NOT_A_LEAD.has(t))) continue;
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

/** Chats started since a moment, oldest first, with the person behind each. `more` adds columns to read. */
export async function fetchChats(db: Db, workspaceId: string, since: string, more = ""): Promise<ChatRow[]> {
  const rows: ChatRow[] = [];
  // PostgREST gives at most 1000 rows a call.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("conversations")
      .select(
        "id, platform, created_at, ad_id, shared_phone, contacts(display_name, contact_channels(platform_sender_id, platform_username), contact_tags(tags(name)))" + more
      )
      .eq("workspace_id", workspaceId)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as ChatRow[]));
    if ((data ?? []).length < 1000) return rows;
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

/** Null when no ad account is connected in Zernio (Suman's call, 22 Dec 2026: skip it, the free plan has no room). */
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
/** What the caller picked under Status wins; an older row has only the probability. */
const verdict = (c: CallRow): Verdict =>
  /^(not interested|not a lead)$/i.test(c.status)
    ? "no"
    : /^(interested|booked)$/i.test(c.status)
      ? "interested"
      : c.probability === null
        ? "open"
        : c.probability > 0
          ? "interested"
          : "no";
const booked = (c: CallRow) => /^booked$/i.test(c.status);

export interface ToCall {
  name: string;
  phone: string;
  day: string | null;
  /** What the sheet lacks: the person, or only the number they left. Empty when both are there. */
  gap: "" | "not on the sheet" | "number not on the sheet";
  conversationId: string | null;
}

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** This person's row on the sheet: by number, by Instagram name, or by name when the row has neither. Pure. */
export function rowOf(p: Person, calls: CallRow[]): CallRow | undefined {
  return (
    calls.find((c) => (p.phone && c.phone === p.phone) || (p.username && c.username === p.username)) ??
    calls.find((c) => !c.phone && !c.username && letters(p.name) && letters(c.name) === letters(p.name))
  );
}

/** People with a number whom nobody has called: missing from the sheet, or on it with no call date. Newest first. Pure. */
export function notCalled(people: Person[], calls: CallRow[], now: number): ToCall[] {
  const oldest = istDay(now - CHASE_DAYS * DAY_MS);
  const out: ToCall[] = [];
  const listed = new Set<string>();
  for (const p of people) {
    if (!p.phone || p.saidNo || p.day < oldest || listed.has(p.phone)) continue;
    const row = rowOf(p, calls);
    if (row && (row.callDays.length || verdict(row) === "no" || booked(row))) continue;
    listed.add(p.phone);
    out.push({ name: p.name, phone: p.phone, day: p.day, gap: !row ? "not on the sheet" : row.phone ? "" : "number not on the sheet", conversationId: p.conversationId });
  }
  const known = new Set(people.map((p) => p.phone));
  for (const c of calls) {
    if (!c.phone || c.callDays.length || verdict(c) === "no" || booked(c) || listed.has(c.phone) || known.has(c.phone)) continue;
    listed.add(c.phone);
    out.push({ name: c.name, phone: c.phone, day: c.formDay || null, gap: "", conversationId: null });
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
  else if (ads.value) {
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

  if (calls.ok && calls.value.some((c) => c.formDay)) {
    const filled = (from: string) => calls.value.filter((c) => c.formDay >= from && c.formDay <= today && !/^not a lead$/i.test(c.status)).length;
    table.push(["Filled the ad form", ...cells(filled)]);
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
        const mark = booked(c) ? "booked" : verdict(c) === "no" ? "said no" : c.probability === null ? c.status.toLowerCase() || "undecided" : `${Math.round(c.probability * 100)}% likely`;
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
            return `• ${who} ${w.phone}${w.day ? `, ${w.conversationId ? "wrote" : "filled the form"} ${shortDay(w.day)}` : ""}${w.gap ? `, *${w.gap}*` : ""}`;
          })
        );
      }
    }
    const missed = calls.value
      .filter((c) => c.callDays.length && verdict(c) !== "no" && !booked(c) && !c.callDays.includes(today))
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
  return sheetReadable();
}

export async function funnelReport(db: Db, workspaceId: string, now = Date.now()): Promise<string> {
  const [people, calls, ads, seats] = await Promise.all([
    source(fetchChats(db, workspaceId, new Date(now - (CHASE_DAYS + 1) * DAY_MS).toISOString()).then(peopleOf)),
    source(readSheet().then((rows) => callsOf(rows, now))),
    source(fetchAds(db, workspaceId, istDay(now - 6 * DAY_MS), istDay(now))),
    source(fetchSeats()),
  ]);
  return renderFunnel({ now, people, calls, ads, seats });
}
