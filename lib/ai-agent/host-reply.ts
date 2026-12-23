/**
 * What hosts and partners get on Instagram and Facebook (team, 23 Dec 2026): two fixed messages, word for word, and never
 * our number. The model only says how far the chat is (`host_step`); the code picks the text, so no closing line, link or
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

/** Our first message to hosts: "we're expanding Kaafila's network of Community Hosts through a paid programme". */
const OUTREACH = /network of community hosts|community hosts? (?:through a paid )?programme/i;
const isOutreach = (l: ChatLine) => l.from === "us" && OUTREACH.test(l.text);

/** Pure: we wrote to them first as a possible host, so even a bare "Hello" is a host's. */
export const invitedAsHost = (chat: ChatLine[]) => chat.some(isOutreach);

/** Pure: our invitation goes out to many people at once. It is not a team member busy in this chat, so it never holds the agent back. */
export function withOutreach(botTexts: Set<string>, chat: ChatLine[]): Set<string> {
  return new Set([...botTexts, ...chat.filter(isOutreach).map((l) => normalizeText(l.text))]);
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
  step: AgentAnswer["host_step"],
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
