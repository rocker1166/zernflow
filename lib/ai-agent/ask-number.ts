/**
 * Getting the person's number is the main goal on Instagram and Facebook (Suman, 19 Dec 2026): every reply answers, then
 * ends by asking for it, right before our own number. Whether to ask again is counted here, not left to the model.
 */

import type { ChatLine } from "./chat";

export const MAX_ASKS = 3;

/** "share your WhatsApp number", "apna number bhej do", "what's your number?" in one of our messages. */
const ASK =
  /\b(?:share|send|give|drop|leave|have|get|tell|confirm|what(?:['’]?s| is))\b[^.?!\n]{0,40}\b(?:number|no\.|contact)\b|\b(?:apna|aapka|apka)\b[^.?!\n]{0,30}\bnumber\b|\bnumber\s+(?:share|send|bhej|bata|de|do|dena|mil)\w*\b/i;

/** Pure: how many of our messages so far asked for their number. */
export function timesAsked(chat: ChatLine[]): number {
  return chat.filter((l) => l.from === "us" && ASK.test(l.text ?? "")).length;
}

/** The line in the context that tells the model what to do about the number this time. Pure. */
export function numberRule(chat: ChatLine[], theyGaveIt: boolean): string {
  if (theyGaveIt) return "Their number: they already gave it. Never ask for it again.";
  const asked = timesAsked(chat);
  if (asked >= MAX_ASKS) return `Their number: not given, and we already asked ${asked} times. Don't ask in this reply.`;
  return `Their number: not given yet, we asked ${asked === 0 ? "never" : asked === 1 ? "once" : `${asked} times`} so far. END this reply by asking for their WhatsApp number, in new words, with a reason that fits what they just said. Don't ask only if they said no, want to be answered here only, have a complaint or already booked.`;
}
