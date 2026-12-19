import { describe, expect, it } from "vitest";
import { listNotes, notesText, renderTeamNotes, signOffFor, withSignOff, type TeamNote } from "./team-notes";
import { checkReply } from "./guard";
import { isInstruction } from "./instruction";
import { asRule } from "./slack-chat";

const note = (id: number, scope: string, text: string): TeamNote => ({
  id,
  scope,
  text,
  added_by: "U1",
  created_at: `2026-12-18T0${id}:00:00Z`,
});
const routing = { signOff: { instagram: "Call or WhatsApp us on +91 62396 89033." } };

describe("team notes", () => {
  it("gives a chat the global notes and its own trip's, not other trips'", () => {
    const notes = [note(1, "global", "Say hi"), note(2, "kashmir-jan-2027", "Single is ₹32,999"), note(3, "spiti", "x")];
    const block = renderTeamNotes(notes, "kashmir-jan-2027");
    expect(block).toContain("Say hi");
    expect(block).toContain("₹32,999");
    expect(block).not.toContain("#3");
    expect(renderTeamNotes([], "kashmir-jan-2027")).toBe("");
  });

  it("closing line: newest sign_off note wins, then routing.json, never on WhatsApp", () => {
    expect(signOffFor("instagram", routing, [])).toContain("62396 89033");
    expect(signOffFor("instagram", routing, [note(1, "sign_off", "Old"), note(2, "sign_off", "New line")])).toBe("New line");
    expect(signOffFor("instagram", routing, [note(1, "sign_off", "off")])).toBeNull();
    expect(signOffFor("whatsapp", routing, [])).toBeNull();
    expect(signOffFor("facebook", routing, [])).toBeNull();
  });

  it("adds the closing line once, to the last bubble, never to an empty reply", () => {
    expect(withSignOff(["a", "b"], "END")).toEqual(["a", "b\n\nEND"]);
    expect(withSignOff(["a", "b\n\nEND"], "END")).toEqual(["a", "b\n\nEND"]);
    expect(withSignOff([], "END")).toEqual([]);
    expect(withSignOff(["a"], null)).toEqual(["a"]);
  });

  it("only our official number ever goes out, or their own read back", () => {
    const base = { allowedAmounts: new Set<number>(), allowedHosts: ["kaafila.club"] };
    expect(checkReply(withSignOff(["Hi!"], signOffFor("instagram", routing, [])), base)).toEqual([]);
    expect(checkReply(["Call 9876543210"], base)).toEqual(["phone 9876543210 is not ours"]);
    expect(checkReply(["Or Ravi on +919800000013"], base)).toEqual(["phone 9800000013 is not ours"]);
    expect(checkReply(["Dubai desk +971 50 123 4567"], base)).toEqual(["phone 971501234567 is not ours"]);
    expect(checkReply(["We'll call you on 9876543210"], { ...base, theirPhones: new Set(["9876543210"]) })).toEqual([]);
  });

  it("a closing line with someone's own number is never used", () => {
    const bad = "Call us on +91 62396 89033 or Ravi on +91 98000 00013.";
    expect(signOffFor("instagram", { signOff: { instagram: bad } }, [])).toBeNull();
    expect(signOffFor("instagram", routing, [note(1, "sign_off", "Good line"), note(2, "sign_off", bad)])).toBe("Good line");
  });

  it("rupee offers are checked as amounts; % discounts and coupons are held", () => {
    const base = { allowedAmounts: new Set([500]), allowedHosts: [] };
    expect(checkReply(["Bring a friend and you both get ₹500 off (a small discount)."], base)).toEqual([]);
    expect(checkReply(["Get 10% off today"], base)).toContain("mentions a % discount or coupon");
    expect(checkReply(["Use coupon KASH"], base)).toContain("mentions a % discount or coupon");
  });

  // 19 Dec 2026: this exact note was saved as the closing line and customers got it word for word.
  const LEAKED =
    'Always add this message to the second message in replies to leads: "We have ₹1,000 off on bookings right now. You can also call or WhatsApp us on +91 62396 89033."';

  it("an instruction is never a closing line: saved as a rule, skipped if stored, held by the guard", () => {
    expect(asRule({ scope: "sign_off", text: LEAKED })).toEqual({ scope: "global", text: LEAKED });
    expect(asRule({ scope: "sign_off", text: "Any questions? Call us on +91 62396 89033." }).scope).toBe("sign_off");
    expect(signOffFor("instagram", routing, [note(1, "sign_off", "Good line"), note(2, "sign_off", LEAKED)])).toBe("Good line");
    expect(signOffFor("instagram", routing, [note(2, "sign_off", LEAKED)])).toBe(routing.signOff.instagram);
    expect(checkReply([`Single occupancy is ₹32,999.\n\n${LEAKED}`], { allowedAmounts: new Set([32999, 1000]), allowedHosts: [] })).toEqual([
      "shows our own instructions to the customer",
    ]);
  });

  it("tells instructions from words for customers", () => {
    for (const t of [
      "Always mention the ₹1,000 offer",
      "Don't say anything about GST",
      "From now on, ask for their number in the second message",
      "Please include this line at the end: Call us!",
      "Send this to all leads: hello",
      "End every reply with a smile",
      "Reply to leads within the hour",
    ])
      expect(isInstruction(t), t).toBe(true);
    for (const t of [
      "Happy to talk it through too! Call or WhatsApp us on +91 62396 89033.",
      "Always happy to help! Call us.",
      "Tell us your dates and we'll help.",
      "Ask us anything!",
      "Send us a message before you pay and our team will apply it.",
      "If you have any questions, WhatsApp us.",
      "Don't hesitate to call us.",
      "Message us before you pay so our team can apply the offer.",
      "We'll send the full itinerary to you there.",
    ])
      expect(isInstruction(t), t).toBe(false);
  });

  it("no second contact line when the last bubble already gives our number", () => {
    const last = "You can also call or WhatsApp us on +91 62396 89033.";
    expect(withSignOff(["a", last], "Call or WhatsApp us on +91 62396 89033, any day.")).toEqual(["a", last]);
  });

  it("lists notes for Slack and joins their text for the guard", () => {
    expect(listNotes([])).toBe("No team notes yet.");
    expect(listNotes([note(4, "sign_off", "Bye")])).toContain("closing line");
    expect(notesText([note(1, "global", "a"), note(2, "global", "b")])).toBe("a\nb");
  });
});
