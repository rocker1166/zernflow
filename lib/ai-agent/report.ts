/**
 * What the AI agent did, from ai_replies: the daily Slack report and the data the Slack bot answers from.
 * Plain code: numbers in a report never come from a model.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { leadType, type LeadType } from "./lead-type";
import { chatLink, esc } from "./slack";

type Db = SupabaseClient<Database>;

export const AI_REPORT_JOB = "ai_daily_report";
/** 21:00 IST, after the evening rush of ad DMs. */
const REPORT_HOUR_IST = 21;

export interface ReplyRow {
  id: string;
  conversation_id: string;
  status: string;
  kind: string;
  intent: string | null;
  stage: string | null;
  handoff: string | null;
  handoff_reason: string | null;
  lead: { name?: string; phone?: string; city?: string; travellers?: string } | null;
  notes: string[] | null;
  messages: string[] | null;
  their_message: string | null;
  trip_key: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: string;
  conversations: { platform: string; ad_title: string | null; contacts: { display_name: string | null } | null } | null;
}

export async function recentReplies(db: Db, workspaceId: string, sinceIso: string, limit = 500): Promise<ReplyRow[]> {
  const { data } = await db
    .from("ai_replies")
    .select(
      "id, conversation_id, status, kind, intent, stage, handoff, handoff_reason, lead, notes, messages, their_message, trip_key, input_tokens, output_tokens, created_at, conversations(platform, ad_title, contacts(display_name))"
    )
    .eq("workspace_id", workspaceId)
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as unknown as ReplyRow[];
}

export interface Stats {
  chats: number;
  sent: number;
  drafts: number;
  held: number;
  failed: number;
  followUps: number;
  callbacks: Array<{ name: string; platform: string; phone: string; reason: string; conversationId: string }>;
  needPerson: Array<{ name: string; platform: string; reason: string; conversationId: string }>;
  /** Chats by lead type (the SOP's hot / warm / cold), newest turn of each chat. */
  types: Record<LeadType, number>;
  /** Chats where our trip page link went out. */
  linksShared: number;
  byIntent: Record<string, number>;
  byAd: Record<string, number>;
  missingFacts: string[];
  tokens: { input: number; output: number };
}

const nameOf = (r: ReplyRow) => r.lead?.name || r.conversations?.contacts?.display_name || "Someone";

/** Pure: folds reply rows into the numbers. Each chat counts once in the lead lists (newest row wins). */
export function summarize(rows: ReplyRow[]): Stats {
  const s: Stats = {
    chats: new Set(rows.map((r) => r.conversation_id)).size,
    sent: 0,
    drafts: 0,
    held: 0,
    failed: 0,
    followUps: 0,
    callbacks: [],
    needPerson: [],
    types: { hot: 0, warm: 0, cold: 0, booked: 0 },
    linksShared: 0,
    byIntent: {},
    byAd: {},
    missingFacts: [],
    tokens: { input: 0, output: 0 },
  };
  const seen = new Set<string>();
  const missing = new Set<string>();
  const linked = new Set<string>();
  for (const r of rows) {
    if (r.status === "sent") (r.kind === "follow_up" ? s.followUps++ : s.sent++);
    if (r.status === "draft") (r.notes?.length ? s.held++ : s.drafts++);
    if (r.status === "failed") s.failed++;
    s.tokens.input += r.input_tokens ?? 0;
    s.tokens.output += r.output_tokens ?? 0;
    for (const n of r.notes ?? []) if (n.startsWith("missing fact: ")) missing.add(n.slice(14));
    if (r.status === "sent" && r.messages?.some((m) => m.includes("kaafila.club/trip/"))) linked.add(r.conversation_id);
    if (seen.has(r.conversation_id)) continue;
    seen.add(r.conversation_id);
    if (r.intent) s.byIntent[r.intent] = (s.byIntent[r.intent] ?? 0) + 1;
    const ad = r.conversations?.ad_title || "not from an ad";
    s.byAd[ad] = (s.byAd[ad] ?? 0) + 1;
    s.types[leadType(r.stage, (r.handoff ?? "none") !== "none" || !!r.lead?.phone)]++;
    const platform = r.conversations?.platform ?? "";
    if (r.handoff === "human") {
      s.needPerson.push({ name: nameOf(r), platform, reason: r.handoff_reason ?? "", conversationId: r.conversation_id });
    } else if (r.handoff === "callback" || r.lead?.phone) {
      s.callbacks.push({
        name: nameOf(r),
        platform,
        phone: r.lead?.phone || (platform === "whatsapp" ? "their WhatsApp" : "not shared yet"),
        reason: r.handoff_reason || "shared a number",
        conversationId: r.conversation_id,
      });
    }
  }
  s.linksShared = linked.size;
  s.missingFacts = [...missing].slice(0, 10);
  return s;
}

const top = (m: Record<string, number>, n = 5) =>
  Object.entries(m)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k, v]) => `${esc(k)} ${v}`)
    .join(" · ");

/** Pure: the Slack report. */
export function renderReport(s: Stats, title: string): string {
  if (s.chats === 0) return `*${title}*\nNo chats reached the AI agent.`;
  const L = [
    `*${title}*`,
    `${s.chats} chats · ${s.sent} replies sent · ${s.followUps} follow-ups · ${s.drafts} drafts waiting · ${s.held} held by the guard · ${s.failed} failed`,
    `*Leads:* ${s.types.hot} hot · ${s.types.warm} warm · ${s.types.cold} cold${s.types.booked ? ` · ${s.types.booked} already booked` : ""}`,
    `Booking links shared: ${s.linksShared} · Follow-ups pending for the team: ${s.callbacks.length + s.needPerson.length}`,
  ];
  if (s.callbacks.length) {
    L.push("", `:telephone_receiver: *To call (${s.callbacks.length})*`);
    for (const c of s.callbacks.slice(0, 15))
      L.push(`• <${chatLink(c.conversationId)}|${esc(c.name)}> (${c.platform}) ${esc(c.phone)}: ${esc(c.reason)}`);
  }
  if (s.needPerson.length) {
    L.push("", `:rotating_light: *Need a person (${s.needPerson.length})*`);
    for (const c of s.needPerson.slice(0, 15))
      L.push(`• <${chatLink(c.conversationId)}|${esc(c.name)}> (${c.platform}): ${esc(c.reason)}`);
  }
  L.push("", `*Asked about:* ${top(s.byIntent)}`, `*From:* ${top(s.byAd)}`);
  if (s.missingFacts.length) {
    L.push("", "*Asked but not in the knowledge base* (add to dm-agent/, then sync):");
    for (const f of s.missingFacts) L.push(`• ${esc(f)}`);
  }
  L.push("", `_Gemini: ${Math.round(s.tokens.input / 1000)}k tokens in, ${Math.round(s.tokens.output / 1000)}k out_`);
  return L.join("\n");
}

/** The next 21:00 IST after `now`. Pure. */
export function nextReportAt(now = Date.now()): Date {
  const IST = 5.5 * 3600_000;
  const local = new Date(now + IST);
  const at = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), REPORT_HOUR_IST) - IST;
  return new Date(at > now ? at : at + 24 * 3600_000);
}

/** Keeps exactly one pending report job (a unique index refuses a second). */
export async function ensureReportJob(db: Db): Promise<void> {
  const { count } = await db
    .from("scheduled_jobs")
    .select("id", { count: "exact", head: true })
    .eq("type", AI_REPORT_JOB)
    .eq("status", "pending");
  if (count) return;
  const { error } = await db
    .from("scheduled_jobs")
    .insert({ type: AI_REPORT_JOB, payload: {}, run_at: nextReportAt().toISOString(), status: "pending" });
  if (error && error.code !== "23505") console.error("AI report job:", error.message);
}

/** The 21:00 report for every workspace the agent runs in; then books the next one. */
export async function runDailyReport(db: Db, workspaceIds: string[]): Promise<void> {
  const { slackOn, slackPost } = await import("./slack");
  if (slackOn()) {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const day = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
    // The ads-to-booking picture comes first. If it can't be posted, the agent's own report still goes out.
    const { funnelOn, funnelReport } = await import("./funnel");
    if (funnelOn() && workspaceIds[0]) {
      await funnelReport(db, workspaceIds[0])
        .then((text) => slackPost({ text }))
        .catch((e) => console.error("Funnel report:", e instanceof Error ? e.message : e));
    }
    for (const ws of workspaceIds) {
      const stats = summarize(await recentReplies(db, ws, since));
      await slackPost({ text: renderReport(stats, `AI DM agent, last 24 hours (${day})`) });
    }
  }
  const { error } = await db
    .from("scheduled_jobs")
    .insert({ type: AI_REPORT_JOB, payload: {}, run_at: nextReportAt(Date.now() + 60_000).toISOString(), status: "pending" });
  if (error && error.code !== "23505") console.error("AI report job:", error.message);
}
