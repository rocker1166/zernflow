/** Finding phone numbers in what people type. Pure. */

/** Kaafila's official number: the only one we ever give out (ten digits, and as people read it). */
export const OUR_PHONE = "6239689033";
export const OUR_PHONE_TEXT = "+91 62396 89033";

/** A ten-digit Indian number, with or without +91 / 0091 / 0 and the separators people type. */
const INDIAN = /(?<!\d)(?:(?:\+|00)?91[\s().-]{0,3}|0)?([6-9](?:[\s().-]{0,2}\d){9})(?!\d)/g;
/** Any other country, only when they wrote its + or 00. */
const FOREIGN = /(?<![\w+])(?:\+\s?|00)(?!91|0)(\d(?:[\s().-]{0,2}\d){8,13})(?!\d)/g;

/** The ten digits of every Indian number in a text. */
export function indianNumbers(text: string): string[] {
  return [...text.matchAll(INDIAN)].map((m) => m[1].replace(/\D/g, ""));
}

/** Every phone number in a text as digits with the country code ("919876543210"), in the order written. */
export function phonesIn(text: string): string[] {
  const found: { at: number; phone: string }[] = [];
  const plain = text
    // A WhatsApp or tel link is a number; digits in any other link or email are not.
    .replace(/(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?phone=|tel:)\+?(\d{8,15})\S*/gi, " +$1 ")
    .replace(/https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+/gi, " ")
    .replace(FOREIGN, (all, n: string, at: number) => {
      found.push({ at, phone: n.replace(/\D/g, "") });
      return " ".repeat(all.length);
    });
  for (const m of plain.matchAll(INDIAN)) found.push({ at: m.index, phone: `91${m[1].replace(/\D/g, "")}` });
  return found.sort((a, b) => a.at - b.at).map((f) => f.phone);
}

/**
 * The number they shared with us: the newest one they typed. A number we had already sent them
 * (ours, quoted back) is not theirs. Events are oldest first.
 */
export function sharedPhone(events: { from: "us" | "them"; text: string }[]): string | null {
  const ours = new Set<string>();
  let shared: string | null = null;
  for (const e of events) {
    for (const phone of phonesIn(e.text)) {
      if (e.from === "us") {
        if (phone !== shared) ours.add(phone);
      } else if (!ours.has(phone)) shared = phone;
    }
  }
  return shared;
}

/** The numbers in a text that are not our official one, Indian ones as ten digits. */
export function otherNumbers(text: string): string[] {
  const abroad = phonesIn(text).filter((p) => !/^91\d{10}$/.test(p));
  return [...new Set([...indianNumbers(text), ...abroad])].filter((p) => p !== OUR_PHONE);
}
