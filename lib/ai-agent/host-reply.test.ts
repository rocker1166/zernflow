import { describe, expect, it } from "vitest";
import type { AgentAnswer } from "./brain";
import { decideReply, type ChatLine } from "./chat";
import { HOST_TEXTS, hostReply, invitedAs, isHostAnswer, isOutsider, withOutreach } from "./host-reply";
import { finishReply, review, type Prepared } from "./prepare";

const NOW = Date.parse("2026-12-23T10:00:00Z");
const chat = (...lines: [ChatLine["from"], string][]): ChatLine[] =>
  lines.map(([from, text], i) => ({ from, text, at: NOW - (lines.length - i) * 60_000, media: [] }));
const INVITE = "Hello We’re reaching out because we’re expanding Kaafila’s network of Community Hosts through a paid programme. You keep the profits.";

describe("the fixed messages to hosts", () => {
  it("hello gets the three questions, details gets the number ask, word for word", () => {
    expect(hostReply("hello", chat(["us", INVITE], ["them", "Hello"]), false)).toEqual([HOST_TEXTS.hello]);
    expect(hostReply("details", chat(["us", INVITE], ["them", "We took 20 people to Spiti"]), false)).toEqual([HOST_TEXTS.details]);
  });

  it("never carries a number of ours", () => {
    for (const t of Object.values(HOST_TEXTS)) expect(t).not.toMatch(/\d{5}/);
  });

  it("says each thing once, also when the team sent it by hand", () => {
    const asked = chat(["them", "Hello"], ["us", "Thanks for the response please answer in following format 1. When was the last group trip"], ["them", "ok"]);
    expect(hostReply("hello", asked, false)).toEqual([]);
    expect(hostReply("details", asked, false)).toEqual([HOST_TEXTS.details]);
    expect(hostReply("details", [...asked, ...chat(["us", HOST_TEXTS.details], ["them", "also Goa"])], false)).toEqual([]);
    expect(hostReply("none", asked, false)).toEqual([]);
  });

  it("never asks for a number they gave", () => {
    expect(hostReply("details", chat(["them", "9800000001"]), true)).toEqual([HOST_TEXTS.thanks]);
    const [text] = hostReply("hello", chat(["them", "Hi, 9800000001"]), true);
    expect(text).not.toContain("share your number");
    expect(text).toContain("1. When was the last group trip");
    expect(hostReply("none", chat(["us", HOST_TEXTS.thanks], ["them", "ok"]), true)).toEqual([]);
  });
});

describe("who is a host", () => {
  it("anyone we invited who only says hello, but not when they ask for a trip", () => {
    expect(invitedAs(chat(["us", INVITE], ["them", "Hello"]))).toBe("host");
    expect(invitedAs(chat(["them", "Hello"]))).toBeNull();
    expect(isHostAnswer({ intent: "greeting" }, true)).toBe(true);
    expect(isHostAnswer({ intent: "price" }, true)).toBe(false);
    expect(isHostAnswer({ intent: "greeting" }, false)).toBe(false);
    expect(isHostAnswer({ intent: "partnership" }, false)).toBe(true);
    expect(isHostAnswer({ intent: "job" }, true)).toBe(false);
  });

  it("our invitation is not a team member in the chat: a quick hello still gets an answer", () => {
    const quick = chat(["us", INVITE], ["them", "Hello"]);
    expect(decideReply(quick, new Set(), NOW).answer).toBe(false);
    expect(decideReply(quick, withOutreach(new Set(), quick), NOW).answer).toBe(true);
  });
});

describe("only travellers get an answer", () => {
  const UGC = "Hey We’re reaching out from Kaafila, a travel app that helps people discover and book group trips. We’d love to collaborate with you on a paid UGC project.";
  const TRAVEL_HOST = "Hi! Greetings from Team Kaafila! We’d love to explore a potential collaboration with you as a Travel Host at Kaafila.";
  const CONTENT = "Hi! Greetings from Team Kaafila! We’d love to invite you to be a part of the Kaafila Content Purchase programme.";

  it("tells an invited creator from an invited host; the newest invitation counts", () => {
    expect(invitedAs(chat(["us", UGC], ["them", "My charges would be 2000"]))).toBe("creator");
    expect(invitedAs(chat(["us", CONTENT], ["them", "Hi"]))).toBe("creator");
    expect(invitedAs(chat(["us", TRAVEL_HOST], ["them", "Can we discuss further"]))).toBe("host");
    expect(invitedAs(chat(["us", UGC], ["us", INVITE], ["them", "Hello"]))).toBe("host");
    expect(invitedAs(chat(["us", INVITE], ["us", UGC], ["them", "Hello"]))).toBe("creator");
  });

  it("never mistakes our answers to travellers, or their own words, for an invitation", () => {
    expect(invitedAs(chat(["them", "Hi"], ["us", "Hey! Thanks for reaching out. Your host Kirti is a travel creator."]))).toBeNull();
    expect(invitedAs(chat(["them", "We’re reaching out for a UGC collaboration"]))).toBeNull();
  });

  it("creators, partners and job seekers are not travellers; a customer with a problem always is", () => {
    expect(isOutsider({ intent: "partnership", traveller: false }, false)).toBe(true);
    expect(isOutsider({ intent: "job", traveller: false }, false)).toBe(true);
    expect(isOutsider({ intent: "price", traveller: false }, false)).toBe(true);
    expect(isOutsider({ intent: "price", traveller: true }, true)).toBe(false);
    expect(isOutsider({ intent: "greeting", traveller: true }, false)).toBe(false);
    expect(isOutsider({ intent: "complaint", traveller: false }, false)).toBe(false);
    expect(isOutsider({ intent: "existing_booking", traveller: false }, false)).toBe(false);
  });
});

describe("finishReply", () => {
  const SIGN_OFF = "Call or WhatsApp us on +91 62396 89033.";
  const prepared = (over: Partial<Prepared> = {}) =>
    ({
      platform: "instagram", signOff: SIGN_OFF, invitedHost: true, hostTexts: {}, chat: chat(["us", INVITE], ["them", "Hello"]),
      theirPhones: new Set(), pdfs: [], sentPdfs: [], tripSlug: "", opening: true, allowedAmounts: new Set(), input: { followUp: false }, ...over,
    }) as unknown as Prepared;
  const answer = (over: Partial<AgentAnswer> = {}) =>
    ({
      reply: ["Hey! Call us on +91 62396 89033"], intent: "partnership", handoff: "human", handoff_reason: "", confidence: 0.3,
      missing_fact: "payout", lead: { name: "", phone: "", city: "", travellers: "" }, host_step: "hello", ...over,
    }) as AgentAnswer;

  it("a host gets only the fixed text, with no closing line, and it goes out", () => {
    const a = answer();
    expect(finishReply(a, prepared())).toEqual([]);
    expect(a.reply).toEqual([HOST_TEXTS.hello]);
    expect(a.handoff).toBe("callback");
    expect(review(a, prepared())).toEqual([]);
  });

  it("a bare greeting from an invited host counts as hello whatever the model says", () => {
    const a = answer({ intent: "greeting", host_step: "none" });
    finishReply(a, prepared());
    expect(a.reply).toEqual([HOST_TEXTS.hello]);
  });

  it("a creator, a job seeker, or any partner on WhatsApp gets nothing, and the team is told", () => {
    const creator = answer({ host_step: "not_host" });
    expect(finishReply(creator, prepared({ invitedHost: false }))).toEqual([]);
    expect(creator.reply).toEqual([]);
    expect(creator.handoff).toBe("callback");
    const job = answer({ intent: "job", host_step: "none" });
    finishReply(job, prepared({ invitedHost: false }));
    expect(job.reply).toEqual([]);
    expect(job.intent).toBe("job");
    const wa = answer({ host_step: "details" });
    finishReply(wa, prepared({ platform: "whatsapp" }));
    expect(wa.reply).toEqual([]);
  });

  it("someone we invited to host stays a host, and hostReplies: false silences hosts too", () => {
    const a = answer({ host_step: "not_host" });
    finishReply(a, prepared());
    expect(a.reply).toEqual([HOST_TEXTS.details]);
    const off = answer();
    finishReply(off, prepared({ hostTexts: false }));
    expect(off.reply).toEqual([]);
  });

  it("no day-later nudge to hosts, and travellers keep the closing line", () => {
    const later = answer();
    finishReply(later, prepared({ input: { followUp: true } as Prepared["input"] }));
    expect(later.reply).toEqual([]);
    const t = answer({ intent: "price", reply: ["Hello there."], traveller: true });
    finishReply(t, prepared({ invitedHost: false }));
    expect(t.reply.join("\n")).toContain(SIGN_OFF);
  });
});
