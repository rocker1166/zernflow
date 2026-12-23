import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/** Runs the sheet's script against a tiny stand-in for Google Sheets. */
function sheet(rows: string[][], work: object = { add: [], fill: [], mark: [] }, status = 200, forms: string[][] = []) {
  const sent: { key: string; rows?: string[][]; done?: string[] }[] = [];
  const grid = rows.map((r) => [...r]);
  const cell = (r: number, c: number) => grid[r - 1]?.[c - 1] ?? "";
  const range = (r: number, c: number, n = 1, m = 1) => ({
    getDisplayValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => cell(r + i, c + j).replace(/^'/, ""))),
    getDisplayValue: () => cell(r, c).replace(/^'/, ""),
    getFormula: () => (cell(r, c).startsWith("=") ? cell(r, c) : ""),
    setNumberFormat() { return this; },
    setFormula(v: string) { return this.setValue(v); },
    setValue(v: string) {
      while (grid.length < r) grid.push([]);
      grid[r - 1][c - 1] = v;
      return this;
    },
  });
  const tab = { getRange: range, getLastColumn: () => rows[0].length, getMaxRows: () => Math.max(20, grid.length), getName: () => "Kashmir enquiries" };
  // Meta's own tab. Empty here means the sheet has no such tab.
  const formTab = { getLastRow: () => forms.length, getDataRange: () => ({ getDisplayValues: () => forms }) };
  const props: Record<string, string> = {};
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }), setProperties: (p: object) => void Object.assign(props, p) }) },
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n: string) => (n === "Meta form leads" ? (forms.length ? formTab : null) : tab), getSpreadsheetTimeZone: () => "Asia/Kolkata" }), flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Logger: { log() {} },
    UrlFetchApp: {
      fetch: (_: string, o: { payload: string }) => {
        sent.push(JSON.parse(o.payload));
        return { getResponseCode: () => status, getContentText: () => JSON.stringify(work) };
      },
    },
    Utilities: { parseDate: (s: string) => `date ${s}` },
  });
  const code = readFileSync(new URL("./call-sheet.gs", import.meta.url), "utf8");
  vm.runInContext(code, ctx);
  return { grid, sent, collect: vm.runInContext("collect", ctx) as () => void, edit: vm.runInContext("onEdit", ctx) as (e: object) => void, tab };
}

const HEAD = ["S.No", "Date messaged", "Name", "Instagram link", "Number given", "Status", "Response", "Call Date", "Probability"];

describe("the script in the calling sheet", () => {
  it("adds each person once, keeps their text from running as a formula, then reports them done", () => {
    const add = [
      { Name: "Asha", "Instagram link": "https://www.instagram.com/Asha/" },
      { "Date messaged": "2026-12-22", Name: "=HYPERLINK(1)", "Instagram link": "https://www.instagram.com/new/", "Number given": "9800000001", Unknown: "x" },
      { Name: "Same number", "Instagram link": "WhatsApp", "Number given": "9800000001" },
    ];
    const s = sheet([HEAD, ["=ROW()-1", "x", "Asha", "https://www.instagram.com/asha/", "", "No number yet"]], { add, fill: [], mark: ["a"] });
    s.collect();
    expect(s.grid).toHaveLength(3);
    expect(s.grid[2].slice(0, 6)).toEqual(["=ROW()-1", "date 2026-12-22", "'=HYPERLINK(1)", "https://www.instagram.com/new/", "'9800000001", "To call"]);
    expect(s.sent[0].rows).toHaveLength(2);
    expect(s.sent[1].done).toEqual(["a"]);
  });

  it("fills only empty cells, and moves the status on when a number comes in", () => {
    const fill = ["asha", "bela", "nobody"].map((username) => ({ username, phone: "", values: { "Number given": "9800000002" } }));
    const s = sheet(
      [HEAD, ["", "", "Asha", "https://www.instagram.com/asha/", "", "No number yet"], ["", "", "Bela", "https://www.instagram.com/bela/", "ask her", "Not a lead"]],
      { add: [], fill, mark: [] }
    );
    s.collect();
    expect([s.grid[1][4], s.grid[1][5]]).toEqual(["'9800000002", "To call"]);
    expect([s.grid[2][4], s.grid[2][5]]).toEqual(["ask her", "Not a lead"]);
    expect(s.sent).toHaveLength(1);
  });

  it("copies a form lead once, skips a number already there, and never brings back a deleted row", () => {
    const FORM = ["id", "created_time", "ad_name", "full_name", "phone_number"];
    const at = "2026-12-23T14:50:00+05:30";
    const forms = [
      FORM,
      ["l:1", at, "C_Solo-Not-Alone_FORM", "=Kavya", "p:+919800000009"],
      ["l:2", at, "C_Solo-Not-Alone_FORM", "Asha again", "p:+919800000001"],
      ["l:3", at, "", "<test lead: dummy data for full_name>", "<test lead: dummy data for phone_number>"],
    ];
    const s = sheet([HEAD, ["=ROW()-1", "x", "Asha", "https://www.instagram.com/asha/", "9800000001", "Interested"]], undefined, 200, forms);
    s.collect();
    expect(s.grid).toHaveLength(3);
    expect(s.grid[2].slice(0, 6)).toEqual(["=ROW()-1", "date 2026-12-23", "'=Kavya", "'Ad form", "'9800000009", "To call"]);
    expect(s.grid[1][5]).toBe("Interested");
    // ZernFlow hears about the lead in the same run, so a chat from that number is matched to this row.
    expect(s.sent[0].rows).toHaveLength(3);
    s.collect();
    expect(s.grid).toHaveLength(3);
    s.grid.pop();
    s.collect();
    expect(s.grid).toHaveLength(2);
  });

  it("changes nothing when ZernFlow refuses", () => {
    const s = sheet([HEAD, ["", "", "Asha"]], { error: "wrong key" }, 401);
    expect(() => s.collect()).toThrow(/401/);
    expect(s.grid).toHaveLength(2);
  });

  it("keeps Status in step with what the caller types", () => {
    const s = sheet([HEAD, ["", "", "Asha", "", "9800000003", "To call", "", "", ""]]);
    const type = (col: number, v: string) => {
      s.grid[1][col - 1] = v;
      const cell = s.tab.getRange(2, col);
      s.edit({ range: { ...cell, getSheet: () => s.tab, getNumRows: () => 1, getNumColumns: () => 1, getRow: () => 2, getColumn: () => col } });
      return s.grid[1][5];
    };
    expect(type(8, "22nd Dec")).toBe("Follow up");
    expect(type(9, "50%")).toBe("Interested");
    expect(type(9, "0%")).toBe("Not interested");
    s.grid[1][5] = "Booked";
    expect(type(9, "50%")).toBe("Booked");
  });

  it("only touches the look when it formats, and stops if a cell changed", () => {
    const run = (after: string) => {
      const used = new Set<string>();
      let reads = 0;
      const allowed = /^(get|set(Font|Vertical|Horizontal|Wrap|Column|Row|Frozen|Background|Conditional|Ranges)|autoResizeRows|new|when|build)/;
      // Stands in for any sheet, range or rule: every call is noted and returns the same thing again.
      const any: object = new Proxy({}, {
        get: (_, name: string) => (..._args: unknown[]) => {
          used.add(name);
          if (name === "getDisplayValues") return ++reads && [["S.No", "Name", "Instagram link", used.has("autoResizeRows") ? after : "same"]];
          if (name === "getFormulas") return [[""]];
          if (/^get(Max|Last)/.test(name)) return 4;
          return any;
        },
      });
      const lock = { waitLock() {}, releaseLock() {} };
      const ctx = vm.createContext({
        LockService: { getScriptLock: () => lock },
        Logger: { log() {} },
        SpreadsheetApp: { WrapStrategy: { CLIP: "clip" }, flush() {}, getActive: () => any, newConditionalFormatRule: () => any },
      });
      vm.runInContext(readFileSync(new URL("./call-sheet.gs", import.meta.url), "utf8"), ctx);
      vm.runInContext("format()", ctx);
      return [...used].filter((n) => !allowed.test(n));
    };
    expect(run("same")).toEqual([]);
    expect(() => run("other")).toThrow(/a cell changed/);
  });
});
