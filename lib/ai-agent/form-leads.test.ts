import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { callsOf } from "./call-sheet";
import { renderFunnel } from "./funnel";

// The script runs inside Google Sheets; these are its real functions with Google's parts left out.
const gs = {} as {
  formLeads_: (rows: string[][], seen: Record<string, string>) => { id: string; row: Record<string, string> }[];
  forms_: () => void;
  collect: () => void;
  [k: string]: unknown;
};
runInNewContext(readFileSync("integrations/call-sheet.gs", "utf8"), gs);

const HEAD = ["id", "created_time", "ad_id", "ad_name", "adset_id", "adset_name", "campaign_id", "campaign_name", "form_id", "form_name", "is_organic", "platform", "full_name", "phone_number", "lead_status"];
const lead = (id: string, at: string, ad: string, name: string, phone: string) => [id, at, "ag:1", ad, "as:1", "", "c:1", "", "f:1", "", "false", "ig", name, phone, "CREATED"];

describe("form leads on the calling sheet", () => {
  it("turns a Meta lead into a row the caller can read, on the India date", () => {
    const [l] = gs.formLeads_([HEAD, lead("l:1", "2026-12-23T13:30:00-06:00", "A2_Kirti-Kashmir-Chalein_FORM", "Asha Rao", "p:+919800000001")], {});
    expect(l).toEqual({
      id: "l:1",
      row: {
        "Date messaged": "2026-12-24",
        Name: "Asha Rao",
        "Instagram link": "Ad form",
        "Question asked": "Filled the form on our ad",
        "Number given": "9800000001",
        "Came from": "Ad form: Kirti Kashmir Chalein",
      },
    });
  });

  it("leaves out leads copied before, blank lines and Meta's own test lead", () => {
    const rows = [
      HEAD,
      lead("l:1", "2026-12-23T10:00:00+05:30", "C_Solo-Not-Alone_FORM", "Old", "p:+919800000001"),
      HEAD.map(() => ""),
      lead("l:2", "2026-12-23T10:00:00+05:30", "", "<test lead: dummy data for full_name>", "<test lead: dummy data for phone_number>"),
      lead("l:3", "2026-12-23T10:00:00+05:30", "C_Solo-Not-Alone_FORM", "New", "p:+919800000003"),
    ];
    expect(gs.formLeads_(rows, { "lead:l:1": "1" }).map((l) => l.id)).toEqual(["l:3"]);
  });

  it("stops with an error when Meta's columns change", () => {
    expect(() => gs.formLeads_([["id", "name"], ["l:1", "Asha"]], {})).toThrow(/created_time/);
  });

  it("still copies form leads when ZernFlow is down, and still asks ZernFlow when the form tab is broken", () => {
    const steps: string[] = [];
    const run = (over: Record<string, unknown>) => {
      steps.length = 0;
      Object.assign(gs, {
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => steps.push("unlock") }) },
        SpreadsheetApp: { flush: () => {} },
        Logger: { log: () => {} },
        read_: () => [],
        apply_: () => ({ added: 0, filled: 0 }),
        forms_: () => steps.push("forms"),
        ask_: () => (steps.push("ask"), { add: [], fill: [], mark: [] }),
        ...over,
      });
      try {
        gs.collect();
      } catch (e) {
        steps.push((e as Error).message);
      }
      return [...steps];
    };
    expect(run({ ask_: () => { throw new Error("down"); } })).toEqual(["forms", "unlock", "down"]);
    expect(run({ forms_: () => { throw new Error("broken tab"); } })).toEqual(["ask", "unlock", "broken tab"]);
  });
});

describe("form leads in the daily report", () => {
  const NOW = Date.UTC(2026, 11, 23, 15, 30);
  const SHEET = ["Date messaged", "Name", "Instagram link", "Question asked", "Number given", "Status", "Response", "Call Date", "Call Time", "Probability", "Next Step", "Came from"];
  const row = (day: string, name: string, phone: string, status: string, from: string) => [day, name, "", "", phone, status, "", "", "", "", "", from];
  const report = (rows: string[][]) =>
    renderFunnel({ now: NOW, people: { ok: true, value: [] }, ads: { ok: true, value: null }, seats: { ok: false, error: "x" }, calls: { ok: true, value: callsOf([SHEET, ...rows], NOW) } });

  it("counts them by day and lists who still needs a call", () => {
    const text = report([
      row("23 Dec 2026", "Asha", "9800000001", "To call", "Ad form: Solo Not Alone"),
      row("21 Dec 2026", "Bela", "9800000002", "To call", "Ad form: Kirti Kashmir Chalein"),
      row("23 Dec 2026", "Spam", "9800000003", "Not a lead", "Ad form"),
      row("23 Dec 2026", "Chat", "9800000004", "To call", "Ad: Friends Cancel"),
    ]);
    expect(text).toMatch(/Filled the ad form\s+1\s+2\n/);
    expect(text).toContain("• Asha 9800000001, filled the form 23 Dec");
    expect(text).toMatch(/• Chat 9800000004$/m);
  });

  it("has no such line before the first form lead", () => {
    expect(report([row("23 Dec 2026", "Chat", "9800000004", "To call", "Ad: Friends Cancel")])).not.toContain("ad form");
  });
});
