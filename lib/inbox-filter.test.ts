import { describe, expect, it } from "vitest";
import { ANY_AD, chatPhone, compareChats, dayRange, matchesInbox, presetRange, type FilterableChat, type InboxFilter } from "./inbox-filter";

const chat = (over: Partial<FilterableChat> & { tags?: string[]; sender?: string } = {}): FilterableChat => ({
  id: "c",
  channel_id: "ig",
  unread_count: 0,
  ad_id: null,
  pinned_at: null,
  last_message_at: "2026-12-18T10:00:00Z",
  created_at: "2026-12-01T10:00:00Z",
  platform: "instagram",
  status: "open",
  last_message_preview: "hi",
  shared_phone: null,
  contacts: {
    display_name: "Asha",
    contact_tags: (over.tags ?? []).map((tag_id) => ({ tag_id })),
    contact_channels: [{ platform_sender_id: over.sender ?? "17841400000000000", channel_id: over.channel_id ?? "ig" }],
  },
  ...over,
});
const none: InboxFilter = { withPhone: false, unread: false, openId: null, adIds: [], accountIds: [], tagGroups: [], status: "open", search: "" };

describe("chatPhone", () => {
  it("is the typed number, or the number a WhatsApp person writes from", () => {
    expect(chatPhone(chat({ shared_phone: "919800000001" }))).toBe("919800000001");
    expect(chatPhone(chat({ platform: "whatsapp", channel_id: "wa", sender: "+919800000002" }))).toBe("919800000002");
    expect(chatPhone(chat({ platform: "whatsapp", channel_id: "wa", sender: "919999999999", shared_phone: "918888888888" }))).toBe("918888888888");
  });
  it("never reads an Instagram id as a number", () => {
    expect(chatPhone(chat({ sender: "919800000001" }))).toBeNull();
  });
});

describe("matchesInbox", () => {
  const wa = chat({ platform: "whatsapp", channel_id: "wa", sender: "919800000002", tags: ["traveller"] });
  const creator = chat({ shared_phone: "919800000003", tags: ["creator"] });
  const plain = chat({ tags: ["traveller"] });
  const all = [wa, creator, plain];
  const f: InboxFilter = { ...none, withPhone: true, tagGroups: [{ key: "person", ids: ["traveller"] }] };

  it("Shared number + Traveller keeps the WhatsApp traveller", () => {
    expect(all.filter((c) => matchesInbox(c, f))).toEqual([wa]);
  });
  it("a filter's count follows the other filters", () => {
    expect(all.filter((c) => matchesInbox(c, { ...f, withPhone: false }, "phone") && chatPhone(c))).toHaveLength(1);
    expect(all.filter((c) => matchesInbox(c, f, "person"))).toHaveLength(2);
  });
  it("finds a chat by part of its number, name or last message", () => {
    expect(all.filter((c) => matchesInbox(c, { ...none, search: "98000 00002" }))).toEqual([wa]);
    expect(matchesInbox(plain, { ...none, search: "ash" })).toBe(true);
    expect(matchesInbox(plain, { ...none, search: "zzz" })).toBe(false);
  });
});

describe("ads, unread and pins", () => {
  const a = chat({ id: "a", ad_id: "1", unread_count: 2 });
  const b = chat({ id: "b", ad_id: "2", last_message_at: "2026-12-19T10:00:00Z" });
  const c = chat({ id: "c", pinned_at: "2026-12-10T10:00:00Z", last_message_at: "2026-12-02T10:00:00Z" });
  const show = (f: Partial<InboxFilter>) => [a, b, c].filter((x) => matchesInbox(x, { ...none, ...f })).map((x) => x.id);

  it("one ad, several ads, any ad", () => {
    expect(show({ adIds: ["1"] })).toEqual(["a"]);
    expect(show({ adIds: ["1", "2"] })).toEqual(["a", "b"]);
    expect(show({ adIds: [ANY_AD] })).toEqual(["a", "b"]);
  });
  it("unread keeps the chat that was just opened", () => {
    expect(show({ unread: true })).toEqual(["a"]);
    expect(show({ unread: true, openId: "b" })).toEqual(["a", "b"]);
  });
  it("pinned chats come first, then the newest", () => {
    expect([a, b, c].sort(compareChats).map((x) => x.id)).toEqual(["c", "b", "a"]);
  });
});

describe("date filter", () => {
  const now = Date.parse("2026-12-22T10:00:00Z");
  const at = (iso: string) => chat({ last_message_at: iso });

  it("last 24 hours, 7 and 30 days count back from now", () => {
    const day = presetRange("24h", now);
    expect(matchesInbox(at("2026-12-21T11:00:00Z"), { ...none, date: day })).toBe(true);
    expect(matchesInbox(at("2026-12-21T09:00:00Z"), { ...none, date: day })).toBe(false);
    expect(matchesInbox(at("2026-12-16T11:00:00Z"), { ...none, date: presetRange("7d", now) })).toBe(true);
    expect(matchesInbox(at("2026-11-21T11:00:00Z"), { ...none, date: presetRange("30d", now) })).toBe(false);
  });

  it("today starts at local midnight", () => {
    const { from } = presetRange("today", now);
    const d = new Date(from!);
    expect([d.getHours(), d.getMinutes(), d.getDate()]).toEqual([0, 0, new Date(now).getDate()]);
  });

  it("picked days are whole days, either end may be open", () => {
    const r = dayRange("2026-12-20", "2026-12-20");
    expect(r.to! - r.from!).toBe(24 * 60 * 60 * 1000);
    expect(dayRange("", "2026-12-20").from).toBeNull();
    expect(dayRange("2026-12-20", "").to).toBeNull();
    const noon = new Date("2026-12-20T12:00:00").toISOString();
    expect(matchesInbox(at(noon), { ...none, date: r })).toBe(true);
    expect(matchesInbox(at(new Date("2026-12-21T00:30:00").toISOString()), { ...none, date: r })).toBe(false);
  });

  it("uses when the chat started when it has no message time, and its own count ignores itself", () => {
    const old = chat({ last_message_at: null, created_at: "2026-12-01T10:00:00Z" });
    expect(matchesInbox(old, { ...none, date: presetRange("24h", now) })).toBe(false);
    expect(matchesInbox(old, { ...none, date: presetRange("24h", now) }, "date")).toBe(true);
  });
});
