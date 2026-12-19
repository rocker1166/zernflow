import { describe, expect, it, vi } from "vitest";
import { saveAds } from "./run";

/** contact_channels and conversations, just enough of PostgREST for saveAds. */
function fakeDb(people: Record<string, string>, chats: { contact_id: string; ad_id: string | null; ad_title?: string | null }[]) {
  const from = (table: string) => {
    const eq: Record<string, unknown> = {};
    let patch: Record<string, unknown> | null = null;
    let ids: string[] = [];
    const run = () => {
      if (table === "contact_channels")
        return ids.filter((i) => people[i]).map((i) => ({ platform_sender_id: i, contact_id: people[i] }));
      const hit = chats.filter((c) => c.contact_id === eq.contact_id && c.ad_id === null);
      hit.forEach((c) => Object.assign(c, patch));
      return hit.map(() => ({ id: "x" }));
    };
    const q = {
      select: () => q,
      update: (p: Record<string, unknown>) => ((patch = p), q),
      eq: (k: string, v: unknown) => ((eq[k] = v), q),
      is: () => q,
      in: (_: string, v: string[]) => ((ids = v), q),
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
    };
    return q;
  };
  return { from } as never;
}
const channel = { id: "ig", late_account_id: "acc" };
const ad = (participantId: string, id = "1") => ({ participantId, metadata: { meta_ad_id: id, meta_ad_title: "A_Friends_IG" } });

describe("saveAds", () => {
  it("matches by person, keeps the first ad and reads older pages while there is something to save", async () => {
    const chats = [
      { contact_id: "c1", ad_id: null },
      { contact_id: "c2", ad_id: "old" },
      { contact_id: "c3", ad_id: null },
    ];
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: { data: [ad("p3", "3")], pagination: { hasMore: true, nextCursor: "n2" } } })
      .mockResolvedValueOnce({ data: { data: [{ participantId: "p9" }], pagination: { hasMore: true, nextCursor: "n3" } } });
    const first = { data: [ad("p1"), ad("p2", "2"), ad("stranger")], pagination: { hasMore: true, nextCursor: "n1" } };
    const db = fakeDb({ p1: "c1", p2: "c2", p3: "c3" }, chats);
    await saveAds(db, { messages: { listInboxConversations: list } } as never, channel, first, new Map([["p1", "c1"], ["p2", "c2"]]));
    expect(chats.map((c) => c.ad_id)).toEqual(["1", "old", "3"]);
    expect(list).toHaveBeenCalledTimes(2);
  });
  it("reads no older page when the newest has nothing new", async () => {
    const list = vi.fn();
    const first = { data: [{ participantId: "p1" }], pagination: { hasMore: true, nextCursor: "n1" } };
    await saveAds(fakeDb({}, []), { messages: { listInboxConversations: list } } as never, channel, first, new Map([["p1", "c1"]]));
    expect(list).not.toHaveBeenCalled();
  });
});
