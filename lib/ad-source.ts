/**
 * Which Meta ad a chat started from. Pure.
 *
 * Zernio tells it twice with different names: on the webhook of the first message after the click
 * (Meta's own names) and on the stored chat (prefixed names). WhatsApp has its own set in both, and its
 * headline is the page that ran the ad, not the ad's name, so it is not kept as a title.
 */

export interface AdSource {
  adId: string;
  adTitle: string | null;
}

/** `metadata.referral` of a message.received webhook. */
export interface WebhookReferral {
  ad_id?: string;
  ads_context_data?: { ad_title?: string } | null;
  source_id?: string;
  source_type?: string;
}

/** `metadata` of a chat in Zernio's inbox list. */
export interface ChatAdMetadata {
  meta_ad_id?: string;
  meta_ad_title?: string;
  ctwa_source_id?: string;
  ctwa_source_type?: string;
}

const source = (adId?: string, adTitle?: string): AdSource | null =>
  adId ? { adId, adTitle: adTitle?.trim() || null } : null;

export function adFromWebhook(r: WebhookReferral | null | undefined): AdSource | null {
  if (!r) return null;
  // A WhatsApp click can also come from an ordinary post ("post"): only ads count.
  return source(r.ad_id, r.ads_context_data?.ad_title) ?? (r.source_type === "ad" ? source(r.source_id) : null);
}

export function adFromChat(m: ChatAdMetadata | null | undefined): AdSource | null {
  if (!m) return null;
  return source(m.meta_ad_id, m.meta_ad_title) ?? (m.ctwa_source_type === "ad" ? source(m.ctwa_source_id) : null);
}

/** An ad's name in Ads Manager, for people: "C_Solo-Not-Alone_IG" -> "C Solo Not Alone". */
export function adLabel(title: string): string {
  return title.replace(/_(IG|FB|WA)$/i, "").replace(/[_-]+/g, " ").trim() || title;
}

/** A name for every ad id among these chats. The same ad on WhatsApp borrows its name from Instagram. */
export function adNames(chats: { ad_id: string | null; ad_title: string | null }[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const c of chats) if (c.ad_id && c.ad_title && !names.has(c.ad_id)) names.set(c.ad_id, adLabel(c.ad_title));
  for (const c of chats) if (c.ad_id && !names.has(c.ad_id)) names.set(c.ad_id, `Ad ...${c.ad_id.slice(-6)}`);
  return names;
}
