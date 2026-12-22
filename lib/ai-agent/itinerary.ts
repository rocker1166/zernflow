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
 * Pure: which PDFs go with this reply. Asked for = always; linked = only the first time in this chat. `openingSlug` is
 * the chat's trip on our opening reply: it goes too, unless the reply already carries another trip's PDF.
 */
export function pdfsFor(
  reply: string[],
  askedSlug: string,
  available: Itinerary[],
  alreadySent: string[],
  openingSlug = ""
): Itinerary[] {
  const linked = linkedSlugs(reply.join("\n")).filter((s) => !alreadySent.includes(s));
  const want = [...new Set([askedSlug.trim().toLowerCase(), ...linked])];
  const found = want.flatMap((s) => available.find((p) => p.slug === s) ?? []);
  const opening = available.find((p) => p.slug === openingSlug && !alreadySent.includes(p.slug));
  return (found.length || !opening ? found : [opening]).slice(0, MAX_PER_REPLY);
}

/** Pure: the PDF they asked for always comes with the trip's link. */
export function withTripLink(reply: string[], pdfs: Itinerary[], platform: string): string[] {
  const linked = linkedSlugs(reply.join("\n"));
  const missing = pdfs.filter((p) => !linked.includes(p.slug));
  if (!reply.length || !missing.length) return reply;
  const [first, ...rest] = reply;
  return [`${first}\n\nTrip page: ${missing.map((p) => bookingUrl(p.slug, platform)).join("\n")}`, ...rest];
}

/** What the model is told about the PDFs. Pure. */
export function itineraryRule(available: Itinerary[], alreadySent: string[], openingSlug = ""): string {
  if (!available.length) return "Itinerary PDF: none for this trip. Share the trip link instead, and don't mention a PDF.";
  const opening = available.some((p) => p.slug === openingSlug && !alreadySent.includes(p.slug));
  return [
    ...(opening
      ? [`This is our OPENING reply: the code attaches the ${openingSlug} itinerary PDF to it whatever they asked. Answer them, put that trip's link in the reply and say in a few words that the full day-by-day plan is attached.`]
      : []),
    "Itinerary PDFs we can attach in this chat:",
    ...available.map((p) => `- ${p.slug}: ${alreadySent.includes(p.slug) ? "ALREADY SENT in this chat" : "not sent yet"}`),
    "The code attaches a trip's PDF by itself when your reply has that trip's link and it wasn't sent yet. Then say in a few words that the day-by-day PDF is attached.",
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
  if (!linkedSlugs(reply.join("\n")).length) return [];
  const [pdfs, trips, sent] = await Promise.all([loadItineraries(), fetchOpenTrips(), sentItineraries(supabase, to.conversationId)]);
  const failed: string[] = [];
  for (const pdf of pdfsFor(reply, "", sendable(pdfs, trips), sent)) {
    try {
      await sendItinerary(supabase, zernio, to, pdf);
    } catch (err) {
      console.error(`Itinerary ${pdf.slug} after a draft failed:`, err instanceof Error ? err.message : err);
      failed.push(pdf.name);
    }
  }
  return failed;
}
