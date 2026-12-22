import { describe, expect, it, vi } from "vitest";
import { callsOf, isSheetKey, keepRows, readSheet } from "./call-sheet";
import type { ChatRow } from "./funnel";
import { planSheet, sheetRow } from "./sheet-sync";

const NOW = Date.UTC(2026, 11, 22, 10, 0);
const HEAD = ["Date messaged", "Name", "Instagram link", "Question asked", "Number given", "Response", "Call Date", "Call Time", "Probability", "Next Step"];
const calls = callsOf(
  [
    HEAD,
    ["16 Dec 2026", "Asha", "https://www.instagram.com/asha/", "Price?", "", "", "", "", "", ""],
    ["16 Dec 2026", "Bela", "https://www.instagram.com/bela/", "", "ask again", "", "", "", "", ""],
    ["18 Dec 2026", "Kavya", "Whatsapp", "", "", "", "", "", "", ""],
  ],
  NOW
);

const chat = (id: string, o: { platform?: string; user?: string; phone?: string; at?: string; tags?: string[]; tagged?: boolean; added?: boolean; name?: string; ad?: [string, string | null] } = {}): ChatRow => ({
  id,
  platform: o.platform ?? "instagram",
  created_at: o.at ?? "2026-12-22T06:00:00Z",
  ad_id: o.ad?.[0] ?? null,
  ad_title: o.ad?.[1] ?? null,
  shared_phone: o.phone ? `91${o.phone}` : null,
  sheet_added_at: o.added ? "2026-12-22T06:05:00Z" : null,
  contacts: {
    display_name: o.name ?? id,
    contact_channels: [{ platform_sender_id: o.platform === "whatsapp" ? `91${o.phone}` : id, platform_username: o.user ?? null }],
    contact_tags: (o.tags ?? []).map((t) => ({ tags: { name: t } })),
    contact_tagging: { tagged_at: o.tagged === false ? null : "2026-12-22T06:01:00Z" },
  },
});

describe("what goes on the calling sheet", () => {
  it("adds only new travellers, and never one the team deleted", () => {
    const plan = planSheet(
      [
        chat("new", { user: "new_one" }),
        chat("asha", { user: "Asha" }),
        chat("deleted", { user: "gone", added: true }),
        chat("creator", { user: "creator", tags: ["Creator"] }),
        chat("old", { user: "old", at: "2026-12-12T06:00:00Z" }),
        chat("untagged", { user: "just_wrote", at: "2026-12-22T09:58:00Z", tagged: false }),
        chat("late", { user: "never_tagged", at: "2026-12-22T09:40:00Z", tagged: false }),
      ],
      calls,
      NOW
    );
    expect(plan.add.map((p) => p.conversationId)).toEqual(["new", "late"]);
    expect(plan.fill.map((f) => f.id)).toEqual(["asha"]);
  });

  it("fills an empty number for the same Instagram name, and leaves anything typed there alone", () => {
    const plan = planSheet(
      [
        chat("asha", { user: "asha", phone: "9800000001", added: true }),
        chat("bela", { user: "bela", phone: "9800000002", added: true }),
        chat("kavya", { platform: "whatsapp", phone: "9800000003", name: "kavya🪻🪻" }),
      ],
      calls,
      NOW
    );
    expect(plan.fill).toEqual([{ id: "", username: "asha", phone: "", values: { "Number given": "9800000001" } }]);
    expect(plan.add).toEqual([]);
  });

  it("gives a row the team typed its ad and chat link, once", () => {
    const seen = [chat("asha", { user: "asha", ad: ["1", null] }), chat("x", { user: "x", ad: ["1", "A_Friends-Cancel_IG"], added: true })];
    const [f] = planSheet(seen, calls, NOW).fill;
    expect(f.username).toBe("asha");
    expect(f.values["Came from"]).toBe("Ad: Friends Cancel");
    expect(f.values["ZernFlow chat"]).toMatch(/inbox\?c=asha$/);
    expect(planSheet([{ ...seen[0], sheet_added_at: "2026-12-22T06:05:00Z" }], calls, NOW).fill).toEqual([]);
  });

  it("adds someone who wrote on both Instagram and WhatsApp once", () => {
    const plan = planSheet([chat("ig", { user: "dev", phone: "9800000004" }), chat("wa", { platform: "whatsapp", phone: "9800000004" })], calls, NOW);
    expect(plan.add.map((p) => p.conversationId)).toEqual(["ig"]);
  });

  it("names every value by its column, in the India date", () => {
    const c = chat("new", { user: "new_one", phone: "9800000005", name: "=IMPORTXML(1)", at: "2026-12-21T19:00:00Z" });
    const [p] = planSheet([c], calls, NOW).add;
    expect(sheetRow(p, c, new Map(), "Price?\nand dates")).toEqual({
      "Date messaged": "2026-12-22",
      Name: "=IMPORTXML(1)",
      "Instagram link": "https://www.instagram.com/new_one/",
      "Question asked": "Price? and dates",
      "Number given": "9800000005",
      "Came from": "Instagram, no ad seen",
      "ZernFlow chat": "https://zernflow.updesk.in/dashboard/inbox?c=new",
    });
  });
});

describe("the script's key and rows", () => {
  it("accepts only the exact key, and nothing while no key is set", () => {
    vi.stubEnv("CALL_SHEET_KEY", "k".repeat(64));
    expect([isSheetKey("k".repeat(64)), isSheetKey("k"), isSheetKey(undefined)]).toEqual([true, false, false]);
    vi.stubEnv("CALL_SHEET_KEY", "");
    expect(isSheetKey("")).toBe(false);
    vi.unstubAllEnvs();
  });

  it("gives the report the rows the script sent, but never stale ones", async () => {
    vi.stubEnv("CALL_SHEET_CSV_URL", "");
    keepRows([HEAD], NOW);
    expect(await readSheet(NOW + 5 * 60_000)).toEqual([HEAD]);
    await expect(readSheet(NOW + 60 * 60_000)).rejects.toThrow(/has not called/);
    vi.unstubAllEnvs();
  });
});
