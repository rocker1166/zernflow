import { describe, expect, it } from "vitest";
import { adFromChat, adFromWebhook, adLabel, adNames } from "./ad-source";

describe("the ad behind a chat", () => {
  it("Instagram and Messenger", () => {
    expect(adFromWebhook({ ad_id: "1", ads_context_data: { ad_title: "A_Friends_IG" } })).toEqual({ adId: "1", adTitle: "A_Friends_IG" });
    expect(adFromChat({ meta_ad_id: "1", meta_ad_title: "A_Friends_IG" })).toEqual({ adId: "1", adTitle: "A_Friends_IG" });
  });
  it("WhatsApp: the ad, never the page name as its title, never a plain post", () => {
    expect(adFromWebhook({ source_id: "1", source_type: "ad" })).toEqual({ adId: "1", adTitle: null });
    expect(adFromChat({ ctwa_source_id: "1", ctwa_source_type: "ad" })).toEqual({ adId: "1", adTitle: null });
    expect(adFromWebhook({ source_id: "1", source_type: "post" })).toBeNull();
  });
  it("nothing when there is no ad", () => {
    expect(adFromWebhook(undefined)).toBeNull();
    expect(adFromChat({})).toBeNull();
  });
});

it("names ads for people, shared between Instagram and WhatsApp", () => {
  expect(adLabel("C_Solo-Not-Alone_IG")).toBe("C Solo Not Alone");
  const names = adNames([
    { ad_id: "1", ad_title: null },
    { ad_id: "1", ad_title: "C_Solo-Not-Alone_IG" },
    { ad_id: "120251911", ad_title: null },
    { ad_id: null, ad_title: null },
  ]);
  expect([...names]).toEqual([["1", "C Solo Not Alone"], ["120251911", "Ad ...251911"]]);
});
