/**
 * The AI DM agent's job: read the chat, decide, ask Gemini, check, then write a draft or send.
 *
 * Queued by the webhook for any Instagram/Facebook DM that no flow handled (`ai_reply`, 40 s after their last
 * message so a burst of messages gets one answer), and once a day later for one follow-up (`ai_follow_up`).
 * Runs from the jobs cron. Off unless the workspace is listed in AI_AGENT_WORKSPACES and its mode is draft or live.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import { createZernioClient, type Zernio } from "@/lib/zernio-client";
import { tagIds } from "@/lib/smart-tags/run";
import { AI } from "@/lib/smart-tags/taxonomy";
import {
  decideFollowUp,
  decideReply,
  normalizeText,
  toChat,
  type ZernioMessage,
} from "./chat";
import { bookingUrl } from "./trip-facts";
import { prepare, review } from "./prepare";
import { alertsOn, sendTeamAlert, type AlertInput } from "./team-alert";
import { postLeadTurn, type LeadTurn } from "./slack-leads";
import { askBrain, BrainBusyError, type AgentAnswer } from "./brain";
import { loadTeamNotes, withSignOff } from "./team-notes";

type Db = SupabaseClient<Database>;

export const AI_REPLY_JOB = "ai_reply";
export const AI_FOLLOW_UP_JOB = "ai_follow_up";
/** Wait this long after their last message, so three quick messages get one answer. */
export const REPLY_DELAY_MS = 40_000;
const FOLLOW_UP_DELAY_MS = 20 * 60 * 60 * 1000;
/** Below this, a reply waits for a person even in live mode. */
const PLATFORMS = (process.env.AI_AGENT_PLATFORMS || "instagram,facebook,whatsapp").split(",").map((p) => p.trim());

export class AgentBusyError extends Error {}

export function agentWorkspaces(): string[] {
  return (process.env.AI_AGENT_WORKSPACES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when this workspace may use the agent at all (env list) and has it switched on. */
export async function agentMode(supabase: Db, workspaceId: string): Promise<"off" | "draft" | "live"> {
  if (!agentWorkspaces().includes(workspaceId) || !process.env.GEMINI_API_KEY) return "off";
  const { data } = await supabase.from("workspaces").select("ai_agent_mode").eq("id", workspaceId).single();
  return (data?.ai_agent_mode as "off" | "draft" | "live" | undefined) ?? "off";
}

/** Queue (or push back) the one pending answer job for a chat. Called by the webhook. */
export async function queueAiReply(
  supabase: Db,
  args: { workspaceId: string; conversationId: string; platform: string }
): Promise<boolean> {
  if (!PLATFORMS.includes(args.platform)) return false;
  if ((await agentMode(supabase, args.workspaceId)) === "off") return false;
  const runAt = new Date(Date.now() + REPLY_DELAY_MS).toISOString();
  const { error } = await supabase
    .from("scheduled_jobs")
    .insert({ type: AI_REPLY_JOB, payload: { conversationId: args.conversationId } as Json, run_at: runAt });
  if (error?.code === "23505") {
    await supabase
      .from("scheduled_jobs")
      .update({ run_at: runAt })
      .eq("type", AI_REPLY_JOB)
      .eq("status", "pending")
      .eq("payload->>conversationId", args.conversationId);
    return true;
  }
  if (error) throw new Error(`Could not queue the AI reply: ${error.message}`);
  return true;
}

export interface RunResult {
  outcome: "off" | "skipped" | "draft" | "held" | "sent" | "failed";
  reason?: string;
}

export async function runAiJob(
  supabase: Db,
  payload: { conversationId: string },
  kind: "reply" | "follow_up"
): Promise<RunResult> {
  const { data: conv } = await supabase
    .from("conversations")
    .select("id, workspace_id, channel_id, contact_id, platform, late_conversation_id, ad_id, ad_title, is_automation_paused, slack_thread_ts")
    .eq("id", payload.conversationId)
    .single();
  if (!conv?.late_conversation_id) return { outcome: "skipped", reason: "no chat" };

  const mode = await agentMode(supabase, conv.workspace_id);
  if (mode === "off") return { outcome: "off" };
  if (kind === "follow_up" && mode !== "live") return { outcome: "skipped", reason: "follow-ups only in live mode" };
  if (conv.is_automation_paused) return { outcome: "skipped", reason: "automation paused" };
  if (!PLATFORMS.includes(conv.platform)) return { outcome: "skipped", reason: "platform" };

  const [{ data: ws }, { data: channel }, { data: contact }] = await Promise.all([
    supabase.from("workspaces").select("late_api_key_encrypted").eq("id", conv.workspace_id).single(),
    supabase.from("channels").select("late_account_id, platform, username").eq("id", conv.channel_id).single(),
    supabase.from("contacts").select("display_name, is_subscribed").eq("id", conv.contact_id).single(),
  ]);
  if (!ws?.late_api_key_encrypted || !channel) return { outcome: "skipped", reason: "no Zernio key or channel" };
  if (contact && !contact.is_subscribed) return { outcome: "skipped", reason: "unsubscribed" };

  // A flow waiting for their tap owns the chat.
  const { data: waiting } = await supabase
    .from("flow_sessions")
    .select("id")
    .eq("contact_id", conv.contact_id)
    .eq("channel_id", conv.channel_id)
    .eq("status", "active")
    .eq("waiting_for_input", true)
    .limit(1)
    .maybeSingle();
  if (waiting) return { outcome: "skipped", reason: "a flow is waiting" };

  const zernio = createZernioClient(ws.late_api_key_encrypted);
  const chat = toChat(await readChat(zernio, conv.late_conversation_id, channel.late_account_id));
  const botTexts = await automationTexts(supabase, conv.id);
  const now = Date.now();

  let answersAt: number;
  if (kind === "reply") {
    const d = decideReply(chat, botTexts, now);
    if (!d.answer) return { outcome: "skipped", reason: d.reason };
    answersAt = d.lastInboundAt;
  } else {
    const d = decideFollowUp(chat, botTexts, now);
    if (!d.send) return { outcome: "skipped", reason: d.reason };
    answersAt = d.lastInboundAt;
  }

  // An older draft no longer answers their newest message.
  await supabase
    .from("ai_replies")
    .update({ status: "dismissed" })
    .eq("conversation_id", conv.id)
    .eq("status", "draft");

  // On WhatsApp we already have their number: the agent never asks for it there.
  const waSenderId =
    conv.platform === "whatsapp"
      ? ((
          await supabase
            .from("contact_channels")
            .select("platform_sender_id")
            .eq("contact_id", conv.contact_id)
            .eq("channel_id", conv.channel_id)
            .maybeSingle()
        ).data?.platform_sender_id ?? null)
      : null;
  const prepared = await prepare({
    platform: conv.platform,
    channelUsername: channel.username,
    contactName: contact?.display_name ?? null,
    adId: conv.ad_id,
    adTitle: conv.ad_title,
    waSenderId,
    chat,
    botTexts,
    now,
    followUp: kind === "follow_up",
    teamNotes: await loadTeamNotes(supabase, conv.workspace_id),
  });
  const tripKey = prepared.tripKey;

  let answer: AgentAnswer;
  let usage = { input: 0, output: 0, cacheRead: 0 };
  let model = "";
  try {
    const res = await askBrain(prepared.input);
    answer = res.answer;
    usage = res.usage;
    model = res.model;
  } catch (err) {
    if (err instanceof BrainBusyError) throw new AgentBusyError(err.message);
    await supabase.from("ai_replies").insert({
      workspace_id: conv.workspace_id,
      conversation_id: conv.id,
      contact_id: conv.contact_id,
      status: "failed",
      kind,
      trip_key: tripKey,
      error: err instanceof Error ? err.message : String(err),
      answers_at: new Date(answersAt).toISOString(),
    });
    throw err;
  }

  // Our contact line on every Instagram/Facebook reply; the guard checks it with the rest.
  answer.reply = withSignOff(answer.reply, prepared.signOff);
  const problems = review(answer, prepared);

  const base = {
    workspace_id: conv.workspace_id,
    conversation_id: conv.id,
    contact_id: conv.contact_id,
    kind,
    trip_key: tripKey,
    messages: answer.reply as unknown as Json,
    intent: answer.intent,
    stage: answer.stage,
    handoff: answer.handoff,
    handoff_reason: answer.handoff_reason || null,
    lead: answer.lead as unknown as Json,
    confidence: answer.confidence,
    notes: [...problems, ...(answer.missing_fact ? [`missing fact: ${answer.missing_fact}`] : [])],
    answers_at: new Date(answersAt).toISOString(),
    their_message: prepared.lastInbound.slice(0, 2000) || null,
    model,
    input_tokens: usage.input,
    output_tokens: usage.output,
    cache_read_tokens: usage.cacheRead,
  };

  if (answer.handoff !== "none") {
    await alertTeamOnce(supabase, conv.id, {
      name: answer.lead.name || contact?.display_name || null,
      platform: conv.platform,
      phone: answer.lead.phone || prepared.theirNumber,
      handoff: answer.handoff,
      reason: answer.handoff_reason,
      lastMessage: prepared.lastInbound,
      conversationId: conv.id,
    });
  }

  const slackTurn = (status: LeadTurn["status"]) =>
    postLeadTurn(supabase, {
      conversationId: conv.id,
      slackThreadTs: conv.slack_thread_ts,
      platform: conv.platform,
      name: contact?.display_name ?? null,
      adTitle: conv.ad_title,
      tripName: prepared.tripName,
      theirNumber: prepared.theirNumber,
      theirMessage: prepared.lastInbound,
      answer,
      status,
      problems,
    });

  if (answer.reply.length === 0) {
    await supabase.from("ai_replies").insert({ ...base, status: "skipped" });
    await slackTurn("skipped");
    await tag(supabase, conv, { handoff: answer.handoff !== "none" });
    return { outcome: "skipped", reason: "nothing to say" };
  }

  if (mode !== "live" || problems.length > 0) {
    // In live mode a reply the guard stopped still waits in the Inbox as a draft for a person to send or edit.
    await supabase.from("ai_replies").insert({ ...base, status: "draft" });
    await tag(supabase, conv, { draft: true, handoff: answer.handoff !== "none" });
    await slackTurn(mode === "live" ? "held" : "draft");
    return { outcome: mode === "live" ? "held" : "draft", reason: problems.join("; ") || undefined };
  }

  // Their newest message may have arrived while Gemini was thinking: then this answer is stale.
  const fresh = toChat(await readChat(zernio, conv.late_conversation_id, channel.late_account_id));
  if (fresh.length && fresh[fresh.length - 1].at > answersAt && fresh[fresh.length - 1].from === "them") {
    await supabase.from("ai_replies").insert({ ...base, status: "dismissed", notes: [...base.notes, "they wrote again"] });
    await queueAiReply(supabase, { workspaceId: conv.workspace_id, conversationId: conv.id, platform: conv.platform });
    return { outcome: "skipped", reason: "they wrote again" };
  }
  if (fresh.length && fresh[fresh.length - 1].from === "us" && kind === "reply") {
    await supabase.from("ai_replies").insert({ ...base, status: "dismissed", notes: [...base.notes, "already answered"] });
    return { outcome: "skipped", reason: "already answered" };
  }

  const { data: row } = await supabase
    .from("ai_replies")
    .insert({ ...base, status: "sent", sent_at: new Date().toISOString() })
    .select("id")
    .single();
  try {
    await sendBubbles(supabase, zernio, {
      conversationId: conv.id,
      lateConversationId: conv.late_conversation_id,
      accountId: channel.late_account_id,
      bubbles: answer.reply,
    });
  } catch (err) {
    if (row) {
      await supabase
        .from("ai_replies")
        .update({ status: "failed", error: err instanceof Error ? err.message : String(err) })
        .eq("id", row.id);
    }
    throw err;
  }
  await tag(supabase, conv, { answered: true, handoff: answer.handoff !== "none" });
  await slackTurn("sent");

  if (kind === "reply" && shouldFollowUp(answer)) await queueFollowUp(supabase, conv.id);
  return { outcome: "sent" };
}

/** One alert per chat per day: a chat that keeps needing the team doesn't page everyone on every message. */
async function alertTeamOnce(supabase: Db, conversationId: string, a: AlertInput) {
  if (!alertsOn()) return;
  const { count } = await supabase
    .from("ai_replies")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .neq("handoff", "none")
    .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString());
  if (count) return;
  const sent = await sendTeamAlert(a);
  console.log(`AI agent team alert for ${conversationId}: sent to ${sent}`);
}

function shouldFollowUp(a: AgentAnswer): boolean {
  return (
    a.handoff === "none" &&
    !a.lead.phone &&
    (a.stage === "curious" || a.stage === "interested" || a.stage === "ready_to_book")
  );
}

async function queueFollowUp(supabase: Db, conversationId: string) {
  const { count } = await supabase
    .from("ai_replies")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .eq("kind", "follow_up")
    .eq("status", "sent");
  if (count) return;
  const { data: pending } = await supabase
    .from("scheduled_jobs")
    .select("id")
    .eq("type", AI_FOLLOW_UP_JOB)
    .eq("status", "pending")
    .eq("payload->>conversationId", conversationId)
    .limit(1)
    .maybeSingle();
  if (pending) return;
  await supabase.from("scheduled_jobs").insert({
    type: AI_FOLLOW_UP_JOB,
    payload: { conversationId } as Json,
    run_at: new Date(Date.now() + FOLLOW_UP_DELAY_MS).toISOString(),
  });
}

export async function readChat(zernio: Zernio, conversationId: string, accountId: string): Promise<ZernioMessage[]> {
  let res;
  try {
    res = await zernio.messages.getInboxConversationMessages({
      path: { conversationId },
      query: { accountId, limit: 40, sortOrder: "desc" },
    });
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 429) throw new AgentBusyError("Zernio rate limit");
    throw err;
  }
  const data = res.data as { messages?: ZernioMessage[] } | undefined;
  if (!data?.messages) throw new Error("Zernio answered without messages");
  return data.messages;
}

/** Texts our automations sent in this chat (flows, broadcasts, the AI): not a person on the team. */
async function automationTexts(supabase: Db, conversationId: string): Promise<Set<string>> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [{ data: flowMsgs }, { data: ai }] = await Promise.all([
    supabase
      .from("messages")
      .select("text")
      .eq("conversation_id", conversationId)
      .eq("direction", "outbound")
      .not("sent_by_flow_id", "is", null)
      .gte("created_at", since),
    supabase.from("ai_replies").select("messages").eq("conversation_id", conversationId).eq("status", "sent"),
  ]);
  const out = new Set<string>();
  for (const m of flowMsgs ?? []) if (m.text) out.add(normalizeText(m.text));
  for (const r of ai ?? []) for (const t of (r.messages as string[] | null) ?? []) out.add(normalizeText(t));
  return out;
}

/** Sends the bubbles one by one, a moment apart, and keeps a copy in messages. */
export async function sendBubbles(
  supabase: Db,
  zernio: Zernio,
  args: { conversationId: string; lateConversationId: string; accountId: string; bubbles: string[] }
) {
  for (const [i, text] of args.bubbles.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    const res = await zernio.messages.sendInboxMessage({
      path: { conversationId: args.lateConversationId },
      body: { accountId: args.accountId, message: text },
    });
    const sent = res.data as { data?: { messageId?: string } } | undefined;
    if ((res as { error?: unknown }).error) throw new Error(`Zernio did not send: ${JSON.stringify((res as { error?: unknown }).error)}`);
    await supabase.from("messages").insert({
      conversation_id: args.conversationId,
      direction: "outbound",
      text,
      platform_message_id: sent?.data?.messageId ?? null,
      status: "sent",
    });
  }
  await supabase
    .from("conversations")
    .update({ last_message_at: new Date().toISOString(), last_message_preview: args.bubbles[args.bubbles.length - 1].slice(0, 100) })
    .eq("id", args.conversationId);
}

/** The AI agent's own tags (source 'ai'), shown in the Inbox filter "AI agent". */
export async function tag(
  supabase: Db,
  conv: { workspace_id: string; contact_id: string; ad_id?: string | null },
  state: { answered?: boolean; draft?: boolean; handoff?: boolean }
) {
  const want = [
    ...(state.answered ? [AI.answered] : []),
    ...(state.draft ? [AI.draft] : []),
    ...(state.handoff ? [AI.handoff] : []),
    ...(conv.ad_id ? [AI.from_ad] : []),
  ];
  const drop = state.draft ? [] : [AI.draft];
  const wantIds = await tagIds(supabase, conv.workspace_id, want);
  if (wantIds.length) {
    await supabase
      .from("contact_tags")
      .upsert(
        wantIds.map((tag_id) => ({ contact_id: conv.contact_id, tag_id, source: "ai" })),
        { onConflict: "contact_id,tag_id", ignoreDuplicates: true }
      );
  }
  const dropIds = await tagIds(supabase, conv.workspace_id, drop);
  if (dropIds.length) {
    await supabase.from("contact_tags").delete().eq("contact_id", conv.contact_id).eq("source", "ai").in("tag_id", dropIds);
  }
}

export { bookingUrl };
