import { describe, expect, it } from "vitest";
import { adDaysOf, notCalled, peopleOf, renderFunnel, type ChatRow, type FunnelInput } from "./funnel";
import { callDaysOf, callsOf, parseCsv } from "./call-sheet";

const parseCalls = (csv: string, now: number) => callsOf(parseCsv(csv), now);

// 22 Dec 2026, 21:00 IST
const NOW = Date.UTC(2026, 11, 22, 15, 30);

const HEAD = "Date messaged,Name,Instagram link,Question asked,Number given,Response,Call Date,Call Time,Probability,Next Step";
const SHEET = [
  HEAD,
  '16 Dec 2026,Asha,https://www.instagram.com/Asha_1/,Price?,9800000001,"Shared the plan, wants time.\n\nCalled again, ""thinking"".",19th Dec | 22nd Dec,16:54 | 12:21,50%,"Next call: 23 Dec, confirm"',
  "17 Dec 2026,Bela,whatsapp,,98000 00002,Denied the price.,21st Dec,14:32,0%,",
  "20 Dec 2026,Chand,WhatsApp,,9800000003,No answer.,21st Dec,11:57,,Next call: 22 Dec",
  "22 Dec 2026,Dev,WhatsApp,,9800000004,,,,,",
  "22 Dec 2026,Esha,https://www.instagram.com/esha/,Hii,,,,,,",
].join("\n");

const chat = (over: Partial<ChatRow> & { sender?: string; user?: string | null; name?: string; tags?: string[] }): ChatRow => {
  const { sender, user, name, tags, ...rest } = over;
  return {
    id: rest.id ?? "c1",
    platform: "instagram",
    created_at: "2026-12-22T06:00:00Z",
    ad_id: null,
    shared_phone: null,
    contacts: {
      display_name: name ?? "Someone",
      contact_channels: sender === undefined ? [] : [{ platform_sender_id: sender, platform_username: user ?? null }],
      contact_tags: ["Traveller", ...(tags ?? [])].map((t) => ({ tags: { name: t } })),
    },
    ...rest,
  };
};

describe("the calling sheet", () => {
  it("reads quoted notes, spaced numbers, call dates and the caller's odds", () => {
    const calls = parseCalls(SHEET, NOW);
    expect(calls).toHaveLength(5);
    expect(calls[0]).toMatchObject({ row: 2, username: "asha_1", phone: "9800000001", probability: 0.5, callDays: ["2026-12-19", "2026-12-22"] });
    expect(calls[0].response).toContain('"thinking"');
    expect(calls[1]).toMatchObject({ phone: "9800000002", probability: 0 });
    expect(calls[2].probability).toBeNull();
    expect(calls[4]).toMatchObject({ phone: "", callDays: [] });
  });

  it("refuses a sheet whose column was renamed instead of counting zero calls", () => {
    expect(() => parseCalls(SHEET.replace("Call Date", "Called on"), NOW)).toThrow(/Call Date/);
  });

  it("puts a December call in the old year when read in January", () => {
    expect(callDaysOf("30th Dec | 2nd Jan", Date.UTC(2027, 0, 3))).toEqual(["2026-12-30", "2027-01-02"]);
  });
});

describe("people who wrote", () => {
  it("counts a person once and leaves out copies, creators and people we wrote to", () => {
    const people = peopleOf([
      chat({ id: "a", sender: "1", user: "Asha_1" }),
      chat({ id: "a2", sender: "1", user: "Asha_1" }),
      chat({ id: "copy" }),
      chat({ id: "b", sender: "2", tags: ["Creator"] }),
      chat({ id: "c", sender: "3", tags: ["We messaged first"] }),
      chat({ id: "d", platform: "whatsapp", sender: "919800000004" }),
    ]);
    expect(people.map((p) => p.conversationId)).toEqual(["a", "d"]);
    expect(people[1].phone).toBe("9800000004");
  });

  it("leaves out people not tagged as travellers yet", () => {
    const c = chat({ sender: "1", user: "like_my_reel" });
    c.contacts!.contact_tags = [{ tags: { name: "Needs reply" } }];
    expect(peopleOf([c])).toEqual([]);
  });

  it("uses the India date, not the UTC one", () => {
    expect(peopleOf([chat({ sender: "1", created_at: "2026-12-21T19:00:00Z" })])[0].day).toBe("2026-12-22");
  });
});

describe("who still needs a call", () => {
  const calls = parseCalls(SHEET, NOW);
  const wa = (id: string, phone: string, over = {}) => chat({ id, platform: "whatsapp", sender: `91${phone}`, name: id, ...over });

  it("lists people missing from the sheet and people on it nobody called", () => {
    const people = peopleOf([
      wa("called", "9800000001"),
      wa("no", "9800000002"),
      wa("Dev", "9800000004"),
      wa("Farah", "9800000006"),
      wa("closed", "9800000007", { tags: ["Not interested"] }),
      wa("old", "9800000008", { created_at: "2026-12-01T06:00:00Z" }),
      chat({ id: "Esha", sender: "9", user: "esha", name: "Esha", shared_phone: "919800000005" }),
      chat({ id: "silent", sender: "10", user: "silent" }),
    ]);
    const waiting = notCalled(people, calls, NOW);
    expect(waiting.map((w) => [w.name, w.gap])).toEqual([
      ["Dev", ""],
      ["Farah", "not on the sheet"],
      ["Esha", "number not on the sheet"],
    ]);
  });
});

describe("the Slack message", () => {
  const input = (over: Partial<FunnelInput> = {}): FunnelInput => ({
    now: NOW,
    people: {
      ok: true,
      value: peopleOf([
        chat({ id: "a", sender: "1", user: "asha_1", shared_phone: "919800000001", created_at: "2026-12-16T18:35:00Z" }),
        chat({ id: "z", sender: "5", name: "<Zed>", shared_phone: "919800000009" }),
      ]),
    },
    calls: { ok: true, value: parseCalls(SHEET, NOW) },
    ads: {
      ok: true,
      value: adDaysOf([
        { date: "2026-12-21", spend: 100, actions: { "onsite_conversion.messaging_conversation_started_7d": 5 } },
        { date: "2026-12-22", spend: 235.36, actions: { "onsite_conversion.messaging_conversation_started_7d": 15 } },
      ]),
    },
    seats: { ok: true, value: { trip: "Kashmir", confirmed: 0, held: 1, total: 12 } },
    ...over,
  });
  const cells = (text: string, label: string) =>
    text.split("\n").find((l) => l.trim().startsWith(label))!.trim().slice(label.length).trim().split(/\s+/);

  it("shows ads, chats, calls and seats for today and the last 7 days", () => {
    const text = renderFunnel(input());
    expect(cells(text, "Ad spend (before tax)")).toEqual(["₹235", "₹335"]);
    expect(cells(text, "Cost per chat")).toEqual(["₹16", "₹17"]);
    expect(cells(text, "New travellers who wrote")).toEqual(["1", "2"]);
    expect(cells(text, "People called")).toEqual(["1", "3"]);
    expect(cells(text, "said no")).toEqual(["0", "1"]);
    expect(text).toContain("0 of 12 seats booked*, 1 on hold");
    expect(text).toContain("*Asha* (50% likely): Called again");
    expect(text).toContain("|&lt;Zed&gt;> 9800000009, wrote 22 Dec, *not on the sheet*");
    expect(text).toContain("*Chand*, last call 21 Dec: Next call: 22 Dec");
  });

  it("says a source failed instead of showing zeros", () => {
    const text = renderFunnel(input({ calls: { ok: false, error: "HTTP 500" }, ads: { ok: true, value: null } }));
    expect(text).toContain("calling sheet could not be read: HTTP 500");
    expect(text).not.toContain("People called");
    expect(text).not.toContain("Ad spend (before tax)");
  });

  it("follows the status the caller picked", () => {
    const rows = [
      ["Name", "Instagram link", "Number given", "Status", "Response", "Call Date", "Probability", "Next Step"],
      ["Gita", "", "9800000011", "Not a lead", "", "", "", ""],
      ["Hari", "", "9800000012", "To call", "", "", "", ""],
      ["Indu", "", "9800000013", "Booked", "Paid", "22nd Dec", "", ""],
      ["Jaya", "", "9800000014", "No answer", "Rang out", "22nd Dec", "", ""],
      ["Kunal", "", "9800000015", "Booked", "Paid", "20th Dec", "50%", ""],
    ];
    const text = renderFunnel(input({ calls: { ok: true, value: callsOf(rows, NOW) } }));
    expect(text).toContain("*Indu* (booked)");
    expect(text).toContain("*Jaya* (no answer)");
    expect(text).toContain("Hari 9800000012");
    expect(text).not.toMatch(/Gita|Kunal/);
  });

  it("warns when the ads stopped spending", () => {
    const text = renderFunnel(input({ ads: { ok: true, value: adDaysOf([{ date: "2026-12-21", spend: 100 }]) } }));
    expect(text).toContain("The ads spent nothing today");
    expect(text).not.toContain("Cost per chat");
  });
});
