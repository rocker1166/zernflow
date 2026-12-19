/**
 * Hot, warm or cold, as the Kaafila SOP sorts leads (19 Dec 2026). Plain code over the stage the model picked; what
 * each stage means is written in dm-agent/_global/rules.md.
 */

export type LeadType = "hot" | "warm" | "cold" | "booked";

const BY_STAGE: Record<string, LeadType> = {
  ready_to_book: "hot",
  interested: "warm",
  curious: "warm",
  booked: "booked",
  not_interested: "cold",
  unclear: "cold",
};

/** Pure. Someone who gave a number or asked for a call is never cold, unless they said no. */
export function leadType(stage: string | null | undefined, reached: boolean): LeadType {
  const type = BY_STAGE[stage ?? ""] ?? "cold";
  return type === "cold" && reached && stage !== "not_interested" ? "warm" : type;
}
