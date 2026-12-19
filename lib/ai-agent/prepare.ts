/**
 * Everything the brain sees for one chat, and the guard's verdict on its answer. Shared by the live agent (run.ts)
 * and the dry run (scripts/ai-agent-try.ts), so a dry run tests exactly what would go out.
 */

import { amountsIn, checkReply } from "./guard";
import { indianNumbers } from "@/lib/phone";
import { loadKnowledge, pickTrip } from "./knowledge";
import {
  catalogueAmounts,
  fetchOpenTrips,
  fetchTrip,
  mentionedTrip,
  renderCatalogue,
  renderTripFacts,
  tripAmounts,
  type TripCard,
} from "./trip-facts";
import { istTime, transcript, type ChatLine } from "./chat";
import type { AgentAnswer, BrainInput } from "./brain";
import { whatsappNumber } from "@/lib/profile-link";
import { notesText, renderTeamNotes, signOffFor, type TeamNote } from "./team-notes";

export const OUR_PHONE = "6239689033";
export const ALLOWED_HOSTS = ["kaafila.club", "instagram.com", "wa.me", "apps.apple.com", "play.google.com"];
const MIN_CONFIDENCE = 0.6;

export interface ChatSetting {
  platform: string;
  channelUsername: string | null;
  contactName: string | null;
  adId: string | null;
  adTitle: string | null;
  /** The WhatsApp sender id (their number, e.g. 919876543210); null on other platforms. */
  waSenderId: string | null;
  chat: ChatLine[];
  botTexts: Set<string>;
  now: number;
  followUp: boolean;
  /** Rules and facts the team added from Slack (team-notes.ts). */
  teamNotes?: TeamNote[];
}

export interface Prepared {
  input: BrainInput;
  tripKey: string | null;
  tripName: string | null;
  /** Their number as people write it, when we already have it (WhatsApp). */
  theirNumber: string | null;
  lastInbound: string;
  allowedAmounts: Set<number>;
  /** Numbers we may give out: ours, and any written in the knowledge base, team notes or the closing line. */
  allowedPhones: Set<string>;
  theirPhones: Set<string>;
  /** The closing line the code adds to every reply on this platform (null = none). */
  signOff: string | null;
}

export function lastInboundText(chat: ChatLine[]): string {
  for (let i = chat.length - 1; i >= 0; i--) if (chat[i].from === "them" && chat[i].text) return chat[i].text;
  return "";
}

export async function prepare(s: ChatSetting): Promise<Prepared> {
  const kb = await loadKnowledge();
  const theirText = s.chat.filter((l) => l.from === "them").map((l) => l.text).join("\n");
  const lastInbound = lastInboundText(s.chat);
  const tripKey = pickTrip(kb.routing, new Set(kb.trips.keys()), { adId: s.adId, adTitle: s.adTitle, theirText });
  const tripKb = tripKey ? kb.trips.get(tripKey) : undefined;
  const trip = tripKb?.slug ? await fetchTrip(tripKb.slug) : null;
  // Every open trip, and the full facts of another one if they named it ("Kedarkantha kab hai?").
  const openTrips = await fetchOpenTrips().catch(() => [] as TripCard[]);
  const named = mentionedTrip(openTrips, lastInbound, trip?.slug);
  const otherTrip = named ? await fetchTrip(named.slug).catch(() => null) : null;
  const theirNumber = whatsappNumber(s.waSenderId);
  const notes = s.teamNotes ?? [];
  const tripNotes = notes.filter((n) => n.scope === "global" || n.scope === tripKey);
  const signOff = signOffFor(s.platform, kb.routing, notes);
  const teamBlock = renderTeamNotes(notes, tripKey);

  const context = [
    `Now: ${istTime(s.now)} IST`,
    `Platform: ${s.platform}${s.channelUsername ? ` (account @${s.channelUsername})` : ""}`,
    s.platform === "whatsapp"
      ? `Channel rule: WhatsApp. We already have their number${theirNumber ? ` (${theirNumber})` : ""}. Never ask for it; when the team must step in, say our team will call them on this number.`
      : "Channel rule: Instagram/Facebook. When the team must step in, ask once for their number so the team can call them, and give ours.",
    `Their name on ${s.platform}: ${s.contactName ?? "unknown"}`,
    s.adTitle ? `They came from the Meta ad "${s.adTitle}"` : s.adId ? "They came from one of our Meta ads" : "Not from a known ad",
    tripKb?.name ? `Trip this chat is about: ${tripKb.name}` : "No trip matched yet",
    signOff ? `Closing line: the code adds "${signOff}" to the end of your reply. Don't write your own "call us on ..." ending.` : "",
  ].filter(Boolean).join("\n");

  return {
    input: {
      knowledgeGlobal: [kb.global, teamBlock].filter(Boolean).join("\n\n"),
      knowledgeTrip: tripKb?.text ?? "",
      tripFacts: trip ? renderTripFacts(trip, s.platform) : "",
      openTrips: renderCatalogue(openTrips, s.platform),
      otherTripFacts: otherTrip ? renderTripFacts(otherTrip, s.platform) : "",
      context,
      transcript: transcript(s.chat, s.botTexts),
      followUp: s.followUp,
    },
    tripKey,
    tripName: tripKb?.name ?? null,
    theirNumber,
    lastInbound,
    allowedAmounts: withGroupTotals([
      ...(trip ? tripAmounts(trip) : []),
      ...(otherTrip ? tripAmounts(otherTrip) : []),
      ...catalogueAmounts(openTrips),
      ...amountsIn(kb.global),
      ...amountsIn(tripKb?.text ?? ""),
      ...amountsIn(notesText(tripNotes)),
    ]),
    allowedPhones: new Set([
      OUR_PHONE,
      ...indianNumbers(kb.global),
      ...indianNumbers(tripKb?.text ?? ""),
      ...indianNumbers(notesText(tripNotes)),
      ...indianNumbers(signOff ?? ""),
    ]),
    signOff,
    theirPhones: new Set([
      ...indianNumbers(theirText),
      ...(s.waSenderId ? [s.waSenderId.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "")] : []),
    ]),
  };
}

/** A real price times 2 to 8 people is a real total too ("2 logon ka ₹52,498"). Pure. */
export function withGroupTotals(amounts: number[]): Set<number> {
  const out = new Set<number>();
  for (const a of amounts) for (let n = 1; n <= 8; n++) out.add(a * n);
  return out;
}

/** Why this answer must not go out on its own (empty = fine to send). */
export function review(answer: AgentAnswer, p: Prepared): string[] {
  const problems = checkReply(answer.reply, {
    allowedAmounts: p.allowedAmounts,
    allowedPhones: p.allowedPhones,
    allowedHosts: ALLOWED_HOSTS,
    theirPhones: p.theirPhones,
  });
  if (answer.confidence < MIN_CONFIDENCE) problems.push(`low confidence (${answer.confidence})`);
  if (answer.handoff === "human") problems.push(`team needed: ${answer.handoff_reason || "no reason given"}`);
  return problems;
}
