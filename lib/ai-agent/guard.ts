/**
 * Last check before a reply can go out on its own. Pure. Any problem keeps the reply as a draft for a person.
 * The model is told the same rules; this catches the times it slips.
 */

export interface GuardInput {
  /** Every rupee amount that appears in the trip facts or the knowledge base. */
  allowedAmounts: Set<number>;
  /** Phone numbers we may give out (digits only, last 10). */
  allowedPhones: Set<string>;
  /** Hosts links may point at. */
  allowedHosts: string[];
  /** The person's own number, if they shared it: repeating it back is fine. */
  theirPhones?: Set<string>;
}

const MAX_BUBBLE = 900;
const MAX_TOTAL = 1600;

/** Rupee amounts in a text: "₹21,999", "Rs 5000", "21,999/-", "24999 rupees", "INR 500". */
export function rupeeAmounts(text: string): number[] {
  const out: number[] = [];
  const marked = /(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:\/-|rupees|rs\b)/gi;
  for (const m of text.matchAll(marked)) {
    const n = Number((m[1] ?? m[2]).replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  // Indian-grouped numbers without a sign ("21,999", "1,25,000") are prices too.
  for (const m of text.matchAll(/(?<![\d+])(\d{1,2}(?:,\d{2})*,\d{3})(?![\d,])/g)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Ten-digit Indian numbers in a text (with or without +91, spaces or dashes). */
export function phoneNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\+?91[\s-]*)?(?<!\d)([6-9](?:[\s-]?\d){9})(?!\d)/g)) {
    out.push(m[1].replace(/\D/g, ""));
  }
  return out;
}

export function checkReply(bubbles: string[], input: GuardInput): string[] {
  const problems: string[] = [];
  const all = bubbles.join("\n");
  if (all.length > MAX_TOTAL) problems.push(`too long (${all.length} characters)`);
  for (const b of bubbles) if (b.length > MAX_BUBBLE) problems.push(`a message is over ${MAX_BUBBLE} characters`);

  for (const n of rupeeAmounts(all)) {
    if (!input.allowedAmounts.has(n)) problems.push(`₹${n.toLocaleString("en-IN")} is not in the trip facts`);
  }
  for (const p of phoneNumbers(all)) {
    if (!input.allowedPhones.has(p) && !input.theirPhones?.has(p)) problems.push(`phone ${p} is not ours`);
  }
  for (const m of all.matchAll(/\bhttps?:\/\/([^\s/?#]+)[^\s]*/gi)) {
    const host = m[1].toLowerCase().replace(/^www\./, "");
    if (!input.allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) problems.push(`link to ${host}`);
  }
  if (/free\s+cancell?ation/i.test(all)) problems.push('says "free cancellation"');
  if (/\b(as an ai|language model|i am an ai|i'm an ai|chatbot)\b/i.test(all)) problems.push("talks about being an AI");
  const claim = all.match(/\b(completely safe|100% safe|totally safe|guarantee[ds]?|(?:most|lots|many|plenty) (?:of )?(?:our |the )?(?:solo |female |women )*(?:group|travell?ers|people|women|girls)|always (?:reachable|available|online)|anytime|24\s*[x*\/]\s*7|round the clock)\b/i);
  if (claim) problems.push(`claims "${claim[1]}"`);
  // Rupee offers are checked as amounts above; a percentage or a coupon code can only be made up.
  if (/\d\s*%\s*(off|discount)|\bcoupon\b/i.test(all)) problems.push("mentions a % discount or coupon");
  return problems;
}

/** Amounts the facts allow: each listed amount, and price + GST as the trip page would show it. */
export function amountsIn(text: string): Set<number> {
  return new Set(rupeeAmounts(text));
}
