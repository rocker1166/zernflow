import { describe, expect, it } from "vitest";
import { customLabel } from "./date-menu";

describe("date filter button text", () => {
  it("names the picked days", () => {
    expect(customLabel("2026-12-20", "2026-12-22")).toBe("20 Dec – 22 Dec");
    expect(customLabel("2026-12-20", "2026-12-20")).toBe("20 Dec");
    expect(customLabel("2026-12-20", "")).toBe("From 20 Dec");
    expect(customLabel("", "2026-12-22")).toBe("Until 22 Dec");
  });
});
