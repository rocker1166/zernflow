/** Which chats the Inbox list shows, and the counts on its filters. Pure. */

import { whatsappNumber } from "@/lib/profile-link";
import type { ConversationStatus } from "@/lib/types/database";

export interface FilterableChat {
  id: string;
  channel_id: string;
  platform: string;
  status: ConversationStatus;
  last_message_preview: string | null;
  shared_phone: string | null;
  unread_count: number;
  ad_id: string | null;
  pinned_at: string | null;
  last_message_at: string | null;
  created_at: string;
  contacts: {
    display_name: string | null;
    contact_tags?: { tag_id: string }[];
    contact_channels?: { platform_sender_id?: string | null; channel_id?: string | null }[];
  } | null;
}

export interface InboxFilter {
  withPhone: boolean;
  unread: boolean;
  /** Opening an unread chat reads it; it stays in the unread list while it is open. */
  openId: string | null;
  /** Meta ad ids; ANY_AD is every chat that came from an ad. */
  adIds: string[];
  accountIds: string[];
  /** The chosen tags of each tag group: any of them inside a group, every group. */
  tagGroups: { key: string; ids: string[] }[];
  status: ConversationStatus | "all";
  search: string;
}

export const ANY_AD = "any";

/** The number we can call them on: the one they typed, or on WhatsApp the one they write from. */
export function chatPhone(c: FilterableChat): string | null {
  if (c.shared_phone) return c.shared_phone;
  if (c.platform !== "whatsapp") return null;
  const sender = c.contacts?.contact_channels?.find((cc) => cc.channel_id === c.channel_id)?.platform_sender_id;
  return whatsappNumber(sender) ? sender!.replace(/\D/g, "") : null;
}

export const wearsTag = (c: FilterableChat, id: string) => Boolean(c.contacts?.contact_tags?.some((t) => t.tag_id === id));

/**
 * `except` leaves one filter out ("phone", "unread", "ad", "account" or a tag group's key). A filter's own counts are
 * made that way, so each number is what the list will show after choosing it.
 */
export function matchesInbox(c: FilterableChat, f: InboxFilter, except?: string): boolean {
  if (f.withPhone && except !== "phone" && !chatPhone(c)) return false;
  if (f.unread && except !== "unread" && c.unread_count === 0 && c.id !== f.openId) return false;
  if (f.adIds.length && except !== "ad" && !(c.ad_id && (f.adIds.includes(ANY_AD) || f.adIds.includes(c.ad_id)))) return false;
  if (f.accountIds.length && except !== "account" && !f.accountIds.includes(c.channel_id)) return false;
  for (const g of f.tagGroups) {
    if (g.ids.length && except !== g.key && !g.ids.some((id) => wearsTag(c, id))) return false;
  }
  if (f.status !== "all" && c.status !== f.status) return false;
  if (f.search) {
    const q = f.search.toLowerCase();
    const digits = q.replace(/\D/g, "");
    return (
      Boolean(c.contacts?.display_name?.toLowerCase().includes(q)) ||
      Boolean(c.last_message_preview?.toLowerCase().includes(q)) ||
      (digits.length >= 4 && Boolean(chatPhone(c)?.includes(digits)))
    );
  }
  return true;
}

/** Pinned chats first, then the newest message. */
export function compareChats(a: FilterableChat, b: FilterableChat): number {
  if (Boolean(a.pinned_at) !== Boolean(b.pinned_at)) return a.pinned_at ? -1 : 1;
  return Date.parse(b.last_message_at ?? b.created_at) - Date.parse(a.last_message_at ?? a.created_at);
}
