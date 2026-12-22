import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isTeamMessage, normalizeText, type ChatLine } from "./chat";
import { itineraryRule, linkedSlugs, loadItineraries, matchesTrip, pdfsFor, sendable, withTripLink, type Itinerary } from "./itinerary";
import { sendBubbles } from "./run";
import { turnLine, type LeadTurn } from "./slack-leads";

const pdf = (slug: string, extra: Partial<Itinerary> = {}): Itinerary => ({
  slug,
  name: `Kaafila ${slug}.pdf`,
  path: `/nope/${slug}.pdf`,
  amounts: [21999, 24999, 5000],
  startDate: "2027-01-23",
  ...extra,
});
const kashmir = pdf("kashmir-1");
const bir = pdf("bir-2");
const LINK = "Here you go: https://kaafila.club/trip/kashmir-1?utm_source=instagram";

describe("which PDF goes with a reply", () => {
  it("goes with the trip link, once per chat", () => {
    expect(pdfsFor([LINK], "", [kashmir, bir], [])).toEqual([kashmir]);
    expect(pdfsFor([LINK], "", [kashmir, bir], ["kashmir-1"])).toEqual([]);
    expect(pdfsFor(["It's ₹21,999 per person."], "", [kashmir], [])).toEqual([]);
  });

  it("goes again when they ask for it, and only if we have one", () => {
    expect(pdfsFor(["Sure!"], "kashmir-1", [kashmir], ["kashmir-1"])).toEqual([kashmir]);
    expect(pdfsFor([LINK], "kashmir-1", [kashmir], [])).toEqual([kashmir]);
    expect(pdfsFor([LINK], "other-3", [], [])).toEqual([]);
  });

  it("goes with our opening reply, asked for or not", () => {
    expect(pdfsFor(["It's ₹21,999 per person."], "", [kashmir, bir], [], "kashmir-1")).toEqual([kashmir]);
    expect(pdfsFor(["Hey!"], "", [kashmir], ["kashmir-1"], "kashmir-1")).toEqual([]);
    expect(pdfsFor(["https://kaafila.club/trip/bir-2"], "", [kashmir, bir], [], "kashmir-1")).toEqual([bir]);
    expect(pdfsFor(["Hey!"], "", [bir], [], "kashmir-1")).toEqual([]);
    expect(itineraryRule([kashmir], [], "kashmir-1")).toContain("OPENING reply");
    expect(itineraryRule([kashmir], [], "")).not.toContain("OPENING");
  });

  it("sends two at most", () => {
    const many = ["a", "b", "c"].map((s) => pdf(s));
    expect(pdfsFor(["a", "b", "c"].map((s) => `https://kaafila.club/trip/${s}`), "", many, [])).toHaveLength(2);
  });

  it("always comes with the trip link", () => {
    const out = withTripLink(["Sure, attached!", "Your number?"], [kashmir], "instagram");
    expect(linkedSlugs(out[0])).toEqual(["kashmir-1"]);
    expect(out[1]).toBe("Your number?");
    expect(withTripLink([LINK], [kashmir], "instagram")).toEqual([LINK]);
  });

  it("is never sent when the live price or date moved on", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const live = { slug: "kashmir-1", startDate: "2027-01-23", pricePaise: 2199900, priceOptions: [{ label: "Triple", pricePaise: 2199900 }, { label: "Double", pricePaise: 2499900 }] };
    expect(matchesTrip(kashmir, live as never)).toBe(true);
    expect(matchesTrip(kashmir, { ...live, pricePaise: 2099900 } as never)).toBe(false);
    expect(matchesTrip(kashmir, { ...live, startDate: "2027-01-30" } as never)).toBe(false);
    expect(sendable([kashmir, bir], [live] as never)).toEqual([kashmir]);
    expect(sendable([kashmir], [])).toEqual([]);
  });

  it("tells the model what it can attach", () => {
    expect(itineraryRule([], [])).toContain("don't mention a PDF");
    expect(itineraryRule([kashmir, bir], ["kashmir-1"])).toMatch(/kashmir-1: ALREADY SENT[\s\S]*bir-2: not sent yet/);
  });

  it("reads only PDFs that have their facts file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kb-"));
    await mkdir(path.join(dir, "itineraries"));
    await writeFile(path.join(dir, "itineraries/a.pdf"), "x");
    await writeFile(path.join(dir, "itineraries/a.json"), JSON.stringify({ name: "A.pdf", amounts: [1], startDate: "2027-01-01" }));
    await writeFile(path.join(dir, "itineraries/b.pdf"), "x");
    expect((await loadItineraries(dir)).map((p) => p.slug)).toEqual(["a"]);
    expect(await loadItineraries("/does/not/exist")).toEqual([]);
  });
});

describe("our own PDF in the chat", () => {
  const line = (from: "us" | "them", at: number, text: string, media: string[] = []): ChatLine => ({ from, at, text, media });
  const bot = new Set([normalizeText("The plan is attached.")]);
  it("is not taken for a team member writing", () => {
    const chat = [line("them", 0, "itinerary?"), line("us", 60_000, "The plan is attached."), line("us", 70_000, "", ["file"])];
    expect(isTeamMessage(chat, 2, bot)).toBe(false);
  });
  it("a file a person sends later still counts as the team", () => {
    const chat = [line("them", 0, "itinerary?"), line("us", 60_000, "The plan is attached."), line("us", 600_000, "", ["file"])];
    expect(isTeamMessage(chat, 2, bot)).toBe(true);
  });
});

describe("sending", () => {
  afterEach(() => vi.useRealTimers());

  async function run(pdfs: Itinerary[], refusePdf = false) {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    const rows: Array<Record<string, unknown>> = [];
    const zernio = {
      media: { getMediaPresignedUrl: async () => ({ data: { uploadUrl: "https://up.test", publicUrl: "https://cdn.test/k.pdf" } }) },
      messages: {
        sendInboxMessage: async ({ body }: { body: Record<string, unknown> }) => {
          if (refusePdf && body.attachmentUrl) return { error: { message: "not allowed" } };
          sent.push(body);
          return { data: { data: { messageId: String(sent.length) } } };
        },
      },
    };
    const db = {
      from: () => ({
        insert: async (r: Record<string, unknown>) => void rows.push(r),
        update: () => ({ eq: async () => ({}) }),
      }),
    };
    vi.stubGlobal("fetch", async () => ({ ok: true }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = await mkdtemp(path.join(tmpdir(), "pdf-"));
    const file = path.join(dir, "k.pdf");
    await writeFile(file, "%PDF");
    const done = sendBubbles(db as never, zernio as never, {
      conversationId: "c",
      lateConversationId: "l",
      accountId: "a",
      bubbles: [LINK, "Could you share your number?"],
      pdfs: pdfs.map((p) => ({ ...p, path: file })),
    });
    let result: Awaited<typeof done> | undefined;
    void done.then((r) => (result = r));
    while (!result) await vi.advanceTimersByTimeAsync(500);
    vi.unstubAllGlobals();
    return { sent, rows, result };
  }

  it("puts the PDF after the link and before the number question, and remembers it", async () => {
    const { sent, rows, result } = await run([kashmir]);
    expect(sent.map((b) => b.message ?? b.attachmentType)).toEqual([LINK, "file", "Could you share your number?"]);
    expect(sent[1]).toMatchObject({ attachmentUrl: "https://cdn.test/k.pdf", attachmentName: "Kaafila kashmir-1.pdf" });
    expect(rows[1].attachments).toEqual([expect.objectContaining({ itinerary: "kashmir-1" })]);
    expect(result.failedPdfs).toEqual([]);
  });

  it("still finishes the reply and says so when the platform refuses the PDF", async () => {
    const { sent, result } = await run([kashmir], true);
    expect(sent.map((b) => b.message)).toEqual([LINK, expect.stringContaining("isn't going through"), "Could you share your number?"]);
    expect(result.failedPdfs).toEqual(["Kaafila kashmir-1.pdf"]);
    expect(result.texts).toHaveLength(3);
  });

  it("shows in the Slack thread", () => {
    const t = { theirMessage: "hi", status: "sent", problems: [], answer: { reply: ["ok"] }, pdfs: ["A.pdf", "B.pdf"], failedPdfs: ["B.pdf"] } as unknown as LeadTurn;
    expect(turnLine(t)).toMatch(/:paperclip: A\.pdf\n:warning: .*B\.pdf/);
  });
});
