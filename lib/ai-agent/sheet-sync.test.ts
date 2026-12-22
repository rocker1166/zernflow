import { describe, expect, it } from "vitest";
import { callsOf, columnLetter, textCell } from "./call-sheet";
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

const chat = (id: string, o: { platform?: string; user?: string; phone?: string; at?: string; tags?: string[]; tagged?: boolean; added?: boolean; name?: string } = {}): ChatRow => ({
  id,
  platform: o.platform ?? "instagram",
  created_at: o.at ?? "2026-12-22T06:00:00Z",
  ad_id: null,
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
    expect(plan.found).toEqual(["asha"]);
  });

  it("fills an empty number for the same Instagram name, and leaves anything typed there alone", () => {
    const plan = planSheet(
      [
        chat("asha", { user: "asha", phone: "9800000001", added: true }),
        chat("bela", { user: "bela", phone: "9800000002" }),
        chat("kavya", { platform: "whatsapp", phone: "9800000003", name: "kavya🪻🪻" }),
      ],
      calls,
      NOW
    );
    expect(plan.fill).toEqual([{ row: 2, phone: "9800000001", name: "asha" }]);
    expect(plan.add).toEqual([]);
  });

  it("adds someone who wrote on both Instagram and WhatsApp once", () => {
    const plan = planSheet([chat("ig", { user: "dev", phone: "9800000004" }), chat("wa", { platform: "whatsapp", phone: "9800000004" })], calls, NOW);
    expect(plan.add.map((p) => p.conversationId)).toEqual(["ig"]);
  });

  it("puts each value under its own column and leaves the caller's columns empty", () => {
    const [p] = planSheet([chat("new", { user: "new_one", phone: "9800000005", name: "=IMPORTXML(1)" })], calls, NOW).add;
    const row = sheetRow(["Name", ...HEAD.filter((h) => h !== "Name"), "Extra"], p, "Price?\nand dates");
    expect(row.slice(0, 5)).toEqual(["'=IMPORTXML(1)", "22 Dec 2026", "https://www.instagram.com/new_one/", "'Price? and dates", "'9800000005"]);
    expect(row.slice(5).every((c) => c === "")).toBe(true);
  });

  it("refuses to add rows to a sheet whose columns were renamed", () => {
    const [p] = planSheet([chat("new", { user: "new_one" })], calls, NOW).add;
    expect(() => sheetRow(HEAD.map((h) => (h === "Number given" ? "Phone" : h)), p, "")).toThrow(/Number given/);
  });
});

it("keeps strangers' text as text and names columns like Sheets does", () => {
  expect(textCell("+91 98")).toBe("'+91 98");
  expect(textCell("  ")).toBe("");
  expect([0, 4, 25, 26, 27].map(columnLetter)).toEqual(["A", "E", "Z", "AA", "AB"]);
});
