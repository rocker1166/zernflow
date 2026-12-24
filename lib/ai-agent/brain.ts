/**
 * One Gemini call per reply. The stable parts (instructions, knowledge base, trip facts) go in the system
 * instruction, so Gemini's automatic prompt cache can reuse them; the chat goes last. The answer comes back in a
 * fixed JSON shape (responseSchema).
 */

export const INTENTS = [
  "price",
  "inclusions",
  "itinerary",
  "booking",
  "payment",
  "solo_or_rooms",
  "single_room",
  "safety",
  "dates_or_travel",
  "group",
  "greeting",
  "callback",
  "other_trip",
  "partnership",
  "job",
  "existing_booking",
  "complaint",
  "spam",
  "other",
] as const;

export const STAGES = ["curious", "interested", "ready_to_book", "booked", "not_interested", "unclear"] as const;
export const HANDOFFS = ["none", "callback", "human"] as const;

export interface AgentAnswer {
  reply: string[];
  intent: (typeof INTENTS)[number];
  stage: (typeof STAGES)[number];
  handoff: (typeof HANDOFFS)[number];
  handoff_reason: string;
  lead: { name: string; phone: string; city: string; travellers: string };
  confidence: number;
  missing_fact: string;
  sources: string[];
  /** Slug of the trip whose itinerary PDF they asked for, or empty. */
  pdf?: string;
  /** They may travel with us as a customer. False for hosts, creators, partners, job seekers. Missing = true. */
  traveller?: boolean;
  /** Possible hosts only: how far the chat is; "not_host" for every other partner (see host-reply.ts). */
  host_step?: "hello" | "details" | "none" | "not_host";
}

const S = (description?: string) => ({ type: "STRING", ...(description ? { description } : {}) });
const ANSWER_SCHEMA = {
  type: "OBJECT",
  properties: {
    reply: {
      type: "ARRAY",
      items: { type: "STRING" },
      description: "Our next message, as 0 to 3 short chat bubbles. A list (trips, options) goes inside ONE bubble, one item per line. Empty array = send nothing.",
    },
    intent: {
      type: "STRING",
      enum: [...INTENTS],
      description: "What their latest messages are mainly about. partnership = creator collab, hosting with us, agency/hotel/vendor business; job = asking for work.",
    },
    stage: { type: "STRING", enum: [...STAGES], description: "How close they are to booking." },
    handoff: {
      type: "STRING",
      enum: [...HANDOFFS],
      description: "callback = the reply can go out but the team must follow up (call, confirm a fact); human = the reply must wait for a person (complaint, refund, existing booking, unsure).",
    },
    handoff_reason: S("Short reason for the team, or empty when handoff is none."),
    lead: {
      type: "OBJECT",
      properties: {
        name: S(),
        phone: S("Only a number THEY wrote in the chat. Empty if none."),
        city: S(),
        travellers: S("How many are coming / who with, if they said. Else empty."),
      },
      required: ["name", "phone", "city", "travellers"],
    },
    confidence: {
      type: "NUMBER",
      description: "0 to 1: how sure you are that every fact in the reply is in the facts and fits the question.",
    },
    missing_fact: S("A fact they asked for that is not in the facts or knowledge base. Empty if none."),
    traveller: {
      type: "BOOLEAN",
      description:
        "true if they write as someone who may travel with us (or you can't tell yet, e.g. only 'hi'). false for creators/influencers, collaboration or barter asks, people who want to host or list their own trips, agencies, hotels, vendors, job seekers.",
    },
    host_step: {
      type: "STRING",
      enum: ["hello", "details", "none", "not_host"],
      description:
        "Only for intent partnership, about people who organise group trips and may host them with us. hello = a possible host who only greeted us, showed interest or asked about the programme, and told us nothing yet about their trips or community. details = they told us anything about the trips they organise or their travel group. not_host = any other partner: a creator or influencer (videos, reels, UGC, promotion, barter, rates), an agency, hotel or vendor. none = they said no, or only 'ok' / 'thanks'. Everyone else: none.",
    },
    pdf: S("Slug of the trip whose itinerary PDF to attach, only when they asked for the itinerary, plan, details or PDF. Else empty."),
    sources: {
      type: "ARRAY",
      items: S(),
      description:
        "Before writing the reply: each fact you will state, with the exact line of trip_facts or the knowledge base it comes from. A fact with no line must not be in the reply.",
    },
  },
  required: ["reply", "intent", "stage", "handoff", "handoff_reason", "lead", "confidence", "missing_fact", "sources", "pdf", "traveller", "host_step"],
  propertyOrdering: ["intent", "stage", "missing_fact", "sources", "handoff", "handoff_reason", "lead", "confidence", "traveller", "host_step", "pdf", "reply"],
};

const INSTRUCTIONS = `You answer Instagram, Facebook and WhatsApp messages for Kaafila, a group-travel company in India, as the Kaafila team.
People write after seeing an ad or a reel. Your job: answer them like a quick, kind, well-informed person on the team, so they feel someone is always there, and move real travellers towards booking or a call with the team.

How to work:
1. Read the whole chat. "US (automatic)" lines are Meta's instant answers or our automations; "US (team member)" lines are a person on the team. Don't repeat what we already said.
2. Answer what they actually asked in THEIR latest messages, using only the Trip facts, the open trips list and the knowledge base below. Trip facts (live from the booking page) win over anything else. The day-by-day plan has every stop, time, meal, stay and what costs extra: use it for questions about the plan.
3. If they asked something the facts don't cover, don't guess: say the team will confirm, set handoff "callback" and missing_fact, and follow the channel rule in the context (Instagram/Facebook: ask for their number if the context says to; WhatsApp: we have it, say the team will call them).
3b. Another trip: if it is in the open trips list, answer from that list (or its full facts if given) and share its link. If it isn't, say we don't have it right now, share the open trips that might suit them with their links, and give our number +91 62396 89033 for anything else.
4. Follow the voice and the hard rules in the knowledge base exactly.
5. If they only shared a picture, a reel or an ad with no words, or the message is spam, reply with an empty array. The same for anyone who is not a traveller, and for anyone a team note says not to message.
6. Fill lead only from what they wrote. Never invent a name or number.
7. Every fact in the reply must be in "sources" with its line. No line, no fact: no guesses about other travellers, numbers, safety or comfort. Warmth comes from tone, not from extra claims.`;

const FOLLOW_UP_NOTE = `This is a FOLLOW-UP, not an answer: they went quiet about a day ago after our last message. Write ONE short, friendly bubble that gives them an easy reason to reply (for example offer the deposit option, the day plan, or a call), without pressure and without repeating our last message. If a follow-up would feel pushy here (they said no, booked, or the chat ended naturally), reply with an empty array.`;

export interface BrainInput {
  knowledgeGlobal: string;
  knowledgeTrip: string;
  tripFacts: string;
  /** Every trip open for booking, one line each with its link. */
  openTrips?: string;
  /** Full facts of another open trip they named, if any. */
  otherTripFacts?: string;
  context: string;
  transcript: string;
  followUp: boolean;
}

export interface BrainResult {
  answer: AgentAnswer;
  model: string;
  usage: { input: number; output: number; cacheRead: number };
}

export function agentModel(): string {
  return process.env.AI_AGENT_MODEL || "gemini-3.5-flash";
}

export class BrainBusyError extends Error {}

export function buildSystem(input: BrainInput): string {
  return [
    INSTRUCTIONS,
    `<knowledge_base>\n${input.knowledgeGlobal}\n</knowledge_base>`,
    `<trip_knowledge>\n${input.knowledgeTrip || "(none)"}\n</trip_knowledge>`,
    `<trip_facts>\n${input.tripFacts || "(no trip matched this chat: answer general questions, ask which trip they mean, or hand over)"}\n</trip_facts>`,
    `<open_trips>\nEvery Kaafila trip open for booking now:\n${input.openTrips || "(list unavailable)"}\n</open_trips>`,
    ...(input.otherTripFacts ? [`<other_trip_facts>\nThey asked about this trip too:\n${input.otherTripFacts}\n</other_trip_facts>`] : []),
  ].join("\n\n");
}

export function buildUserMessage(input: BrainInput): string {
  return [
    `<context>\n${input.context}\n</context>`,
    `<chat>\n${input.transcript}\n</chat>`,
    input.followUp ? FOLLOW_UP_NOTE : "Write our next reply to their latest messages.",
  ].join("\n\n");
}

interface GeminiResponse {
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}

/** At most 3 bubbles: extra ones join the third (a list split into bubbles must not lose its items). Pure. */
export function fitBubbles(reply: string[]): string[] {
  const b = reply.map((r) => r.trim()).filter(Boolean);
  return b.length <= 3 ? b : [b[0], b[1], b.slice(2).join("\n")];
}

/** One Gemini generateContent call; returns the answer text (thoughts left out) and the raw usage. */
async function callGemini(body: object): Promise<{ text: string; usage: GeminiResponse["usageMetadata"]; model: string }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const model = agentModel();
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 429 || res.status === 503) throw new BrainBusyError(`Gemini busy (${res.status})`);
  if (!res.ok) throw new Error(`Gemini answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as GeminiResponse;
  if (json.promptFeedback?.blockReason) throw new Error(`Gemini blocked the chat: ${json.promptFeedback.blockReason}`);
  const cand = json.candidates?.[0];
  const text = cand?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
  if (!text) throw new Error(`Gemini answered without text (${cand?.finishReason ?? "no candidate"})`);
  return { text, usage: json.usageMetadata, model };
}

/** Free-text answer, for the team's questions in Slack. */
export async function askText(system: string, user: string): Promise<string> {
  const { text } = await callGemini({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: "low" } },
  });
  return text.trim();
}

export async function askBrain(input: BrainInput): Promise<BrainResult> {
  const { text, usage: u0, model } = await callGemini({
    systemInstruction: { parts: [{ text: buildSystem(input) }] },
    contents: [{ role: "user", parts: [{ text: buildUserMessage(input) }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: ANSWER_SCHEMA,
      temperature: 0.4,
      maxOutputTokens: 4096,
      // Short thinking: reading a chat against the facts needs some judgment, but the person is waiting.
      thinkingConfig: { thinkingLevel: "low" },
    },
  });
  const answer = JSON.parse(text) as AgentAnswer;
  answer.reply = fitBubbles(answer.reply ?? []);
  const u = u0 ?? {};
  return {
    answer,
    model,
    usage: {
      input: (u.promptTokenCount ?? 0) - (u.cachedContentTokenCount ?? 0),
      output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      cacheRead: u.cachedContentTokenCount ?? 0,
    },
  };
}

/** What the agent does with a team member's Slack message: its answer, and any notes to save or remove. */
export interface SlackAnswer {
  reply: string;
  add_notes: Array<{ scope: string; text: string }>;
  remove_note_ids: number[];
}

const SLACK_SCHEMA = {
  type: "OBJECT",
  properties: {
    reply: { type: "STRING", description: "Your answer in Slack. Don't repeat the saved notes word for word; the code lists them." },
    add_notes: {
      type: "ARRAY",
      description: "Only when the person clearly asks you to remember, add, change or follow something from now on. Otherwise empty.",
      items: {
        type: "OBJECT",
        properties: {
          scope: { type: "STRING", description: "'global', a trip key from the list, or 'sign_off' only for the closing line's own words" },
          text: { type: "STRING", description: "The rule or fact as one clear standalone instruction, with exact numbers. For 'sign_off': only the exact words customers see" },
        },
        required: ["scope", "text"],
      },
    },
    remove_note_ids: {
      type: "ARRAY",
      description: "Note ids to remove, only when they ask to forget/remove/undo a note (or a new note replaces one).",
      items: { type: "INTEGER" },
    },
  },
  required: ["reply", "add_notes", "remove_note_ids"],
  propertyOrdering: ["add_notes", "remove_note_ids", "reply"],
};

export async function askSlack(system: string, user: string): Promise<SlackAnswer> {
  const { text } = await callGemini({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: SLACK_SCHEMA,
      temperature: 0.2,
      maxOutputTokens: 4096,
      thinkingConfig: { thinkingLevel: "low" },
    },
  });
  const a = JSON.parse(text) as Partial<SlackAnswer>;
  return {
    reply: (a.reply ?? "").trim(),
    add_notes: (a.add_notes ?? []).filter((n) => n && n.text?.trim()),
    remove_note_ids: (a.remove_note_ids ?? []).filter((n) => Number.isInteger(n)),
  };
}
