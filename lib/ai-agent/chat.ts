/**
 * Reads a chat and decides whether the AI agent should answer now. Pure.
 *
 * The agent answers only when the newest message is theirs, the 24-hour window is open, and no one on the
 * team has written in this chat lately. Meta's own instant answers (sent seconds after a tap-question on an ad)
 * and our flow or AI messages are not "the team".
 */

import { isOutbound } from "@/lib/inbox-messages";

export interface ChatLine {
  from: "them" | "us";
  at: number;
  text: string;
  media: string[];
}

export interface ZernioMessage {
  message?: string | null;
  direction?: string;
  createdAt?: string;
  sentAt?: string;
  isDeleted?: boolean | null;
  attachments?: Array<{ type?: string }> | null;
}

/** Oldest first, deleted messages dropped. */
export function toChat(messages: ZernioMessage[]): ChatLine[] {
  return messages
    .filter((m) => !m.isDeleted)
    .map((m) => ({
      from: isOutbound(m.direction) ? ("us" as const) : ("them" as const),
      at: Date.parse(m.sentAt ?? m.createdAt ?? "") || 0,
      text: (m.message ?? "").trim(),
      media: (m.attachments ?? []).map((a) => a.type ?? "file"),
    }))
    .sort((a, b) => a.at - b.at);
}

/** Lower case, single spaces: how bot texts are compared. */
export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Meta's ad instant answers and our own automations reply within seconds of the message they answer. */
export const AUTO_REPLY_GAP_MS = 15_000;
/** After a person on the team writes, the agent stays out of the chat this long. */
export const TEAM_HOLD_MS = 6 * 60 * 60 * 1000;
/** Instagram and Messenger take normal replies for 24 hours after their last message; leave a margin. */
export const REPLY_WINDOW_MS = 23 * 60 * 60 * 1000;

export type ChatDecision =
  | { answer: true; lastInboundAt: number; unanswered: ChatLine[] }
  | { answer: false; reason: "empty" | "answered" | "team_active" | "window_closed" | "no_text" };

/** A file of ours sent together with an automatic message (the itinerary PDF goes out between two bubbles). */
const SAME_REPLY_MS = 90_000;

/** True when this message of ours was written by a person on the team (not an automation). */
export function isTeamMessage(chat: ChatLine[], index: number, botTexts: Set<string>): boolean {
  const line = chat[index];
  if (line.from !== "us") return false;
  if (line.text && botTexts.has(normalizeText(line.text))) return false;
  if (line.media.length) {
    const withBot = [chat[index - 1], chat[index + 1]].some(
      (n) => n?.from === "us" && n.text && botTexts.has(normalizeText(n.text)) && Math.abs(n.at - line.at) < SAME_REPLY_MS
    );
    if (withBot) return false;
  }
  for (let i = index - 1; i >= 0; i--) {
    if (chat[i].from === "them") return line.at - chat[i].at > AUTO_REPLY_GAP_MS;
  }
  return true;
}

export function lastTeamMessageAt(chat: ChatLine[], botTexts: Set<string>): number | null {
  for (let i = chat.length - 1; i >= 0; i--) {
    if (isTeamMessage(chat, i, botTexts)) return chat[i].at;
  }
  return null;
}

export function decideReply(chat: ChatLine[], botTexts: Set<string>, now: number): ChatDecision {
  if (chat.length === 0) return { answer: false, reason: "empty" };
  const last = chat[chat.length - 1];
  if (last.from === "us") return { answer: false, reason: "answered" };
  if (now - last.at > REPLY_WINDOW_MS) return { answer: false, reason: "window_closed" };

  const team = lastTeamMessageAt(chat, botTexts);
  if (team !== null && now - team < TEAM_HOLD_MS) return { answer: false, reason: "team_active" };

  let start = chat.length;
  while (start > 0 && chat[start - 1].from === "them") start--;
  const unanswered = chat.slice(start);
  if (!unanswered.some((l) => l.text)) return { answer: false, reason: "no_text" };
  return { answer: true, lastInboundAt: last.at, unanswered };
}

/** A follow-up goes out once, 18 to 23 hours after they went quiet on an answer of ours. */
export const FOLLOW_UP_AFTER_MS = 18 * 60 * 60 * 1000;

export type FollowUpDecision =
  | { send: true; lastInboundAt: number }
  | { send: false; reason: "empty" | "they_wrote" | "too_early" | "window_closed" | "team_active" };

export function decideFollowUp(chat: ChatLine[], botTexts: Set<string>, now: number): FollowUpDecision {
  if (chat.length === 0) return { send: false, reason: "empty" };
  if (chat[chat.length - 1].from === "them") return { send: false, reason: "they_wrote" };
  const lastThem = [...chat].reverse().find((l) => l.from === "them");
  if (!lastThem) return { send: false, reason: "empty" };
  if (now - lastThem.at > REPLY_WINDOW_MS) return { send: false, reason: "window_closed" };
  if (now - lastThem.at < FOLLOW_UP_AFTER_MS) return { send: false, reason: "too_early" };
  const team = lastTeamMessageAt(chat, botTexts);
  if (team !== null && team > lastThem.at) return { send: false, reason: "team_active" };
  return { send: true, lastInboundAt: lastThem.at };
}

/** The chat as the model reads it. Times are IST. */
export function transcript(chat: ChatLine[], botTexts: Set<string>, maxLines = 40): string {
  const lines = chat.slice(-maxLines);
  const offset = chat.length - lines.length;
  return lines
    .map((l, i) => {
      const who =
        l.from === "them" ? "THEM" : isTeamMessage(chat, offset + i, botTexts) ? "US (team member)" : "US (automatic)";
      const body = [l.text, ...l.media.map((m) => `[${m}]`)].filter(Boolean).join(" ") || "[empty]";
      return `${who} · ${istTime(l.at)}: ${body}`;
    })
    .join("\n");
}

export function istTime(ms: number): string {
  return new Date(ms).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
