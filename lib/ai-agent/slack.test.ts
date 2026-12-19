import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toMrkdwn, verifySlack } from "./slack";
import { isLead, leadCard, turnLine, type LeadTurn } from "./slack-leads";
import { nextReportAt, renderReport, summarize, type ReplyRow } from "./report";
import type { AgentAnswer } from "./brain";

const answer = (over: Partial<AgentAnswer> = {}): AgentAnswer => ({
  reply: ["Single room is possible.", "Team will call you."],
  intent: "single_room",
  stage: "interested",
  handoff: "callback",
  handoff_reason: "single room price",
  lead: { name: "", phone: "9800000001", city: "Pune", travellers: "2 friends" },
  confidence: 1,
  missing_fact: "",
  sources: [],
  ...over,
} as AgentAnswer);

describe("slack signing", () => {
  it("accepts Slack's signature and refuses a forged or stale one", () => {
    process.env.SLACK_SIGNING_SECRET = "s3cret";
    const ts = String(Math.floor(Date.now() / 1000));
    const body = '{"type":"event_callback"}';
    const sig = `v0=${createHmac("sha256", "s3cret").update(`v0:${ts}:${body}`).digest("hex")}`;
    expect(verifySlack(body, ts, sig)).toBe(true);
    expect(verifySlack(body + " ", ts, sig)).toBe(false);
    expect(verifySlack(body, String(Number(ts) - 600), sig)).toBe(false);
  });

  it("turns model markdown into Slack markup", () => {
    expect(toMrkdwn("**3 leads** see [chat](https://x.y/z)\n## Today")).toBe("*3 leads* see <https://x.y/z|chat>\n*Today*");
  });
});

describe("lead threads", () => {
  const turn = (a: AgentAnswer, thread: string | null = null): LeadTurn => ({
    conversationId: "c1",
    slackThreadTs: thread,
    platform: "instagram",
    name: "Asha",
    adTitle: "C_Solo-Not-Alone_IG",
    tripName: "Kashmir in Winter",
    theirNumber: null,
    theirMessage: "single room price?",
    answer: a,
    status: "sent",
    problems: [],
  });

  it("a curious chat is not a lead until it has a thread", () => {
    const plain = answer({ handoff: "none", lead: { name: "", phone: "", city: "", travellers: "" }, stage: "curious" });
    expect(isLead(turn(plain))).toBe(false);
    expect(isLead(turn(plain, "123.4"))).toBe(true);
    expect(isLead(turn(answer({ handoff: "none", stage: "ready_to_book" })))).toBe(true);
  });

  it("the card pings the channel for a call and carries the facts", () => {
    const card = leadCard(turn(answer()));
    expect(card).toContain("<!here> *New WARM lead: Asha* on instagram, :telephone_receiver: wants a call: single room price");
    expect(card).toContain("*Number:* 9800000001");
    expect(card).toContain("*Who's coming:* 2 friends");
    expect(card).toContain("dashboard/inbox?c=c1|Open the chat in ZernFlow>");
  });

  it("the card says hot, warm or booked", () => {
    expect(leadCard(turn(answer({ stage: "ready_to_book" })))).toContain("*New HOT lead: Asha*");
    expect(leadCard(turn(answer({ stage: "unclear" })))).toContain("*New WARM lead: Asha*");
    expect(leadCard(turn(answer({ stage: "booked" })))).toContain("*New message from a booked traveller: Asha*");
  });

  it("a held reply says why", () => {
    const t = { ...turn(answer()), status: "held" as const, problems: ['claims "anytime"'] };
    expect(turnLine(t)).toContain('*AI held this for you* (claims "anytime")');
    expect(turnLine(t)).toContain("> Single room is possible.");
  });
});

describe("daily report", () => {
  const row = (over: Partial<ReplyRow>): ReplyRow => ({
    id: Math.random().toString(),
    conversation_id: "c1",
    status: "sent",
    kind: "reply",
    intent: "price",
    stage: "interested",
    handoff: "none",
    handoff_reason: null,
    lead: null,
    notes: [],
    messages: ["hi"],
    their_message: "price?",
    trip_key: "kashmir-jan-2027",
    input_tokens: 7000,
    output_tokens: 500,
    created_at: new Date().toISOString(),
    conversations: { platform: "instagram", ad_title: "B_Price", contacts: { display_name: "Asha" } },
    ...over,
  });

  it("counts chats once and lists who to call", () => {
    const s = summarize([
      row({ conversation_id: "c1", handoff: "callback", handoff_reason: "single room", lead: { phone: "9800000000" } }),
      row({ conversation_id: "c1" }),
      row({ conversation_id: "c2", status: "draft", notes: ["low confidence (0.4)", "missing fact: pets allowed?"] }),
      row({ conversation_id: "c3", status: "failed", handoff: "human", handoff_reason: "refund" }),
    ]);
    expect(s.chats).toBe(3);
    expect(s.sent).toBe(2);
    expect(s.held).toBe(1);
    expect(s.failed).toBe(1);
    expect(s.callbacks).toHaveLength(1);
    expect(s.needPerson[0].reason).toBe("refund");
    expect(s.missingFacts).toEqual(["pets allowed?"]);
    const text = renderReport(s, "Today");
    expect(text).toContain("To call (1)");
    expect(text).toContain("pets allowed?");
  });

  it("counts each chat once as hot, warm or cold by its newest turn, and the links sent", () => {
    const link = ["Book here: https://kaafila.club/trip/kashmir-in-winter-iha9?utm_source=instagram"];
    const s = summarize([
      row({ conversation_id: "c1", stage: "ready_to_book", messages: link }),
      row({ conversation_id: "c1", stage: "curious", messages: link }),
      row({ conversation_id: "c2", stage: "interested" }),
      row({ conversation_id: "c3", stage: "not_interested", lead: { phone: "9800000000" } }),
      row({ conversation_id: "c4", stage: "unclear" }),
      row({ conversation_id: "c5", stage: "booked" }),
      row({ conversation_id: "c6", stage: "ready_to_book", status: "draft", messages: link }),
    ]);
    expect(s.types).toEqual({ hot: 2, warm: 1, cold: 2, booked: 1 });
    expect(s.linksShared).toBe(1);
    expect(renderReport(s, "Today")).toContain("*Leads:* 2 hot · 1 warm · 2 cold · 1 already booked");
  });

  it("books the report for 21:00 IST", () => {
    // 17 Dec 2026 10:00 IST -> same day 21:00 IST (15:30 UTC); 22:00 IST -> next day
    expect(nextReportAt(Date.UTC(2026, 11, 17, 4, 30)).toISOString()).toBe("2026-12-17T15:30:00.000Z");
    expect(nextReportAt(Date.UTC(2026, 11, 17, 16, 30)).toISOString()).toBe("2026-12-18T15:30:00.000Z");
  });
});
