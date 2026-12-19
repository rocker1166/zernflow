import { describe, expect, it } from "vitest";
import { indianNumbers, phonesIn, sharedPhone } from "./phone";

describe("phonesIn", () => {
  it.each([
    ["9876543210", ["919876543210"]],
    ["+919876543210", ["919876543210"]],
    ["919876543210", ["919876543210"]],
    ["09876543210", ["919876543210"]],
    ["+91 98992-90722 call me", ["919899290722"]],
    ["+91-98765 43210", ["919876543210"]],
    ["98765.43210", ["919876543210"]],
    ["Ph.9876543210", ["919876543210"]],
    ["no9876543210", ["919876543210"]],
    ["age 25 9876543210", ["919876543210"]],
    ["9876543210/8765432109", ["919876543210", "918765432109"]],
    ["9198765432", ["919198765432"]],
    ["https://wa.me/919876543210?text=hi", ["919876543210"]],
    ["+44 7911 123456", ["447911123456"]],
    ["+971501234567 or 9876543210", ["971501234567", "919876543210"]],
    ["₹15000 for 12 people on 12/12/2026", []],
    ["https://www.instagram.com/reel/18146154052591962/", []],
    ["https://x.com/p/9876543210", []],
    ["rahul9876543210@gmail.com", []],
    ["8234 5678 9012", []],
    ["order 12345678901234", []],
    ["", []],
  ])("%s", (text, want) => expect(phonesIn(text)).toEqual(want));
});

it("indianNumbers reads +91 with no space too", () => {
  expect(indianNumbers("call +919876543210 or 6239689033")).toEqual(["9876543210", "6239689033"]);
});

describe("sharedPhone", () => {
  const us = (text: string) => ({ from: "us" as const, text });
  const them = (text: string) => ({ from: "them" as const, text });
  it("is the newest number they typed", () => {
    expect(sharedPhone([them("9876543210"), us("thanks"), them("sorry, 8765432109")])).toBe("918765432109");
  });
  it("is not our own number quoted back", () => {
    expect(sharedPhone([us("Call us on +91 62396 89033"), them("is 6239689033 on WhatsApp?")])).toBeNull();
  });
  it("stays theirs after we repeat it", () => {
    expect(sharedPhone([them("9876543210"), us("We'll call 98765 43210"), them("yes 9876543210")])).toBe("919876543210");
  });
  it("ignores numbers only we sent", () => {
    expect(sharedPhone([us("+91 62396 89033"), them("ok")])).toBeNull();
  });
});
