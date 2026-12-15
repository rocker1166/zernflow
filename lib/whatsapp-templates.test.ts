import { describe, expect, it } from "vitest";
import { cleanValue, firstNameOf, isSendable, renderBody, slotsOf, valuesProblem, type WaTemplate } from "@/lib/whatsapp-templates";

const support: WaTemplate = {
  name: "kf_support_reply",
  status: "APPROVED",
  category: "UTILITY",
  components: [
    { type: "BODY", text: "Hi {{1}}, the Kaafila team has replied: {{2}} Open the app." },
    { type: "BUTTONS", buttons: [{ type: "URL", text: "Open Kaafila", url: "https://kaafila.club/{{1}}" }] },
  ],
};

describe("isSendable", () => {
  it("takes approved utility and marketing, drops OTP, retired, pending and picture headers", () => {
    expect(isSendable(support)).toBe(true);
    expect(isSendable({ ...support, category: "MARKETING" })).toBe(true);
    expect(isSendable({ ...support, category: "AUTHENTICATION" })).toBe(false);
    expect(isSendable({ ...support, name: "kf_trip_update" })).toBe(false);
    expect(isSendable({ ...support, status: "PENDING" })).toBe(false);
    expect(isSendable({ ...support, components: [{ type: "HEADER", format: "IMAGE" }, ...support.components!] })).toBe(false);
  });
});

describe("slotsOf and renderBody", () => {
  it("asks for the body values then the link, in Zernio's flat order", () => {
    const slots = slotsOf(support, "Indal");
    expect(slots.map((s) => [s.index, s.kind, s.initial])).toEqual([[0, "body", "Indal"], [1, "body", ""], [2, "url", "get-app"]]);
    expect(slots[0].label).toBe("First name");
    expect(slots[1].label).toBe("Reply");
  });
  it("shows unfilled variables as they are", () => {
    expect(renderBody(support, ["Indal", ""])).toBe("Hi Indal, the Kaafila team has replied: {{2}} Open the app.");
  });
});

describe("values", () => {
  it("flattens line breaks and rejects empty or odd values", () => {
    expect(cleanValue("a\n\n  b\tc")).toBe("a b c");
    const slots = slotsOf(support, "Indal");
    expect(valuesProblem(slots, ["Indal", "", "get-app"])).toMatch(/Reply/);
    expect(valuesProblem(slots, ["Indal", "ok", "a b"])).toMatch(/link part/);
    expect(valuesProblem(slots, ["Indal", "ok", "get-app"])).toBeNull();
  });
  it("leaves the name empty for a bare phone number", () => {
    expect(firstNameOf("Indal Prasad Lehkash")).toBe("Indal");
    expect(firstNameOf("919930526250")).toBe("");
  });
});
