/**
 * Leads in Slack. The first time a chat becomes a lead (wants a call, shared a number, ready to book, or needs a
 * person), the agent starts a thread in the team channel; after that, every turn of that chat goes into its thread,
 * so the team can follow it and ask the agent about it right there. Never throws.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { AgentAnswer } from "./brain";
import { leadType } from "./lead-type";
import { isTraveller } from "./prepare";
import { chatLink, esc, slackOn, slackPost } from "./slack";

type Db = SupabaseClient<Database>;

export interface LeadTurn {
  conversationId: string;
  slackThreadTs: string | null;
  platform: string;
  name: string | null;
  adTitle: string | null;
  tripName: string | null;
  theirNumber: string | null;
  theirMessage: string;
  answer: AgentAnswer;
  /** sent, draft (waits in the Inbox), held (the guard stopped it), skipped */
  status: "sent" | "draft" | "held" | "skipped";
  problems: string[];
  /** File names of the itinerary PDFs that go with the reply, and the ones the platform refused. */
  pdfs?: string[];
  failedPdfs?: string[];
}

export function isLead(t: Pick<LeadTurn, "answer" | "slackThreadTs">): boolean {
  const a = t.answer;
  return !!t.slackThreadTs || a.handoff !== "none" || !!a.lead.phone || a.stage === "ready_to_book";
}

/** The thread's first message: who, from where, why it's a lead. Pure. */
export function leadCard(t: LeadTurn): string {
  const a = t.answer;
  const who = esc(a.lead.name || t.name || "Someone");
  const why =
    a.handoff === "human"
      ? `:rotating_light: needs a person: ${esc(a.handoff_reason || "see the chat")}`
      : a.handoff === "callback"
        ? `:telephone_receiver: wants a call: ${esc(a.handoff_reason || "see the chat")}`
        : a.lead.phone
          ? ":telephone_receiver: shared a number"
          : ":fire: ready to book";
  const phone = a.lead.phone || t.theirNumber;
  const facts = [
    `*Number:* ${phone ? esc(phone) : "not shared yet"}`,
    a.lead.travellers ? `*Who's coming:* ${esc(a.lead.travellers)}` : "",
    a.lead.city ? `*City:* ${esc(a.lead.city)}` : "",
    t.tripName ? `*Trip:* ${esc(t.tripName)}` : "",
    t.adTitle ? `*Ad:* ${esc(t.adTitle)}` : "",
  ].filter(Boolean);
  if (!isTraveller(a)) {
    // Not a lead: no ping, but the agent leaves these to the team, so they have to know.
    return [
      `*Not a traveller: ${who}* on ${t.platform}, ${esc(a.handoff_reason || "see the chat")}. Please answer them yourself.`,
      `*Number:* ${phone ? esc(phone) : "not shared yet"}`,
      `<${chatLink(t.conversationId)}|Open the chat in ZernFlow>`,
    ].join("\n");
  }
  const type = leadType(a.stage, a.handoff !== "none" || !!a.lead.phone);
  const ping = a.handoff !== "none" ? "<!here> " : "";
  return [
    `${ping}*New ${type === "booked" ? "message from a booked traveller" : `${type.toUpperCase()} lead`}: ${who}* on ${t.platform}, ${why}`,
    facts.join("  ·  "),
    `<${chatLink(t.conversationId)}|Open the chat in ZernFlow>  ·  ask me anything about it in this thread  ·  ✅ when called`,
  ].join("\n");
}

/** One turn in the thread: their message and what the agent did. Pure. */
export function turnLine(t: LeadTurn): string {
  const said = t.answer.reply.map((b) => `> ${esc(b).replace(/\n/g, "\n> ")}`).join("\n");
  const head =
    t.status === "sent"
      ? "*AI sent:*"
      : t.status === "held"
        ? `*AI held this for you* (${esc(t.problems.join("; "))}), send or edit it in ZernFlow:`
        : t.status === "draft"
          ? "*AI draft waiting in ZernFlow:*"
          : "*AI said nothing.*";
  const failed = t.failedPdfs ?? [];
  const files = [
    ...(t.pdfs ?? []).filter((n) => !failed.includes(n)).map((n) => `:paperclip: ${esc(n)}`),
    ...failed.map((n) => `:warning: The PDF did not go through, please send it by hand: ${esc(n)}`),
  ].join("\n");
  return [`*They:* ${esc(t.theirMessage || "(no text)")}`, head, said, files].filter(Boolean).join("\n");
}

export async function postLeadTurn(db: Db, t: LeadTurn): Promise<void> {
  if (!slackOn() || !isLead(t)) return;
  try {
    let thread = t.slackThreadTs;
    if (!thread) {
      thread = await slackPost({ text: leadCard(t) });
      if (thread) await db.from("conversations").update({ slack_thread_ts: thread }).eq("id", t.conversationId);
    } else if (t.answer.handoff !== "none" && isTraveller(t.answer)) {
      // Already a lead, now needs the team: say so in the channel too, not only inside the thread.
      await slackPost({ text: leadCard(t), threadTs: thread, broadcast: true });
    }
    if (thread) await slackPost({ text: turnLine(t), threadTs: thread });
  } catch (err) {
    console.error("AI agent Slack lead post failed:", err instanceof Error ? err.message : err);
  }
}
