import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/** Runs the sheet's script against a tiny stand-in for Google Sheets. */
function sheet(rows: string[][]) {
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
  const ctx = vm.createContext({
    SpreadsheetApp: { getActive: () => ({ getSheetByName: () => tab, getSpreadsheetTimeZone: () => "Asia/Kolkata" }), flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (s: string) => ({ setMimeType: () => s }) },
    Utilities: {
      DigestAlgorithm: {}, Charset: {},
      computeDigest: (_: unknown, s: string) => [...new Int8Array(createHash("sha256").update(s).digest())],
      parseDate: (s: string) => `date ${s}`,
    },
  });
  const code = readFileSync(new URL("./call-sheet.gs", import.meta.url), "utf8");
  vm.runInContext(code.replace("__KEY_HASH__", createHash("sha256").update("k").digest("hex")), ctx);
  const post = (ask: object) => JSON.parse(vm.runInContext("doPost", ctx)({ postData: { contents: JSON.stringify(ask) } }));
  return { grid, post, edit: vm.runInContext("onEdit", ctx) as (e: object) => void, tab };
}

const HEAD = ["S.No", "Date messaged", "Name", "Instagram link", "Number given", "Status", "Response", "Call Date", "Probability"];

describe("the script in the calling sheet", () => {
  it("answers nobody without the key", () => {
    const s = sheet([HEAD]);
    expect(s.post({ op: "read" })).toEqual({ ok: false, error: "wrong key" });
    expect(s.post({ op: "read", key: "k" })).toEqual({ ok: true, rows: [HEAD] });
  });

  it("adds each person once and keeps their text from running as a formula", () => {
    const s = sheet([HEAD, ["=ROW()-1", "x", "Asha", "https://www.instagram.com/asha/", "", "No number yet"]]);
    const add = [
      { Name: "Asha", "Instagram link": "https://www.instagram.com/Asha/" },
      { "Date messaged": "2026-12-22", Name: "=HYPERLINK(1)", "Instagram link": "https://www.instagram.com/new/", "Number given": "9800000001", Unknown: "x" },
      { Name: "Same number", "Instagram link": "WhatsApp", "Number given": "9800000001" },
    ];
    expect(s.post({ op: "apply", key: "k", add, fill: [] })).toEqual({ ok: true, added: 1, filled: 0 });
    expect(s.grid).toHaveLength(3);
    expect(s.grid[2].slice(0, 6)).toEqual(["=ROW()-1", "date 2026-12-22", "'=HYPERLINK(1)", "https://www.instagram.com/new/", "'9800000001", "To call"]);
  });

  it("fills only empty cells, and moves the status on when a number comes in", () => {
    const s = sheet([HEAD, ["", "", "Asha", "https://www.instagram.com/asha/", "", "No number yet"], ["", "", "Bela", "https://www.instagram.com/bela/", "ask her", "Not a lead"]]);
    const fill = ["asha", "bela", "nobody"].map((username) => ({ username, phone: "", values: { "Number given": "9800000002" } }));
    expect(s.post({ op: "apply", key: "k", add: [], fill })).toEqual({ ok: true, added: 0, filled: 1 });
    expect([s.grid[1][4], s.grid[1][5]]).toEqual(["'9800000002", "To call"]);
    expect([s.grid[2][4], s.grid[2][5]]).toEqual(["ask her", "Not a lead"]);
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
});
