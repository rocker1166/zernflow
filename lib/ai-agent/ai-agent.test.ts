import { describe, expect, it } from "vitest";
import { decideFollowUp, decideReply, normalizeText, toChat, transcript, type ChatLine } from "./chat";
import { checkReply, rupeeAmounts } from "./guard";
import { indianNumbers } from "@/lib/phone";
import { frontMatter, pickTrip } from "./knowledge";
import { renderTripFacts, tripAmounts, type TripView } from "./trip-facts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-17T12:00:00Z");
const them = (minsAgo: number, text: string, media: string[] = []): ChatLine => ({ from: "them", at: NOW - minsAgo * MIN, text, media });
const us = (minsAgo: number, text: string): ChatLine => ({ from: "us", at: NOW - minsAgo * MIN, text, media: [] });

describe("decideReply", () => {
  it("answers their unanswered question", () => {
    const d = decideReply([them(5, "Is lunch included?")], new Set(), NOW);
    expect(d.answer).toBe(true);
  });

  it("leaves a chat alone when we already answered (Meta instant reply)", () => {
    const chat = [them(5, "What's the price?"), { ...us(5, "₹21,999 + GST"), at: NOW - 5 * MIN + 2000 }];
    expect(decideReply(chat, new Set(), NOW)).toEqual({ answer: false, reason: "answered" });
  });

  it("answers a free question after Meta's instant answer", () => {
    const chat = [
      them(10, "What's the price?"),
      { ...us(10, "₹21,999 + GST"), at: NOW - 10 * MIN + 2000 },
      them(1, "Is lunch included?"),
    ];
    const d = decideReply(chat, new Set(), NOW);
    expect(d.answer).toBe(true);
    if (d.answer) expect(d.unanswered.map((l) => l.text)).toEqual(["Is lunch included?"]);
  });

  it("stays out when a person on the team wrote in the last 6 hours", () => {
    const chat = [them(120, "Single room?"), us(60, "Please share your number"), them(2, "Tell me here only")];
    expect(decideReply(chat, new Set(), NOW)).toEqual({ answer: false, reason: "team_active" });
  });

  it("does not count our flow or AI texts as the team", () => {
    const chat = [them(120, "Single room?"), us(60, "Please share your number"), them(2, "Tell me here only")];
    expect(decideReply(chat, new Set([normalizeText("Please  share your number")]), NOW).answer).toBe(true);
  });

  it("comes back after the team has been quiet for 6 hours", () => {
    const chat = [them(9 * 60, "Hi"), us(7 * 60, "Hello!"), them(2, "Price?")];
    expect(decideReply(chat, new Set(), NOW).answer).toBe(true);
  });

  it("does not answer outside the 24-hour window", () => {
    expect(decideReply([them(24 * 60, "hello")], new Set(), NOW)).toEqual({ answer: false, reason: "window_closed" });
  });

  it("does not answer a shared ad with no words", () => {
    expect(decideReply([them(1, "", ["share"])], new Set(), NOW)).toEqual({ answer: false, reason: "no_text" });
  });
});

describe("decideFollowUp", () => {
  it("follows up once they have been quiet 18 to 23 hours", () => {
    const chat = [them(20 * 60, "Price?"), { ...us(20 * 60, "₹21,999"), at: NOW - 20 * HOUR + 60_000 }];
    expect(decideFollowUp(chat, new Set([normalizeText("₹21,999")]), NOW)).toEqual({
      send: true,
      lastInboundAt: NOW - 20 * HOUR,
    });
  });

  it("does not follow up too early, too late, or when they wrote", () => {
    const early = [them(60, "Price?"), us(59, "x")];
    expect(decideFollowUp(early, new Set(["x"]), NOW)).toMatchObject({ send: false, reason: "too_early" });
    const late = [them(24 * 60, "Price?"), us(23 * 60, "x")];
    expect(decideFollowUp(late, new Set(["x"]), NOW)).toMatchObject({ send: false, reason: "window_closed" });
    expect(decideFollowUp([them(20 * 60, "Price?")], new Set(), NOW)).toMatchObject({ send: false, reason: "they_wrote" });
  });

  it("does not follow up after a person on the team answered", () => {
    const chat = [them(20 * 60, "Price?"), us(19 * 60, "Sent you the plan on WhatsApp")];
    expect(decideFollowUp(chat, new Set(), NOW)).toMatchObject({ send: false, reason: "team_active" });
  });
});

describe("toChat and transcript", () => {
  it("orders oldest first, drops deleted, and labels who wrote", () => {
    const chat = toChat([
      { message: "Is lunch included?", direction: "incoming", createdAt: "2026-12-17T11:58:00Z" },
      { message: "gone", direction: "incoming", createdAt: "2026-12-17T11:57:00Z", isDeleted: true },
      { message: "Price?", direction: "incoming", createdAt: "2026-12-17T11:50:00Z" },
      { message: "₹21,999", direction: "outgoing", createdAt: "2026-12-17T11:50:02Z" },
    ]);
    expect(chat.map((l) => l.text)).toEqual(["Price?", "₹21,999", "Is lunch included?"]);
    const t = transcript(chat, new Set());
    expect(t).toContain("THEM");
    expect(t).toContain("US (automatic)");
  });
});

describe("guard", () => {
  const input = {
    allowedAmounts: new Set([21999, 24999, 23099, 26249, 5000]),
    allowedHosts: ["kaafila.club", "wa.me"],
  };

  it("finds rupee amounts in the usual spellings", () => {
    expect(rupeeAmounts("₹21,999 + GST, Rs 5000 deposit, 24,999/- double, 1,25,000 total")).toEqual([
      21999, 5000, 24999, 125000,
    ]);
    expect(rupeeAmounts("23-29 Jan 2027, 12 travellers")).toEqual([]);
  });

  it("finds Indian phone numbers", () => {
    expect(indianNumbers("call +91 62396 89033 or 9800000001")).toEqual(["6239689033", "9800000001"]);
  });

  it("passes a clean reply", () => {
    expect(checkReply(["₹21,999 + 5% GST in triple. Book: https://kaafila.club/trip/x"], input)).toEqual([]);
  });

  it("stops made-up prices, other numbers, foreign links and banned words", () => {
    const problems = checkReply(
      ["Single room is ₹32,999.", "Call 9876543210", "See https://evil.example.com", "Free cancellation till Jan!"],
      input
    );
    expect(problems.join(" | ")).toMatch(/32,999/);
    expect(problems.join(" | ")).toMatch(/9876543210/);
    expect(problems.join(" | ")).toMatch(/evil.example.com/);
    expect(problems.join(" | ")).toMatch(/free cancellation/);
  });

  it("stops claims we can't back", () => {
    expect(checkReply(["Yes, completely safe!"], input)).toEqual(['claims "completely safe"']);
    expect(checkReply(["Most of our group comes solo."], input)[0]).toMatch(/most of our group/i);
    expect(checkReply(["Call us anytime"], input)).toEqual(['claims "anytime"']);
    expect(checkReply(["Kirti is with the group the whole time."], input)).toEqual([]);
    expect(checkReply(["Snow is guaranteed!"], input)).toEqual(['claims "guaranteed"']);
    expect(checkReply(["Snowfall can't be guaranteed, it depends on the weather."], input)).toEqual([]);
    expect(checkReply(["We cannot guarantee snow."], input)).toEqual([]);
    expect(checkReply(["Snow ki guarantee nahi hai."], input)).toEqual([]);
    expect(checkReply(["We can't guarantee snow, but fun is guaranteed."], input)).toEqual(['claims "guaranteed"']);
  });

  it("lets them hear their own number back", () => {
    expect(checkReply(["We'll call you on 9800000001."], { ...input, theirPhones: new Set(["9800000001"]) })).toEqual([]);
  });
});

describe("knowledge", () => {
  const routing = {
    default: "kashmir",
    ads: { "111": "spiti" },
    adTitleWords: { kirti: "kashmir" },
    messageWords: { spiti: "spiti" },
  };
  const known = new Set(["kashmir", "spiti"]);

  it("picks the trip by ad id, then ad name, then their words, then default", () => {
    expect(pickTrip(routing, known, { adId: "111", adTitle: "Kirti", theirText: "" })).toBe("spiti");
    expect(pickTrip(routing, known, { adId: "999", adTitle: "A2_Kirti-Kashmir", theirText: "" })).toBe("kashmir");
    expect(pickTrip(routing, known, { theirText: "what about SPITI?" })).toBe("spiti");
    expect(pickTrip(routing, known, { theirText: "hi" })).toBe("kashmir");
    expect(pickTrip({ default: "gone" }, known, { theirText: "hi" })).toBeNull();
  });

  it("reads front matter", () => {
    expect(frontMatter("---\nslug: kashmir-in-winter-iha9\nname: Kashmir\n---\n# x")).toEqual({
      slug: "kashmir-in-winter-iha9",
      name: "Kashmir",
    });
  });
});

describe("trip facts", () => {
  const trip: TripView = {
    slug: "kashmir-in-winter-iha9",
    title: "Kashmir in Winter",
    startDate: "2027-01-23",
    endDate: "2027-01-29",
    pricePaise: 2199900,
    gstBps: 500,
    seatsLeft: 12,
    groupMax: 12,
    bookingsOpen: true,
    priceOptions: [
      { label: "Triple sharing", pricePaise: 2199900, seatsLeft: 3 },
      { label: "Double sharing", pricePaise: 2499900, seatsLeft: 10 },
    ],
    deposit: { perSeatFromPaise: 500000, balanceDueAt: "2026-12-24T18:29:59.999Z", available: true },
    inclusions: ["Breakfast and dinner every day"],
    exclusions: ["Lunches and drinks"],
  };

  it("renders prices with GST, seats, deposit and the tracked booking link", () => {
    const f = renderTripFacts(trip, "instagram", new Date(NOW));
    expect(f).toContain("Triple sharing: ₹21,999 + 5% GST (₹23,099 with GST), 3 seats left");
    expect(f).toContain("Deposit: lock a seat with ₹5,000 per seat");
    expect(f).toContain("https://kaafila.club/trip/kashmir-in-winter-iha9?utm_source=instagram&utm_medium=dm&utm_campaign=ai-agent");
    expect(f).toContain("Not included:\n- Lunches and drinks");
  });

  it("says when bookings are closed", () => {
    expect(renderTripFacts({ ...trip, bookingsOpen: false }, "instagram")).toContain("Bookings: CLOSED");
  });

  it("allows exactly the prices, prices with GST, and the deposit", () => {
    expect(tripAmounts(trip).sort()).toEqual([21999, 23099, 24999, 26249, 5000].sort());
  });
});

describe("team alert", () => {
  const a = {
    name: "Asha <b>",
    platform: "whatsapp",
    phone: "+91 98000 00000",
    handoff: "callback" as const,
    reason: "single room price",
    lastMessage: "Single room\nkitne ka?",
    conversationId: "abc",
  };

  it("keeps the WhatsApp template value on one line", async () => {
    const { alertText } = await import("./team-alert");
    process.env.NEXT_PUBLIC_APP_URL = "https://zf.test/";
    const t = alertText(a);
    expect(t).not.toMatch(/[\n\t]| {4}/);
    expect(t).toContain("https://zf.test/dashboard/inbox?c=abc");
  });

  it("reads team numbers with or without +91", async () => {
    const { alertNumbers } = await import("./team-alert");
    process.env.AI_AGENT_ALERT_NUMBERS = "+91 98000 00011, 9800000012, junk";
    expect(alertNumbers()).toEqual(["919800000011", "919800000012"]);
    delete process.env.AI_AGENT_ALERT_NUMBERS;
  });
});

describe("bubbles and totals", () => {
  it("keeps every item when the model splits a list", async () => {
    const { fitBubbles } = await import("./brain");
    expect(fitBubbles(["a", "b:", "- trip 1", "- trip 2", " "])).toEqual(["a", "b:", "- trip 1\n- trip 2"]);
  });
  it("allows a real price for a group", async () => {
    const { withGroupTotals } = await import("./prepare");
    const s = withGroupTotals([26249]);
    expect(s.has(52498)).toBe(true);
    expect(s.has(52000)).toBe(false);
  });
});
