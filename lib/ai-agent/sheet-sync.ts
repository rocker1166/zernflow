/**
 * Puts everyone who writes to us on the team's calling sheet, so nobody copies names by hand.
 *
 * It only ever adds a row under the last one, or fills empty cells ("Number given", "Came from", "ZernFlow chat") of a
 * person it can match by Instagram name or number. Everything the caller writes (Response, Call Date, Call Time, Probability, Next Step) is never
 * touched, and a row the team deletes stays deleted (conversations.sheet_added_at).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { createZernioClient } from "@/lib/zernio-client";
import { adNames } from "@/lib/ad-source";
import { applyToSheet, callsOf, readSheet, sheetWritable, type CallRow, type SheetFill, type SheetValues } from "./call-sheet";
import { toChat } from "./chat";
import { fetchChats, peopleOf, rowOf, type ChatRow, type Person } from "./funnel";
import { chatLink } from "./slack";

type Db = SupabaseClient<Database>;

const DAY_MS = 24 * 3600_000;
/** New people are added only from this recent; older ones the team left out on purpose or by age. */
const ADD_DAYS = 7;
/** A number shared later still reaches the row for this long. */
const FILL_DAYS = 14;
/** Smart tags say who is a creator or an agency about a minute after they write; wait for them, but not forever. */
const TAG_WAIT_MS = 10 * 60_000;
/** Each new person costs one Zernio read (60 a minute, shared with the live replies). The rest go next time. */
const ADD_PER_RUN = 10;
const FILL_PER_CALL = 20;
const EVERY_MS = 2 * 60_000;

export interface SheetPlan {
  add: Person[];
  fill: SheetFill[];
  /** Chats of people already on the sheet, to be marked. */
  found: string[];
}

/** What to change on the sheet. Pure. */
export function planSheet(chats: ChatRow[], calls: CallRow[], now: number): SheetPlan {
  const ads = adNames(chats.map((c) => ({ ad_id: c.ad_id, ad_title: c.ad_title ?? null })));
  const byId = new Map(chats.map((c) => [c.id, c]));
  const ready = chats.filter((c) => c.contacts?.contact_tagging?.tagged_at || now - Date.parse(c.created_at) > TAG_WAIT_MS);
  const plan: SheetPlan = { add: [], fill: [], found: [] };
  const phones = new Set<string>();
  const filled = new Set<number>();
  for (const p of peopleOf(ready)) {
    const chat = byId.get(p.conversationId)!;
    const row = rowOf(p, calls);
    if (row) {
      // Only an Instagram name or a number proves it is the same person; two people can share a first name.
      const sure = (!!p.username && row.username === p.username) || (!!p.phone && row.phone === p.phone);
      const values: SheetValues = {};
      if (sure && p.phone && !row.phoneFilled) values["Number given"] = p.phone;
      if (sure && !chat.sheet_added_at) Object.assign(values, origin(chat, ads));
      if (Object.keys(values).length && !filled.has(row.row)) {
        filled.add(row.row);
        plan.fill.push({ username: row.username, phone: row.phone, values });
      }
      if (!chat.sheet_added_at) plan.found.push(chat.id);
      continue;
    }
    if (chat.sheet_added_at || now - Date.parse(chat.created_at) > ADD_DAYS * DAY_MS) continue;
    if (p.phone && phones.has(p.phone)) continue;
    if (p.phone) phones.add(p.phone);
    plan.add.push(p);
  }
  return plan;
}

/** Which ad brought them, and the way to their chat. */
function origin(chat: ChatRow, ads: Map<string, string>): SheetValues {
  const ad = chat.ad_id ? `Ad: ${ads.get(chat.ad_id) ?? "name unknown"}` : chat.platform === "whatsapp" ? "WhatsApp" : "Instagram, no ad seen";
  return { "Came from": ad, "ZernFlow chat": chatLink(chat.id) };
}

/** One new row, by column name. Pure. */
export function sheetRow(p: Person, chat: ChatRow, ads: Map<string, string>, question: string): SheetValues {
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  return {
    "Date messaged": p.day,
    Name: one(p.name),
    "Instagram link": p.platform === "instagram" && p.username ? `https://www.instagram.com/${encodeURIComponent(p.username)}/` : p.platform === "whatsapp" ? "WhatsApp" : p.platform,
    "Question asked": one(question).slice(0, 200),
    "Number given": p.phone,
    ...origin(chat, ads),
  };
}

/** The first thing they wrote. Blank when it can't be read: a missing question must not keep a lead off the sheet. */
async function firstQuestion(zernioKey: string, chat: ChatRow): Promise<string> {
  if (!chat.late_conversation_id || !chat.channels) return "";
  try {
    const { readChat } = await import("./run");
    const lines = toChat(await readChat(createZernioClient(zernioKey), chat.late_conversation_id, chat.channels.late_account_id));
    return lines.find((l) => l.from === "them" && l.text)?.text ?? "";
  } catch (e) {
    console.error("Calling sheet, question:", e instanceof Error ? e.message : e);
    return "";
  }
}

export interface SheetSyncResult {
  added: SheetValues[];
  filled: SheetFill[];
  waiting: number;
}

/** `write: false` returns what it would do and changes nothing. */
export async function syncSheet(db: Db, workspaceId: string, opts: { write: boolean; now?: number }): Promise<SheetSyncResult> {
  const now = opts.now ?? Date.now();
  const [rows, chats, { data: ws }] = await Promise.all([
    readSheet(),
    fetchChats(
      db,
      workspaceId,
      new Date(now - FILL_DAYS * DAY_MS).toISOString(),
      `, late_conversation_id, ad_title, channels(late_account_id)${opts.write ? ", sheet_added_at" : ""}`
    ),
    db.from("workspaces").select("late_api_key_encrypted").eq("id", workspaceId).single(),
  ]);
  const calls = callsOf(rows, now);
  // An emptied or filtered-away sheet would otherwise get everybody again.
  if (!calls.length) throw new Error("the calling sheet has no rows; nothing was added");
  const plan = planSheet(chats, calls, now);
  const add = plan.add.slice(0, ADD_PER_RUN);
  const byId = new Map(chats.map((c) => [c.id, c]));
  const ads = adNames(chats.map((c) => ({ ad_id: c.ad_id, ad_title: c.ad_title ?? null })));
  const added: SheetValues[] = [];
  for (const p of add) {
    const chat = byId.get(p.conversationId)!;
    const question = ws?.late_api_key_encrypted ? await firstQuestion(ws.late_api_key_encrypted, chat) : "";
    added.push(sheetRow(p, chat, ads, question));
  }
  if (opts.write) {
    // In small lots: the first run fills every row the team typed before this existed, and the script is slow.
    for (let i = 0; i < plan.fill.length; i += FILL_PER_CALL) await applyToSheet([], plan.fill.slice(i, i + FILL_PER_CALL));
    await applyToSheet(added, []);
    const ids = [...plan.found, ...add.map((p) => p.conversationId)];
    if (ids.length) {
      const { error } = await db.from("conversations").update({ sheet_added_at: new Date(now).toISOString() }).in("id", ids);
      // Not fatal: next time they are found on the sheet and marked then.
      if (error) console.error("Calling sheet, marking:", error.message);
    }
  }
  return { added, filled: plan.fill, waiting: plan.add.length - add.length };
}

let lastRun = 0;
let running = false;

/** Called by the minute cron; does its work at most every two minutes and never twice at once. */
export async function runSheetSync(db: Db, workspaceIds: string[]): Promise<void> {
  if (!sheetWritable() || !workspaceIds[0] || running || Date.now() - lastRun < EVERY_MS) return;
  running = true;
  lastRun = Date.now();
  try {
    await syncSheet(db, workspaceIds[0], { write: true });
  } catch (e) {
    console.error("Calling sheet:", e instanceof Error ? e.message : e);
  } finally {
    running = false;
  }
}
