/**
 * Tells an instruction to the agent ("Always add this message to ...") from words meant for customers. On 19 Dec 2026
 * such an instruction was saved as the closing line and went out word for word, so it is checked in three places: when
 * a note is saved, when the closing line is picked, and in the guard on every reply.
 */

const THING = "(?:message|line|text|sentence|words?|note|reply)";

/** Phrases only our own team would write. Never right in a message to a customer. */
const TEAM_TALK = new RegExp(
  [
    `\\b(?:add|append|include|send|use|write|put|say|attach|paste)\\s+(?:this|the following|these|below)\\s+(?:\\w+\\s+)?${THING}\\b`,
    "\\b(?:repl(?:y|ies)|respon(?:se|ses|d)|messages?|send|sent)\\s+to\\s+(?:(?:the|all|every|our|new|any)\\s+)*(?:leads?|customers?|users?)\\b",
    `\\b(?:first|second|third|last|every|each)\\s+(?:message|bubble|reply)\\s+(?:in|of|to)\\b`,
    "\\b(?:closing line|sign[- ]?off|team notes?|knowledge base)\\b",
  ].join("|"),
  "i"
);

/** An order to the agent at the start: "Always mention ...", "Don't say ...". "Tell us your dates!" is for customers. */
const ORDER =
  /^\W*(?:please\s+)?(?:(?:always|never|don['’]?t|do not|only|remember to|make sure to|from now on,?)\s+)*(?:add|append|include|send|say|write|use|put|reply|respond|mention|tell|ask|remember|remove|stop|change|end)\s+(?!us\b)/i;

/** Pure: talks like our team to the agent, anywhere in the text. */
export function hasTeamTalk(text: string): boolean {
  return TEAM_TALK.test(text);
}

/** Pure: an instruction to follow, not words to show. */
export function isInstruction(text: string): boolean {
  return ORDER.test(text) || hasTeamTalk(text);
}
