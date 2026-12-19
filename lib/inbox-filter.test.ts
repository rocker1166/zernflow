import { describe, expect, it } from "vitest";
import { ANY_AD, chatPhone, compareChats, matchesInbox, type FilterableChat, type InboxFilter } from "./inbox-filter";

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
