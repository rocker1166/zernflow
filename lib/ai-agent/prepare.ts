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
import { numberRule } from "./ask-number";
import { itineraryRule, loadItineraries, pdfsFor, sendable, withTripLink, type Itinerary } from "./itinerary";
import { notesText, renderTeamNotes, SIGN_OFF_PLATFORMS, signOffFor, withSignOff, type TeamNote } from "./team-notes";
import { hostReply, invitedAs, isHostAnswer, isOutsider, type HostTexts } from "./host-reply";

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
  /** Trips whose itinerary PDF already went out in this chat. */
  sentPdfs?: string[];
  /** No reply of ours has gone out in this chat yet: the opening reply carries the trip's PDF. */
  opening?: boolean;
}

export interface Prepared {
  input: BrainInput;
  tripKey: string | null;
  tripName: string | null;
  /** Their number as people write it, when we already have it (WhatsApp). */
  theirNumber: string | null;
  lastInbound: string;
  allowedAmounts: Set<number>;
  theirPhones: Set<string>;
  /** The closing line the code adds to every reply on this platform (null = none). */
  signOff: string | null;
  /** For the fixed host messages: the chat, whether we invited them to host, and the team's own wording if set. */
  chat: ChatLine[];
  invitedHost: boolean;
  hostTexts: Partial<HostTexts> | false;
  platform: string;
  /** Itinerary PDFs that may go out now, and the ones this chat already got. */
  pdfs: Itinerary[];
  sentPdfs: string[];
  /** The trip this chat is about (the one they named, else the ad's or the default), and whether this is our opening reply. */
  tripSlug: string;
  opening: boolean;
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
  const sentPdfs = s.sentPdfs ?? [];
  const bookable = [trip, otherTrip].filter((t) => t !== null);
  // The full trip last: it carries every room price, the list only the lowest.
  const pdfs = sendable(await loadItineraries(), [...openTrips, ...bookable.filter((t) => openTrips.some((o) => o.slug === t.slug))]);
  // The trip they named wins over the one the ad or the default picked.
  const tripSlug = otherTrip?.slug ?? trip?.slug ?? "";
  const opening = !!s.opening && !s.followUp;
  const invitedHost = invitedAs(s.chat) === "host";
  const teamBlock = renderTeamNotes(notes, tripKey);

  const context = [
    `Now: ${istTime(s.now)} IST`,
    `Platform: ${s.platform}${s.channelUsername ? ` (account @${s.channelUsername})` : ""}`,
    s.platform === "whatsapp"
      ? `Channel rule: WhatsApp. We already have their number${theirNumber ? ` (${theirNumber})` : ""}. Never ask for it; when the team must step in, say our team will call them on this number.`
      : "Channel rule: Instagram/Facebook. The team can only call them if they share their number.",
    itineraryRule(pdfs, sentPdfs, tripSlug, opening),
    s.platform === "whatsapp" ? "" : numberRule(s.chat, indianNumbers(theirText).length > 0),
    invitedHost
      ? "We wrote to them first, inviting them to be a Community Host. Whatever they answer, a bare hello too, is about hosting: intent partnership, traveller false, and set host_step. Only if they clearly ask to join one of our trips themselves are they a traveller."
      : "",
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
    signOff,
    chat: s.chat,
    invitedHost,
    hostTexts: kb.routing.hostReplies ?? {},
    platform: s.platform,
    pdfs,
    sentPdfs,
    tripSlug,
    opening,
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

/** Pure: the person writes as a possible traveller, not a partner or job seeker. */
export function isTraveller(a: Pick<AgentAnswer, "traveller" | "intent">): boolean {
  return a.traveller !== false && a.intent !== "partnership" && a.intent !== "job";
}

/** Not for an opening PDF: these chats aren't about a trip they might book. */
const NO_OPENING_PDF = new Set<AgentAnswer["intent"]>(["spam", "complaint", "existing_booking"]);

/** The PDFs that go with this answer. Adds the trip link to the answer when a PDF goes and the answer has no link to it. */
export function attachPdfs(answer: AgentAnswer, p: Prepared): Itinerary[] {
  // Trip PDFs are for travellers only: never for a creator, a would-be host or a job seeker.
  if (!isTraveller(answer)) return [];
  const opening = p.opening && answer.handoff !== "human" && !NO_OPENING_PDF.has(answer.intent);
  const pdfs = answer.reply.length ? pdfsFor(answer.reply, answer.pdf ?? "", p.pdfs, p.sentPdfs, p.tripSlug, opening) : [];
  answer.reply = withTripLink(answer.reply, pdfs, p.platform);
  return pdfs;
}

/**
 * What the code adds to the model's answer before the guard sees it. Travellers get the trip's PDF and our closing line, a
 * host on Instagram/Facebook the team's fixed message, and everyone else nothing: the team answers them. Returns the PDFs to send.
 */
export function finishReply(answer: AgentAnswer, p: Prepared): Itinerary[] {
  if (isOutsider(answer, p.invitedHost)) {
    if (answer.intent !== "job" && answer.intent !== "greeting") answer.intent = "partnership";
    const said = answer.intent === "greeting" ? "hello" : (answer.host_step ?? "none");
    // Someone we invited to host is a host, whatever they do besides.
    const step = said === "not_host" && p.invitedHost ? "details" : said;
    const host = SIGN_OFF_PLATFORMS.includes(p.platform) && isHostAnswer(answer, p.invitedHost) && step !== "not_host";
    if (answer.intent === "greeting") answer.intent = "partnership";
    answer.reply =
      host && p.hostTexts !== false && !p.input.followUp
        ? hostReply(step, p.chat, Boolean(answer.lead.phone) || p.theirPhones.size > 0, p.hostTexts)
        : [];
    answer.traveller = false;
    // Nothing here needs a check before it goes out, but a person has to take over.
    answer.handoff = "callback";
    answer.handoff_reason ||= host ? "possible host" : answer.intent === "job" ? "asks for work" : "creator or partner";
    answer.missing_fact = "";
    answer.confidence = 1;
    return [];
  }
  const pdfs = attachPdfs(answer, p);
  answer.reply = withSignOff(answer.reply, p.signOff);
  return pdfs;
}

/** Why this answer must not go out on its own (empty = fine to send). */
export function review(answer: AgentAnswer, p: Prepared, pdfs: Itinerary[] = []): string[] {
  const problems = checkReply(answer.reply, {
    allowedAmounts: p.allowedAmounts,
    allowedHosts: ALLOWED_HOSTS,
    theirPhones: p.theirPhones,
  });
  if (!isTraveller(answer) && (/kaafila\.club\/trip\//i.test(answer.reply.join("\n")) || amountsIn(answer.reply.join("\n")).size)) {
    problems.push("trip details to someone who is not a traveller");
  }
  if (/\bpdf\b/i.test(answer.reply.join("\n")) && !pdfs.length && !p.sentPdfs.length) problems.push("talks about a PDF, but none goes with it");
  if (answer.confidence < MIN_CONFIDENCE) problems.push(`low confidence (${answer.confidence})`);
  if (answer.handoff === "human") problems.push(`team needed: ${answer.handoff_reason || "no reason given"}`);
  return problems;
}
