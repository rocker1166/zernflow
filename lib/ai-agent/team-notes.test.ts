import { describe, expect, it } from "vitest";
import { listNotes, notesText, renderTeamNotes, signOffFor, withSignOff, type TeamNote } from "./team-notes";
import { checkReply } from "./guard";
import { indianNumbers } from "@/lib/phone";

const note = (id: number, scope: string, text: string): TeamNote => ({
  id,
  scope,
  text,
  added_by: "U1",
  created_at: `2026-12-18T0${id}:00:00Z`,
});
const routing = { signOff: { instagram: "Call us on +91 62396 89033 or Ravi on +91 98000 00013." } };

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
    expect(signOffFor("instagram", routing, [])).toContain("Ravi");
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

  it("numbers in the closing line pass the guard; others don't", () => {
    const line = signOffFor("instagram", routing, [])!;
    const allowedPhones = new Set(["6239689033", ...indianNumbers(line)]);
    const base = { allowedAmounts: new Set<number>(), allowedHosts: ["kaafila.club"], allowedPhones };
    expect(checkReply(withSignOff(["Hi!"], line), base)).toEqual([]);
    expect(checkReply(["Call 9876543210"], base)).toEqual(["phone 9876543210 is not ours"]);
  });

  it("rupee offers are checked as amounts; % discounts and coupons are held", () => {
    const base = { allowedAmounts: new Set([500]), allowedHosts: [], allowedPhones: new Set<string>() };
    expect(checkReply(["Bring a friend and you both get ₹500 off (a small discount)."], base)).toEqual([]);
    expect(checkReply(["Get 10% off today"], base)).toContain("mentions a % discount or coupon");
    expect(checkReply(["Use coupon KASH"], base)).toContain("mentions a % discount or coupon");
  });

  it("lists notes for Slack and joins their text for the guard", () => {
    expect(listNotes([])).toBe("No team notes yet.");
    expect(listNotes([note(4, "sign_off", "Bye")])).toContain("closing line");
    expect(notesText([note(1, "global", "a"), note(2, "global", "b")])).toBe("a\nb");
  });
});
