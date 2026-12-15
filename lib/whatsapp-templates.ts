/** Approved WhatsApp templates: which ones the Inbox may send, what they ask for, and how they read. Pure. */

export interface WaTemplate {
  id?: string;
  name: string;
  status?: string;
  category?: string;
  language?: string;
  components?: { type?: string; format?: string; text?: string; buttons?: { type?: string; text?: string; url?: string }[] }[];
}

/** Meta's own rule: a template is never sent from here if it is retired, an OTP, or needs a picture. */
const RETIRED = new Set(["kf_trip_update", "kf_host_update"]);

export function isSendable(t: WaTemplate): boolean {
  if (t.status !== "APPROVED" || t.category === "AUTHENTICATION" || RETIRED.has(t.name)) return false;
  return !t.components?.some((c) => c.type === "HEADER" && c.format && c.format !== "TEXT");
}

export interface Slot {
  /** Position in Zernio's flat `templateParams` array. */
  index: number;
  label: string;
  kind: "body" | "url";
  /** What the box starts with. */
  initial: string;
}

const LABELS: Record<string, Record<number, string>> = {
  kf_offer: { 2: "Offer" },
  kf_seat_invite: { 2: "Who paid", 3: "Trip", 4: "Amount", 5: "Pay by" },
  kf_support_reply: { 2: "Reply" },
  kf_safety_alert: { 1: "Alert" },
  kf_payment_due: { 2: "Payment details" },
  kf_booking_update: { 2: "Update" },
};

function bodyOf(t: WaTemplate): string {
  return t.components?.find((c) => c.type === "BODY")?.text ?? "";
}

/** {{1}}, {{2}}... of the body, once each, in order. */
function bodyNumbers(text: string): number[] {
  return [...new Set([...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

/** One box per body variable, then one per link button that takes a variable. `firstName` fills {{1}} when the body opens "Hi {{1}}". */
export function slotsOf(t: WaTemplate, firstName: string): Slot[] {
  const body = bodyOf(t);
  const labels = LABELS[t.name] ?? (t.name === "kf_offer_photo" ? LABELS.kf_offer : {});
  const slots: Slot[] = bodyNumbers(body).map((n, i) => ({
    index: i,
    label: n === 1 && /^Hi \{\{1\}\}/.test(body) ? "First name" : (labels[n] ?? `Value ${n}`),
    kind: "body",
    initial: n === 1 && /^Hi \{\{1\}\}/.test(body) ? firstName : "",
  }));
  const links = t.components?.find((c) => c.type === "BUTTONS")?.buttons?.filter((b) => b.type === "URL" && b.url?.includes("{{1}}")) ?? [];
  for (const b of links) {
    slots.push({ index: slots.length, label: `Link: ${b.url?.replace("{{1}}", "…")}`, kind: "url", initial: "get-app" });
  }
  return slots;
}

/** The message as the person will read it. Unfilled variables stay visible as {{n}}. */
export function renderBody(t: WaTemplate, values: string[]): string {
  const numbers = bodyNumbers(bodyOf(t));
  return bodyOf(t).replace(/\{\{(\d+)\}\}/g, (whole, n) => {
    const v = values[numbers.indexOf(Number(n))]?.trim();
    return v ? v : whole;
  });
}

/** Meta refuses a variable with a line break, a tab or four spaces in a row, and an empty one. */
export function cleanValue(v: string): string {
  return v.replace(/\s+/g, " ").trim();
}

/** What is wrong with the values, or null. */
export function valuesProblem(slots: Slot[], values: string[]): string | null {
  for (const s of slots) {
    const v = cleanValue(values[s.index] ?? "");
    if (!v) return `Fill in "${s.label}".`;
    if (v.length > 600) return `"${s.label}" is too long.`;
    if (s.kind === "url" && !/^[\w\-./?=&%#]+$/.test(v)) return "The link part can only hold letters, numbers and - . / ? = & %";
  }
  return null;
}

export function firstNameOf(display: string | null | undefined): string {
  const first = (display ?? "").trim().split(/\s+/)[0] ?? "";
  return /^\+?\d+$/.test(first) ? "" : first;
}
