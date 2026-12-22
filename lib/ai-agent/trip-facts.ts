/**
 * Live trip facts from the Kaafila API (public trip endpoint), cached 5 minutes, and rendered as the one block of
 * facts the agent may quote. Prices, seats, dates and policies are never copied into the knowledge base.
 */

export interface TripView {
  slug: string;
  title: string;
  tagline?: string | null;
  description?: string | null;
  startDate: string;
  endDate: string;
  durationDays?: number | null;
  pricePaise: number;
  gstBps?: number | null;
  seatsLeft?: number | null;
  groupMax?: number | null;
  status?: string | null;
  closed?: boolean | null;
  bookingsOpen?: boolean | null;
  bookingsCloseOn?: string | null;
  priceOptions?: Array<{ label: string; pricePaise: number; seatsLeft?: number | null }> | null;
  deposit?: { perSeatFromPaise?: number; balanceDueAt?: string | null; available?: boolean } | null;
  host?: { alias?: string | null; agency?: { instagramHandle?: string | null } | null } | null;
  meetingPoint?: string | null;
  inclusions?: string[] | null;
  exclusions?: string[] | null;
  highlights?: Array<{ title?: string; text?: string }> | null;
  itinerary?: TripDay[] | null;
  destinationName?: string | null;
  location?: string | null;
  departingFrom?: string | null;
  pickupPoints?: Array<{ kind?: string; name?: string }> | null;
  fitnessNote?: string | null;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  maxAltitudeM?: number | null;
  minAge?: number | null;
  maxAge?: number | null;
  transport?: string[] | null;
  stayNights?: Array<{ kind: string; nights: number }> | null;
  whatToBring?: string[] | null;
  diet?: string | null;
  difficulty?: string | null;
  faq?: Array<{ q: string; a: string }> | null;
  policies?: Array<{ title: string; lines?: string[]; summary?: string }> | null;
  extraInfo?: Array<{ title: string; items?: string[] }> | null;
}

export interface TripActivity {
  title?: string;
  note?: string | null;
  time?: string | null;
  kind?: string | null;
  place?: { name?: string } | null;
  optional?: boolean | null;
  atOwnCost?: boolean | null;
  conditional?: string | null;
  driveKm?: number | null;
  driveHours?: number | null;
  costPaise?: number | null;
}

export interface TripDay {
  dayNo: number;
  title?: string;
  summary?: string;
  activities?: TripActivity[] | null;
  meals?: string[] | null;
  packedMeals?: string[] | null;
  stay?: { kind?: string; name?: string; note?: string | null } | null;
  notes?: string[] | null;
  altitudeM?: number | null;
  blocks?: Array<{ title?: string; body?: string; text?: string; items?: string[] }> | null;
}

/** One open trip in the catalogue (the public list endpoint). */
export interface TripCard {
  slug: string;
  title: string;
  destinationName?: string | null;
  location?: string | null;
  startDate: string;
  endDate: string;
  durationDays?: number | null;
  pricePaise: number;
  priceFrom?: boolean | null;
  gstBps?: number | null;
  seatsLeft?: number | null;
  status?: string | null;
  closed?: boolean | null;
}

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; trip: TripView }>();

export function kaafilaApiUrl(): string {
  return (process.env.KAAFILA_API_URL || "https://api.kaafila.club").replace(/\/$/, "");
}

export function kaafilaSiteUrl(): string {
  return (process.env.KAAFILA_SITE_URL || "https://kaafila.club").replace(/\/$/, "");
}

export async function fetchTrip(slug: string): Promise<TripView> {
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.trip;
  const res = await fetch(`${kaafilaApiUrl()}/v1/trips/${encodeURIComponent(slug)}`, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Kaafila trip ${slug}: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: TripView } & TripView;
  const trip = (body.data ?? body) as TripView;
  cache.set(slug, { at: Date.now(), trip });
  return trip;
}

let catalogue: { at: number; trips: TripCard[] } | null = null;

/** Every trip open for booking, soonest first, cached 5 minutes. */
export async function fetchOpenTrips(): Promise<TripCard[]> {
  if (catalogue && Date.now() - catalogue.at < CACHE_MS) return catalogue.trips;
  const res = await fetch(`${kaafilaApiUrl()}/v1/trips?limit=50`, {
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Kaafila trips list: HTTP ${res.status}`);
  const body = (await res.json()) as { items?: TripCard[]; data?: { items?: TripCard[] } };
  const trips = (body.items ?? body.data?.items ?? [])
    .filter((t) => !t.closed && (t.status ?? "open") === "open")
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  catalogue = { at: Date.now(), trips };
  return trips;
}

/** The one-line-per-trip list the agent may share. Pure. */
export function renderCatalogue(trips: TripCard[], platform: string): string {
  if (!trips.length) return "(no other trips open for booking right now)";
  return trips
    .map((t) => {
      const gst = (t.gstBps ?? 0) / 100;
      const price = `${t.priceFrom ? "from " : ""}${rupees(t.pricePaise)}${gst ? ` + ${gst}% GST` : ""}`;
      const seats = t.seatsLeft != null ? `, ${t.seatsLeft} seats left` : "";
      return `- ${t.title} (${t.location ?? t.destinationName ?? ""}): ${day(t.startDate)} to ${day(t.endDate)}, ${price} per person${seats}. Link: ${bookingUrl(t.slug, platform)}`;
    })
    .join("\n");
}

/** Prices on the catalogue the agent may say. */
export function catalogueAmounts(trips: TripCard[]): number[] {
  return trips.flatMap((t) => {
    const out = [Math.round(t.pricePaise / 100)];
    if (t.gstBps) out.push(Math.round((t.pricePaise * (1 + t.gstBps / 10_000)) / 100));
    return out;
  });
}

/**
 * Another open trip their words name ("Kedarkantha?"), so the agent can answer about it in full. Matches the
 * destination or any distinctive word of the title (5+ letters). Pure.
 */
export function mentionedTrip(trips: TripCard[], theirText: string, exceptSlug?: string | null): TripCard | null {
  const text = ` ${theirText.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  // Words any traveller uses ("solo travel", "travel page"): never enough to name a trip.
  const COMMON = new Set([
    "winter", "summer", "trip", "trips", "trek", "treks", "with", "days", "summit", "expedition", "valley", "houseboat", "weekend",
    "travel", "travels", "traveller", "travellers", "traveler", "travelers", "slow", "second", "edition", "first", "third",
    "group", "women", "girls", "solo", "escape", "retreat", "holiday", "journey", "adventure", "camping", "tour",
  ]);
  for (const t of trips) {
    if (t.slug === exceptSlug) continue;
    const words = [t.destinationName ?? "", ...t.title.split(/[^A-Za-z]+/)]
      .map((w) => w.toLowerCase())
      .filter((w) => w.length >= 5 && !COMMON.has(w));
    // The place itself counts at any length ("Bir"); other title words only when long and not everyday words.
    const place = (t.destinationName ?? "").toLowerCase().trim();
    if (place.length >= 3 && !COMMON.has(place) && text.includes(` ${place} `)) return t;
    if (words.some((w) => text.includes(` ${w} `))) return t;
  }
  return null;
}

export function rupees(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
}

function day(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso.length === 10 ? `${iso}T00:00:00+05:30` : iso).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function bookingUrl(slug: string, platform: string): string {
  const source = platform === "facebook" || platform === "whatsapp" ? platform : "instagram";
  return `${kaafilaSiteUrl()}/trip/${slug}?utm_source=${source}&utm_medium=dm&utm_campaign=ai-agent`;
}

/** Every rupee amount the agent may say for this trip: prices, price + GST, deposit. */
export function tripAmounts(trip: TripView): number[] {
  const gst = (trip.gstBps ?? 0) / 10_000;
  const prices = [trip.pricePaise, ...(trip.priceOptions ?? []).map((o) => o.pricePaise)];
  const out = new Set<number>();
  for (const p of prices) {
    out.add(Math.round(p / 100));
    if (gst) out.add(Math.round((p * (1 + gst)) / 100));
  }
  if (trip.deposit?.perSeatFromPaise) out.add(Math.round(trip.deposit.perSeatFromPaise / 100));
  for (const d of trip.itinerary ?? []) for (const a of d.activities ?? []) if (a.costPaise) out.add(Math.round(a.costPaise / 100));
  return [...out];
}

/** The facts block. Pure. */
export function renderTripFacts(trip: TripView, platform: string, now = new Date()): string {
  const gstPct = (trip.gstBps ?? 0) / 100;
  const L: string[] = [];
  const open = trip.bookingsOpen !== false && !trip.closed && trip.status !== "closed";
  L.push(`Trip: ${trip.title}`);
  if (trip.tagline) L.push(trip.tagline);
  L.push(`Dates: ${day(trip.startDate)} to ${day(trip.endDate)}${trip.durationDays ? ` (${trip.durationDays} days)` : ""}`);
  if (trip.host?.alias) {
    const ig = trip.host.agency?.instagramHandle ? ` (@${trip.host.agency.instagramHandle})` : "";
    L.push(`Host: ${trip.host.alias}${ig}, travels with the group`);
  }
  L.push(`Booking link: ${bookingUrl(trip.slug, platform)}`);
  L.push(
    open
      ? `Bookings: open${trip.bookingsCloseOn ? `, close on ${day(trip.bookingsCloseOn)}` : ""}`
      : "Bookings: CLOSED. Do not send the booking link; offer to tell them about the next trip."
  );
  L.push("");
  L.push(`Prices per person (add ${gstPct}% GST on top):`);
  for (const o of trip.priceOptions?.length ? trip.priceOptions : [{ label: "Per person", pricePaise: trip.pricePaise }]) {
    const withGst = gstPct ? ` (${rupees(o.pricePaise * (1 + gstPct / 100))} with GST)` : "";
    const left = "seatsLeft" in o && o.seatsLeft != null ? `, ${o.seatsLeft} seats left` : "";
    L.push(`- ${o.label}: ${rupees(o.pricePaise)} + ${gstPct}% GST${withGst}${left}`);
  }
  if (trip.seatsLeft != null) L.push(`Seats left in total: ${trip.seatsLeft}`);
  if (trip.groupMax) L.push(`Group size: up to ${trip.groupMax} travellers plus the host`);
  if (trip.deposit?.available && trip.deposit.perSeatFromPaise) {
    const due = trip.deposit.balanceDueAt ? `, rest due by ${day(trip.deposit.balanceDueAt)}` : "";
    L.push(`Deposit: lock a seat with ${rupees(trip.deposit.perSeatFromPaise)} per seat${due}`);
  }
  if (trip.meetingPoint) L.push(`Meeting point: ${trip.meetingPoint}`);
  const pick = (trip.pickupPoints ?? []).filter((p) => p.name);
  if (pick.length) L.push(`Pickup and drop: ${pick.map((p) => `${p.kind ?? "pickup"} at ${p.name}`).join("; ")}`);
  else if (trip.departingFrom) L.push(`Starts from: ${trip.departingFrom}`);
  if (trip.stayNights?.length) L.push(`Nights: ${trip.stayNights.map((n) => `${n.nights} in a ${n.kind}`).join(", ")}`);
  if (trip.checkInTime || trip.checkOutTime) L.push(`Hotel check-in ${trip.checkInTime ?? "?"}, check-out ${trip.checkOutTime ?? "?"}`);
  if (trip.transport?.length) L.push(`Transport: ${trip.transport.join("; ")}`);
  if (trip.maxAltitudeM) L.push(`Highest point: ${trip.maxAltitudeM.toLocaleString("en-IN")} m`);
  if (trip.fitnessNote) L.push(`Fitness: ${trip.fitnessNote}`);
  if (trip.minAge || trip.maxAge) L.push(`Age: ${trip.minAge ?? "any"} to ${trip.maxAge ?? "any"}`);
  if (trip.difficulty) L.push(`Difficulty: ${trip.difficulty}`);
  if (trip.diet) L.push(`Food: ${trip.diet === "veg_non_veg" ? "veg and non-veg" : trip.diet.replace(/_/g, " ")}`);
  list(L, "Included", trip.inclusions);
  list(L, "Not included", trip.exclusions);
  if (trip.highlights?.length) list(L, "Highlights", trip.highlights.map((h) => `${h.title}: ${h.text}`));
  if (trip.itinerary?.length) {
    L.push("");
    L.push("Day by day (the full plan):");
    for (const d of trip.itinerary) L.push(...renderDay(d));
  }
  list(L, "What to bring", trip.whatToBring);
  for (const p of trip.policies ?? []) list(L, p.title, p.lines?.length ? p.lines : p.summary ? [p.summary] : []);
  for (const x of trip.extraInfo ?? []) list(L, x.title, x.items);
  if (trip.faq?.length) list(L, "FAQ from the trip page", trip.faq.map((f) => `Q: ${f.q} A: ${f.a}`));
  if (trip.description) {
    L.push("");
    L.push(`About: ${trip.description}`);
  }
  L.push("");
  L.push(`(Facts read ${now.toISOString()}.)`);
  return L.join("\n");
}

/** One day of the plan: every stop with its time, note and whether it costs extra. Pure. */
export function renderDay(d: TripDay): string[] {
  const L = [`Day ${d.dayNo}: ${d.title ?? ""}${d.summary ? `. ${d.summary}` : ""}`];
  for (const a of d.activities ?? []) {
    const bits = [
      a.time ? `${a.time} ` : "",
      a.title ?? a.place?.name ?? "",
      a.place?.name && a.place.name !== a.title ? ` (${a.place.name})` : "",
      a.note ? `: ${a.note}` : "",
      a.driveKm ? ` [drive about ${a.driveKm} km${a.driveHours ? `, ${a.driveHours} h` : ""}]` : "",
      a.optional ? " [optional]" : "",
      a.atOwnCost ? " [at own cost, not included]" : "",
      a.costPaise ? ` [${rupees(a.costPaise)}]` : "",
      a.conditional ? ` [depends on ${a.conditional}]` : "",
    ];
    L.push(`  - ${bits.join("")}`);
  }
  if (d.meals?.length) L.push(`  Meals included: ${d.meals.join(", ")}${d.packedMeals?.length ? ` (packed: ${d.packedMeals.join(", ")})` : ""}`);
  if (d.stay?.name) L.push(`  Night: ${d.stay.kind ?? "stay"} ${d.stay.name}${d.stay.note ? `, ${d.stay.note}` : ""}`);
  if (d.altitudeM) L.push(`  Altitude: ${d.altitudeM.toLocaleString("en-IN")} m`);
  for (const n of d.notes ?? []) L.push(`  Note: ${n}`);
  for (const b of d.blocks ?? []) {
    const body = [b.body ?? b.text ?? "", ...(b.items ?? [])].filter(Boolean).join("; ");
    if (b.title || body) L.push(`  ${b.title ?? "Info"}: ${body}`);
  }
  return L;
}

function list(L: string[], title: string, items: string[] | null | undefined) {
  if (!items?.length) return;
  L.push("");
  L.push(`${title}:`);
  for (const i of items) L.push(`- ${i}`);
}
