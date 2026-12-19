/**
 * The AI agent's Slack bot: posts lead threads and the daily report to one team channel, and answers the team.
 * Off unless SLACK_BOT_TOKEN and AI_AGENT_SLACK_CHANNEL (a channel id, C...) are set. SLACK_SIGNING_SECRET is
 * needed only to receive the team's messages (/api/slack/events).
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export function slackOn(): boolean {
  return /^xoxb-/.test(process.env.SLACK_BOT_TOKEN || "") && !!process.env.AI_AGENT_SLACK_CHANNEL;
}

export function slackChannel(): string {
  return process.env.AI_AGENT_SLACK_CHANNEL || "";
}

interface SlackResult {
  ok: boolean;
  error?: string;
  ts?: string;
  messages?: Array<{ user?: string; bot_id?: string; text?: string; ts: string }>;
}

async function slackApi(method: string, body: Record<string, unknown>): Promise<SlackResult> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as SlackResult;
  if (!json.ok) throw new Error(`Slack ${method}: ${json.error ?? "failed"}`);
  return json;
}

/** Posts to the team channel (or a thread in it). Returns the message ts. */
export async function slackPost(args: {
  text: string;
  threadTs?: string | null;
  broadcast?: boolean;
  channel?: string;
}): Promise<string | null> {
  if (!slackOn()) return null;
  const r = await slackApi("chat.postMessage", {
    channel: args.channel ?? slackChannel(),
    text: args.text,
    ...(args.threadTs ? { thread_ts: args.threadTs, reply_broadcast: !!args.broadcast } : {}),
    unfurl_links: false,
    unfurl_media: false,
  });
  return r.ts ?? null;
}

/** The messages of one thread, oldest first (for follow-up questions in Slack). */
export async function slackThread(channel: string, threadTs: string): Promise<Array<{ fromBot: boolean; text: string }>> {
  const r = await slackApi("conversations.replies", { channel, ts: threadTs, limit: 40 });
  return (r.messages ?? []).map((m) => ({ fromBot: !!m.bot_id, text: m.text ?? "" }));
}

/** Slack request signing (v0). Rejects anything older than 5 minutes. */
export function verifySlack(rawBody: string, timestamp: string | null, signature: string | null, now = Date.now()): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const mine = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  const a = Buffer.from(mine);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Slack's mrkdwn treats <, > and & as markup. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Model markdown to Slack mrkdwn: **bold** -> *bold*, [text](url) -> <url|text>, # headings -> bold lines. */
export function toMrkdwn(md: string): string {
  return md
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "<$2|$1>")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*");
}

export function chatLink(conversationId: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://zernflow.updesk.in").trim().replace(/\/$/, "");
  return `${base}/dashboard/inbox?c=${conversationId}`;
}
