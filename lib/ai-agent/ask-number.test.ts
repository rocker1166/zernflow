import { describe, expect, it } from "vitest";
import { numberRule, timesAsked } from "./ask-number";
import type { ChatLine } from "./chat";

const line = (from: "us" | "them", text: string): ChatLine => ({ from, at: 0, text, media: [] }) as ChatLine;

describe("asking for their number", () => {
  it("counts our asks in English and Hinglish, not our own number or theirs", () => {
    expect(
      timesAsked([
        line("us", "₹21,999 + 5% GST. Could you share your WhatsApp number? Our team will send the plan."),
        line("us", "Kya aap apna WhatsApp number share kar sakte hain?"),
        line("us", "Could you please share your mobile number?"),
        line("us", "What's your number? We'll call you."),
        line("us", "Happy to talk it through too! Call or WhatsApp us on +91 62396 89033."),
        line("us", "WhatsApp number share kar do, hamari team details bhej degi."),
        line("us", "Our team will call you on this number soon."),
        line("us", "We'll call you on this number to share the details."),
        line("us", "Breakfast and dinner are included every day."),
        line("them", "can you share your number"),
      ])
    ).toBe(5);
  });

  it("asks until they give it, three times at most", () => {
    const ask = line("us", "Could you share your number?");
    expect(numberRule([], false)).toContain("END this reply by asking");
    expect(numberRule([ask], false)).toContain("we asked once so far. END");
    expect(numberRule([ask, ask], false)).toContain("END this reply");
    expect(numberRule([ask, ask, ask], false)).toContain("Don't ask in this reply");
    expect(numberRule([], true)).toContain("Never ask for it again");
  });
});
