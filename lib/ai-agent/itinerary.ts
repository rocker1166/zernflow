/**
 * Itinerary PDFs the agent attaches in a chat (Suman, 19 Dec 2026): whenever a reply has a trip's link, the trip's PDF goes
 * with it, once per chat, and again when they ask for it. Since 22 Dec our opening reply in every chat carries it too,
 * asked for or not. The files live in the knowledge base as
 * `itineraries/<trip slug>.pdf`; sync.sh writes a small `<trip slug>.json` next to each with what the PDF says.
 *
 * A PDF that no longer matches the live trip (price or start date changed) is never sent.
 */

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import type { Zernio } from "@/lib/zernio-client";
import { uploadToZernio } from "@/lib/zernio-media";
import { knowledgeDir } from "./knowledge";
import { bookingUrl, fetchOpenTrips, type TripCard, type TripView } from "./trip-facts";

type Db = SupabaseClient<Database>;

export interface Itinerary {
  slug: string;
  /** The file name they see. */
  name: string;
  path: string;
  /** Rupee amounts printed in the PDF. */
  amounts: number[];
  startDate: string;
}

/** The trip as far as a PDF has to match it. */
export type TripCheck = Pick<TripCard, "slug" | "startDate" | "pricePaise"> & { priceOptions?: TripView["priceOptions"] };

/** More than this in one reply is a wall of files. */
const MAX_PER_REPLY = 2;

export async function loadItineraries(dir = knowledgeDir()): Promise<Itinerary[]> {
  const folder = path.join(dir, "itineraries");
  const files = new Set(await readdir(folder).catch(() => [] as string[]));
  const out: Itinerary[] = [];
  for (const f of files) {
    const slug = f.replace(/\.json$/, "");
    if (slug === f || !files.has(`${slug}.pdf`)) continue;
    try {
      const j = JSON.parse(await readFile(path.join(folder, f), "utf8")) as { name: string; amounts: number[]; startDate: string };
      out.push({ slug, name: j.name, path: path.join(folder, `${slug}.pdf`), amounts: j.amounts, startDate: j.startDate });
    } catch (err) {
      console.error(`Itinerary ${f} could not be read:`, err instanceof Error ? err.message : err);
    }
  }
  return out;
}

/** Pure: the PDF shows every price the trip page shows now, and the same start date. */
export function matchesTrip(pdf: Itinerary, trip: TripCheck): boolean {
  const prices = [trip.pricePaise, ...(trip.priceOptions ?? []).map((o) => o.pricePaise)].map((p) => Math.round(p / 100));
  return pdf.startDate === trip.startDate.slice(0, 10) && prices.every((p) => pdf.amounts.includes(p));
}

/** Pure: the PDFs that may go out now. `trips` are open trips; a later entry for a slug has more detail and wins. */
export function sendable(pdfs: Itinerary[], trips: TripCheck[]): Itinerary[] {
  const bySlug = new Map(trips.map((t) => [t.slug, t]));
  return pdfs.filter((p) => {
    const t = bySlug.get(p.slug);
    if (!t) return false;
    if (matchesTrip(p, t)) return true;
    console.error(`Itinerary PDF for ${p.slug} is out of date (price or date changed): not sent`);
    return false;
  });
}

/** Trips a text links to. Pure. */
export function linkedSlugs(text: string): string[] {
  return [...new Set([...text.matchAll(/kaafila\.club\/trip\/([a-z0-9-]+)/gi)].map((m) => m[1].toLowerCase()))];
}

/**
 * Pure: which PDFs go with this reply (Suman, 22 Dec 2026: only the trip the traveller came for, unless they ask for another).
 * - The PDF they asked for: always.
 * - The chat's own trip (`tripSlug`): on our opening reply, or the first time the reply links to it.
 * Other trips the reply only lists or links get no PDF.
 */
export function pdfsFor(
  reply: string[],
  askedSlug: string,
  available: Itinerary[],
  alreadySent: string[],
  tripSlug = "",
  opening = false
): Itinerary[] {
  const asked = askedSlug.trim().toLowerCase();
  // Asking for another trip's PDF on the opening reply gets that one only, not ours as well.
  const openingCounts = opening && (!asked || asked === tripSlug);
  const own = !!tripSlug && !alreadySent.includes(tripSlug) && (openingCounts || linkedSlugs(reply.join("\n")).includes(tripSlug));
  const want = [...new Set([asked, own ? tripSlug : ""])].filter(Boolean);
  return want.flatMap((s) => available.find((p) => p.slug === s) ?? []).slice(0, MAX_PER_REPLY);
}

/** The PDF's file name as people read it: "Kashmir in Winter 23-29 Jan 2027". */
function pdfTitle(p: Itinerary): string {
  return p.name.replace(/^Kaafila\s+/, "").replace(/\.pdf$/i, "");
}

/**
 * Pure: a reply that carries PDFs links to each trip and says the plan is attached. Adds what is missing to the first
 * bubble, so a PDF never arrives without a word about it.
 */
export function withTripLink(reply: string[], pdfs: Itinerary[], platform: string): string[] {
  if (!reply.length || !pdfs.length) return reply;
  const text = reply.join("\n");
  const linked = linkedSlugs(text);
  const missing = pdfs.filter((p) => !linked.includes(p.slug));
  const says = /\b(?:pdf|attached)\b/i.test(text);
  if (says && !missing.length) return reply;
  const lines = [
    says ? "" : `The full day-by-day plan is attached: ${pdfs.map(pdfTitle).join(", ")}.`,
    missing.length ? `Trip page: ${missing.map((p) => bookingUrl(p.slug, platform)).join("\n")}` : "",
  ].filter(Boolean);
  const [first, ...rest] = reply;
  return [`${first}\n\n${lines.join("\n")}`, ...rest];
}

/** What the model is told about the PDFs. Pure. */
export function itineraryRule(available: Itinerary[], alreadySent: string[], tripSlug = "", opening = false): string {
  const own = available.find((p) => p.slug === tripSlug);
  if (!own) return "Itinerary PDF: none for the trip this chat is about. Share the trip link instead, and don't mention a PDF unless they ask for one.";
  const openingSlug = opening && !alreadySent.includes(tripSlug) ? tripSlug : "";
  return [
    "Only for travellers. Creators, would-be hosts, partners and job seekers get no trip details and no PDF.",
    ...(opening
      ? [`This is our OPENING reply: if they are a traveller, the code attaches the ${openingSlug} itinerary PDF to it whatever they asked. Answer them, put that trip's link in the reply and say in a few words that the full day-by-day plan is attached.`]
      : []),
    `The trip this chat is about: ${tripSlug} (${alreadySent.includes(tripSlug) ? "its PDF was ALREADY SENT in this chat" : "PDF not sent yet"}). The code attaches its PDF by itself the first time your reply has its link; then say in a few words that the day-by-day PDF is attached.`,
    `Other trips with a PDF: ${available.filter((p) => p.slug !== tripSlug).map((p) => p.slug).join(", ") || "none"}. Their PDF goes only when they ask for that trip's itinerary or PDF (set "pdf" to its slug). Listing or linking another trip sends no PDF: don't say one is attached.`,
    'They ask for the itinerary, the full plan, the details or a PDF: put the trip link in the reply and set "pdf" to the trip\'s slug (also when it was sent before and they ask for it again). In every other case leave "pdf" empty.',
    "Never say we will send the plan or PDF later, and don't use sending the plan as the reason to ask for their number: they get it here. Use another reason (a call to help them book, the offer, their questions).",
  ].join("\n");
}

/** Slugs whose PDF already went out in this chat. */
export async function sentItineraries(supabase: Db, conversationId: string): Promise<string[]> {
  const { data } = await supabase
    .from("messages")
    .select("attachments")
    .eq("conversation_id", conversationId)
    .eq("direction", "outbound")
    .not("attachments", "is", null);
  const out = new Set<string>();
  for (const row of data ?? []) {
    for (const a of (Array.isArray(row.attachments) ? row.attachments : []) as Array<{ itinerary?: string }>) {
      if (a?.itinerary) out.add(a.itinerary);
    }
  }
  return [...out];
}

export interface SendTarget {
  conversationId: string;
  lateConversationId: string;
  accountId: string;
}

/** Sends one PDF and remembers it. Throws when Zernio or the platform does not take it. */
export async function sendItinerary(supabase: Db, zernio: Zernio, to: SendTarget, pdf: Itinerary): Promise<void> {
  const file = new File([new Uint8Array(await readFile(pdf.path))], pdf.name, { type: "application/pdf" });
  const url = await uploadToZernio(zernio, file);
  const res = await zernio.messages.sendInboxMessage({
    path: { conversationId: to.lateConversationId },
    body: { accountId: to.accountId, attachmentUrl: url, attachmentType: "file", attachmentName: pdf.name },
  });
  const error = (res as { error?: unknown }).error;
  if (error) throw new Error(`Zernio did not send the PDF: ${JSON.stringify(error)}`);
  await supabase.from("messages").insert({
    conversation_id: to.conversationId,
    direction: "outbound",
    text: null,
    attachments: [{ type: "file", url, filename: pdf.name, itinerary: pdf.slug }] as unknown as Json,
    platform_message_id: (res.data as { data?: { messageId?: string } } | undefined)?.data?.messageId ?? null,
    status: "sent",
  });
}

/** The PDFs that go with a draft a person just sent from the Inbox. Never throws; returns the names that failed. */
export async function sendDraftItineraries(supabase: Db, zernio: Zernio, to: SendTarget, reply: string[]): Promise<string[]> {
  const linked = linkedSlugs(reply.join("\n"));
  // A draft that links to exactly one trip carries that trip's PDF; a list of trips carries none.
  if (linked.length !== 1) return [];
  const [pdfs, trips, sent] = await Promise.all([loadItineraries(), fetchOpenTrips(), sentItineraries(supabase, to.conversationId)]);
  const failed: string[] = [];
  for (const pdf of pdfsFor(reply, "", sendable(pdfs, trips), sent, linked[0])) {
    try {
      await sendItinerary(supabase, zernio, to, pdf);
    } catch (err) {
      console.error(`Itinerary ${pdf.slug} after a draft failed:`, err instanceof Error ? err.message : err);
      failed.push(pdf.name);
    }
  }
  return failed;
}
