/**
 * Puts everyone who writes to us on the team's calling sheet, so nobody copies names by hand.
 *
 * It only ever adds a row under the last one, or fills an empty "Number given" cell for a person it can match by
 * Instagram name. Everything the caller writes (Response, Call Date, Call Time, Probability, Next Step) is never
 * touched, and a row the team deletes stays deleted (conversations.sheet_added_at).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { createZernioClient } from "@/lib/zernio-client";
import { appendRows, callsOf, columnOf, readSheet, sheetWritable, textCell, writeCell, type CallRow } from "./call-sheet";
import { toChat } from "./chat";
import { fetchChats, peopleOf, rowOf, type ChatRow, type Person } from "./funnel";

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
const EVERY_MS = 2 * 60_000;

export interface SheetPlan {
  add: Person[];
  fill: { row: number; phone: string; name: string }[];
  /** Chats of people already on the sheet, to be marked. */
  found: string[];
}

/** What to change on the sheet. Pure. */
export function planSheet(chats: ChatRow[], calls: CallRow[], now: number): SheetPlan {
  const byId = new Map(chats.map((c) => [c.id, c]));
  const ready = chats.filter((c) => c.contacts?.contact_tagging?.tagged_at || now - Date.parse(c.created_at) > TAG_WAIT_MS);
  const plan: SheetPlan = { add: [], fill: [], found: [] };
  const phones = new Set<string>();
  const filled = new Set<number>();
  for (const p of peopleOf(ready)) {
    const chat = byId.get(p.conversationId)!;
    const row = rowOf(p, calls);
    if (row) {
      if (!chat.sheet_added_at) plan.found.push(chat.id);
      // Only an Instagram name proves it is the same person; two people can share a first name.
      if (p.phone && !row.phoneFilled && row.username && row.username === p.username && !filled.has(row.row)) {
        filled.add(row.row);
        plan.fill.push({ row: row.row, phone: p.phone, name: p.name });
      }
      continue;
    }
    if (chat.sheet_added_at || now - Date.parse(chat.created_at) > ADD_DAYS * DAY_MS) continue;
    if (p.phone && phones.has(p.phone)) continue;
    if (p.phone) phones.add(p.phone);
    plan.add.push(p);
  }
  return plan;
}

/** One new row, each value under its own column whatever order the sheet has them in. Pure. */
export function sheetRow(head: string[], p: Person, question: string): string[] {
  const [y, m, d] = p.day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
  const values: Record<string, string> = {
    "Date messaged": date,
    Name: textCell(p.name),
    "Instagram link": p.platform === "instagram" && p.username ? `https://www.instagram.com/${encodeURIComponent(p.username)}/` : p.platform === "whatsapp" ? "WhatsApp" : textCell(p.platform),
    "Question asked": textCell(question.slice(0, 200)),
    "Number given": textCell(p.phone),
  };
  const row: string[] = head.map(() => "");
  for (const [name, value] of Object.entries(values)) row[columnOf(head, name)] = value;
  return row;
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
  added: string[][];
  filled: SheetPlan["fill"];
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
      `, late_conversation_id, channels(late_account_id)${opts.write ? ", sheet_added_at" : ""}`
    ),
    db.from("workspaces").select("late_api_key_encrypted").eq("id", workspaceId).single(),
  ]);
  const [head = []] = rows;
  const calls = callsOf(rows, now);
  // An emptied or filtered-away sheet would otherwise get everybody again.
  if (!calls.length) throw new Error("the calling sheet has no rows; nothing was added");
  const plan = planSheet(chats, calls, now);
  const add = plan.add.slice(0, ADD_PER_RUN);
  const byId = new Map(chats.map((c) => [c.id, c]));
  const added: string[][] = [];
  for (const p of add) {
    const question = ws?.late_api_key_encrypted ? await firstQuestion(ws.late_api_key_encrypted, byId.get(p.conversationId)!) : "";
    added.push(sheetRow(head, p, question));
  }
  if (opts.write) {
    // Numbers first: the row positions were read a moment ago and adding at the bottom does not move them.
    const phoneColumn = columnOf(head, "Number given");
    for (const f of plan.fill) await writeCell(phoneColumn, f.row, textCell(f.phone));
    await appendRows(added);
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
