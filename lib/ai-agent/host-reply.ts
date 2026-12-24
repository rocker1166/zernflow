/**
 * Who gets no answer from the agent, and what hosts get.
 *
 * The agent talks to travellers only (team, 24 Dec 2026): creators, agencies, hotels, vendors and job seekers get nothing,
 * a person on the team answers them. It had been asking creators for their number in the middle of a price talk.
 *
 * Hosts are the one exception, on Instagram and Facebook (team, 23 Dec 2026): two fixed messages, word for word, and never
 * our number. "hostReplies": false in routing.json turns that off too. The model only says how far the chat is (`host_step`); the code picks the text, so no closing line, link or
 * extra sentence can slip in. Everything else is for the team, who see the chat in Slack.
 */

import type { AgentAnswer } from "./brain";
import { normalizeText, type ChatLine } from "./chat";

export interface HostTexts {
  /** They told us about themselves. */
  details: string;
  /** They only said hello, or want to know more. */
  hello: string;
  /** They already gave their number. */
  thanks: string;
}

/** routing.json can replace any of these under "hostReplies". */
export const HOST_TEXTS: HostTexts = {
  details: "Thanks for the response please share your number our team will get in touch with you",
  hello: `Thanks for the response please answer in following format and share your number our team will get in touch with you

1. When was the last group trip you organised, and where did you take the group?
2. How many people were part of that trip?
3. How many active members do you currently have across WhatsApp, Telegram or other platforms?`,
  thanks: "Thanks for the response our team will get in touch with you",
};

const ASKS_NUMBER = " and share your number our team will get in touch with you";

/** The first message the team sends to people we want to work with: "We're reaching out from Kaafila...", "Greetings from Team Kaafila!". */
const OPENER = /\bwe.?re reaching out\b|\bgreetings from (?:team )?kaafila\b/i;
const HOST_WORDS = /\b(?:community|travel) hosts?\b/i;
const CREATOR_WORDS = /\bugc\b|\bcollaborat|\bcreators?\b|\bcontent purchase\b|\blicens|\breels?\b|\bad usage\b/i;

/** What an opening message of ours invites them to be, or null for any other line. */
function outreachKind(l: ChatLine): "host" | "creator" | null {
  if (l.from !== "us" || !OPENER.test(l.text)) return null;
  if (HOST_WORDS.test(l.text)) return "host";
  return CREATOR_WORDS.test(l.text) ? "creator" : null;
}
const isOutreach = (l: ChatLine) => outreachKind(l) !== null;

/** Pure: we wrote to them first, and as what. The newest invitation counts: some got a host one after a collab one. */
export function invitedAs(chat: ChatLine[]): "host" | "creator" | null {
  for (let i = chat.length - 1; i >= 0; i--) {
    const kind = outreachKind(chat[i]);
    if (kind) return kind;
  }
  return null;
}

/** Pure: our invitation goes out to many people at once. It is not a team member busy in this chat, so it never holds the agent back. */
export function withOutreach(botTexts: Set<string>, chat: ChatLine[]): Set<string> {
  return new Set([...botTexts, ...chat.filter(isOutreach).map((l) => normalizeText(l.text))]);
}

/** Pure: this person is not a traveller. Someone with a complaint or a booking is a customer, whatever the model ticked. */
export function isOutsider(a: Pick<AgentAnswer, "intent" | "traveller">, invitedHost: boolean): boolean {
  if (isHostAnswer(a, invitedHost) || a.intent === "job") return true;
  return a.traveller === false && a.intent !== "complaint" && a.intent !== "existing_booking" && a.intent !== "spam";
}

/** An invited host can still ask to join a trip, complain or look for work; these three say nothing of the kind. */
const OPEN_INTENTS = new Set<AgentAnswer["intent"]>(["greeting", "callback", "other"]);

/** Pure: this answer goes to a host or partner, not to a traveller or job seeker. */
export function isHostAnswer(a: Pick<AgentAnswer, "intent">, invited: boolean): boolean {
  return a.intent === "partnership" || (invited && OPEN_INTENTS.has(a.intent));
}

/** Whether we sent this text here before; its first words are enough, the team also sends shorter versions by hand. */
function alreadySent(chat: ChatLine[], text: string): boolean {
  const start = normalizeText(text).split(" ").slice(0, 6).join(" ");
  return chat.some((l) => l.from === "us" && normalizeText(l.text).startsWith(start));
}

/** Pure: the one message this host gets now, or nothing when they had it already or need no answer. */
export function hostReply(
  step: "hello" | "details" | "none",
  chat: ChatLine[],
  gaveNumber: boolean,
  custom: Partial<HostTexts> = {}
): string[] {
  const texts = { ...HOST_TEXTS, ...custom };
  if (step === "none" && !gaveNumber) return [];
  const askedQuestions = alreadySent(chat, texts.hello);
  // "ok" or another hello after the questions: they know what we need.
  if (step === "hello" && askedQuestions && !gaveNumber) return [];
  let text = step === "hello" && !askedQuestions ? texts.hello : texts.details;
  // Never ask for a number they already gave.
  if (gaveNumber) text = text === texts.hello ? text.replace(ASKS_NUMBER, "") : texts.thanks;
  return alreadySent(chat, text) ? [] : [text];
}
