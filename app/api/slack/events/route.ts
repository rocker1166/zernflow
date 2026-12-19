import { after, NextResponse, type NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { agentWorkspaces } from "@/lib/ai-agent/run";
import { slackChannel, slackOn, verifySlack } from "@/lib/ai-agent/slack";
import { answerSlack } from "@/lib/ai-agent/slack-chat";

/**
 * Slack Events API for the AI agent's bot. It answers:
 * - an @mention in any channel it is in,
 * - a direct message,
 * - a reply in a lead's thread in the team channel (no mention needed).
 * Slack wants a 200 within 3 seconds, so the answer is written after the response.
 */

interface SlackEvent {
  type: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  text?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
}

export async function POST(request: NextRequest) {
  const raw = await request.text();
  if (!verifySlack(raw, request.headers.get("x-slack-request-timestamp"), request.headers.get("x-slack-signature"))) {
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  const body = JSON.parse(raw) as {
    type: string;
    challenge?: string;
    event?: SlackEvent;
    authorizations?: Array<{ user_id?: string }>;
  };
  if (body.type === "url_verification") return NextResponse.json({ challenge: body.challenge });
  // Slack retries when we were slow; the first delivery is already being answered.
  if (request.headers.get("x-slack-retry-num")) return NextResponse.json({ ok: true });

  const e = body.event;
  const workspaceId = agentWorkspaces()[0];
  if (!e || body.type !== "event_callback" || !workspaceId || !slackOn()) return NextResponse.json({ ok: true });
  if (e.bot_id || e.subtype || !e.channel || !e.ts || !e.text) return NextResponse.json({ ok: true });

  const botId = body.authorizations?.[0]?.user_id;
  const mentionsBot = !!botId && e.text.includes(`<@${botId}>`);
  const text = botId ? e.text.replaceAll(`<@${botId}>`, "").trim() : e.text;

  let ask: { channel: string; threadTs: string; text: string; inThread: boolean; user?: string | null } | null = null;
  if (e.type === "app_mention") {
    ask = { channel: e.channel, threadTs: e.thread_ts ?? e.ts, text, inThread: !!e.thread_ts };
  } else if (e.type === "message" && e.channel_type === "im") {
    ask = { channel: e.channel, threadTs: e.thread_ts ?? e.ts, text, inThread: !!e.thread_ts };
  } else if (e.type === "message" && e.thread_ts && e.channel === slackChannel() && !mentionsBot) {
    // A plain reply in a lead's thread (a mention arrives as app_mention too, so it's skipped here).
    const supabase = await createServiceClient();
    const { count } = await supabase
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("slack_thread_ts", e.thread_ts);
    // "done", "✅", "called" and the like are notes for the team, not questions.
    if (count && /[a-z]{3,}/i.test(text) && !/^(done|called|ok|okay|on it|ho gaya|haan|thanks?)\b/i.test(text)) {
      ask = { channel: e.channel, threadTs: e.thread_ts, text, inThread: true };
    }
  }
  if (!ask) return NextResponse.json({ ok: true });

  const question = { ...ask, user: e.user ?? null };
  after(async () => {
    try {
      const supabase = await createServiceClient();
      await answerSlack(supabase, workspaceId, question);
    } catch (err) {
      console.error("AI agent Slack answer failed:", err instanceof Error ? err.message : err);
    }
  });
  return NextResponse.json({ ok: true });
}
