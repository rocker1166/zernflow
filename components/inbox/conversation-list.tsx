"use client";

import { useState, useEffect } from "react";
import { Mail, MessageSquare, Megaphone, Phone, Pin, PinOff, Search, type LucideIcon } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { PlatformIcon } from "@/components/platform-icon";
import { ContactAvatar } from "@/components/inbox/contact-avatar";
import { FacetMenu } from "@/components/contacts/facet-menu";
import { DateMenu, type DateChoice } from "@/components/inbox/date-menu";
import { adNames } from "@/lib/ad-source";
import { ANY_AD, chatPhone, compareChats, matchesInbox, wearsTag, type InboxFilter } from "@/lib/inbox-filter";
import { whatsappNumber } from "@/lib/profile-link";
import type { Account } from "@/lib/accounts";
import { TagChip } from "@/components/tag-chip";
import { compareTags, groupTags, SIGNAL } from "@/lib/smart-tags/taxonomy";
import type { Database, Platform, ConversationStatus } from "@/lib/types/database";

export type Conversation = Database["public"]["Tables"]["conversations"]["Row"] & {
  contacts:
    | (Database["public"]["Tables"]["contacts"]["Row"] & {
        contact_tags?: { tag_id: string }[];
        contact_channels?: { channel_id: string; platform_username: string | null; platform_sender_id: string }[];
      })
    | null;
};
/** Tag groups offered as Inbox filters; the main ones are always on screen. */
const FILTER_GROUPS = ["stage", "person", "intent", "signal", "source", "ai"];
const MAIN_GROUPS = ["stage", "person"];

export type InboxTag = Pick<Database["public"]["Tables"]["tags"]["Row"], "id" | "name" | "color" | "category">;

function formatTime(dateStr: string | null): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) {
    return date.toLocaleDateString([], { weekday: "short" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function ConversationList({
  conversations: initialConversations,
  tags,
  accounts,
  workspaceId,
  selectedId,
  onSelect,
}: {
  conversations: Conversation[];
  tags: InboxTag[];
  accounts: Account[];
  workspaceId: string;
  selectedId: string | null;
  onSelect: (conversation: Conversation) => void;
}) {
  const [conversations, setConversations] = useState(initialConversations);
  const [search, setSearch] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [withPhone, setWithPhone] = useState(false);
  const [unread, setUnread] = useState(false);
  const [adIds, setAdIds] = useState<string[]>([]);
  const [date, setDate] = useState<DateChoice | null>(null);
  const [more, setMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState<ConversationStatus | "all">("open");
  // Relative timestamps depend on the client's clock/locale, which differ from the
  // server's during SSR and trigger a hydration mismatch (React #418, which crashes
  // the inbox in production). Defer time rendering until after mount so the server
  // and the first client render agree.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    setConversations(initialConversations);
  }, [initialConversations]);

  // Subscribe to conversation updates via Realtime
  useEffect(() => {
    const supabase = createClient();

    const channel = supabase
      .channel("conversations-updates")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversations",
          filter: `workspace_id=eq.${workspaceId}`,
        },
        async (payload) => {
          if (payload.eventType === "UPDATE") {
            const updated = payload.new as Database["public"]["Tables"]["conversations"]["Row"];
            setConversations((prev) =>
              prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c))
            );
          } else if (payload.eventType === "INSERT") {
            const inserted = payload.new as Database["public"]["Tables"]["conversations"]["Row"];
            // Fetch full conversation with contact
            const { data } = await supabase
              .from("conversations")
              .select("*, contacts(*, contact_channels(channel_id, platform_username, platform_sender_id), contact_tags(tag_id))")
              .eq("id", inserted.id)
              .single();
            if (data) {
              setConversations((prev) => [data as Conversation, ...prev]);
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [workspaceId]);

  const groups = groupTags(tags)
    .filter((g) => FILTER_GROUPS.includes(g.key))
    // "Shared number" has its own button.
    .map((g) => ({ ...g, tags: g.tags.filter((t) => t.name !== SIGNAL.shared_number.name) }))
    .filter((g) => g.tags.length > 0);
  const filter: InboxFilter = {
    withPhone,
    unread,
    openId: selectedId,
    adIds,
    accountIds,
    tagGroups: groups.map((g) => ({ key: g.key, ids: g.tags.filter((t) => tagIds.includes(t.id)).map((t) => t.id) })),
    status: statusFilter,
    search,
    date: date?.range,
  };
  const filtered = conversations.filter((c) => matchesInbox(c, filter)).sort(compareChats);
  const phoneCount = conversations.filter((c) => matchesInbox(c, filter, "phone") && chatPhone(c)).length;
  const unreadCount = conversations.filter((c) => matchesInbox(c, filter, "unread") && c.unread_count > 0).length;
  const byAccount = conversations.filter((c) => matchesInbox(c, filter, "account"));
  const byAd = conversations.filter((c) => c.ad_id && matchesInbox(c, filter, "ad"));
  const ads = adNames(conversations);

  const filtersOn = withPhone || unread || adIds.length > 0 || accountIds.length > 0 || tagIds.length > 0 || date !== null;
  function clearFilters() {
    setWithPhone(false);
    setUnread(false);
    setAdIds([]);
    setAccountIds([]);
    setTagIds([]);
    setDate(null);
  }

  async function togglePin(chat: Conversation) {
    const pinned_at = chat.pinned_at ? null : new Date().toISOString();
    const set = (value: string | null) =>
      setConversations((prev) => prev.map((c) => (c.id === chat.id ? { ...c, pinned_at: value } : c)));
    set(pinned_at);
    const { error } = await createClient().from("conversations").update({ pinned_at }).eq("id", chat.id);
    if (error) {
      set(chat.pinned_at);
      alert("Could not change the pin. Try again.");
    }
  }

  const groupMenu = (group: (typeof groups)[number]) => (
    <FacetMenu
      key={group.key}
      label={group.label}
      options={group.tags.map((t) => ({
        value: t.id,
        label: t.name,
        color: t.color,
        count: conversations.filter((c) => wearsTag(c, t.id) && matchesInbox(c, filter, group.key)).length,
      }))}
      selected={tagIds.filter((id) => group.tags.some((t) => t.id === id))}
      onChange={(selected) =>
        setTagIds((prev) => [...prev.filter((id) => !group.tags.some((t) => t.id === id)), ...selected])
      }
    />
  );
  // The everyday ones are always there; the rest open with "More", and stay while they are in use.
  const main = groups.filter((g) => MAIN_GROUPS.includes(g.key));
  const extra = groups.filter((g) => !MAIN_GROUPS.includes(g.key));
  const inUse = (g: (typeof groups)[number]) => g.tags.some((t) => tagIds.includes(t.id));

  return (
    <div className="flex h-full flex-col border-r border-border bg-background">
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <h2 className="text-sm font-semibold">Inbox</h2>
        <span className="text-xs text-muted-foreground">
          {filtered.length} conversation{filtered.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Search */}
      <div className="p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search conversations..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-lg border border-input bg-background py-2 pl-9 pr-3 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </div>

      {/* Status filter */}
      <div className="flex gap-1 px-3 pb-2">
        {(["all", "open", "closed", "snoozed"] as const).map((status) => (
          <button
            key={status}
            onClick={() => setStatusFilter(status)}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors",
              statusFilter === status
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            )}
          >
            {status}
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-1.5 px-3 pb-2">
        <FilterToggle on={withPhone} onToggle={() => setWithPhone(!withPhone)} icon={Phone} label="Shared number" count={phoneCount} />
        <FilterToggle on={unread} onToggle={() => setUnread(!unread)} icon={Mail} label="Unread" count={unreadCount} />
        <DateMenu
          value={date}
          onChange={setDate}
          count={(range) => conversations.filter((c) => matchesInbox(c, { ...filter, date: range })).length}
        />
        {ads.size > 0 && (
          <FacetMenu
            label="Meta ad"
            options={[
              { value: ANY_AD, label: "Any ad", count: byAd.length },
              ...[...ads]
                .map(([id, label]) => ({ value: id, label, count: byAd.filter((c) => c.ad_id === id).length }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            ]}
            selected={adIds}
            // "Any ad" and single ads replace each other.
            onChange={(next) =>
              setAdIds(next.includes(ANY_AD) && !adIds.includes(ANY_AD) ? [ANY_AD] : next.filter((id) => id !== ANY_AD || next.length === 1))
            }
          />
        )}
        {main.map(groupMenu)}
        {accounts.length > 1 && (more || accountIds.length > 0) && (
          <FacetMenu
            label="Account"
            options={accounts.map((a) => ({
              value: a.id,
              label: a.label,
              count: byAccount.filter((c) => c.channel_id === a.id).length,
            }))}
            selected={accountIds}
            onChange={setAccountIds}
          />
        )}
        {extra.filter((g) => more || inUse(g)).map(groupMenu)}
        {(extra.length > 0 || accounts.length > 1) && (
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore(!more)}
            className="rounded-lg px-1 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {more ? "Less" : "More"}
          </button>
        )}
        {filtersOn && (
          <button
            type="button"
            onClick={clearFilters}
            className="rounded-lg px-2 py-1.5 text-xs font-medium text-primary hover:bg-accent"
          >
            Clear
          </button>
        )}
      </div>

      {/* Conversation list */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <MessageSquare className="h-8 w-8 text-muted-foreground/50" />
            <p className="mt-2 text-sm text-muted-foreground">No conversations found</p>
          </div>
        ) : (
          filtered.map((conversation) => (
            <div key={conversation.id} className="group relative">
              <button
                onClick={() => onSelect(conversation)}
                className={cn(
                  "flex w-full items-start gap-3 border-b border-border p-3 text-left transition-colors hover:bg-accent/50",
                  selectedId === conversation.id && "bg-accent"
                )}
              >
                {/* Avatar with platform badge */}
                <div className="relative flex-shrink-0">
                  <ContactAvatar
                    name={conversation.contacts?.display_name}
                    src={conversation.contacts?.avatar_url}
                    className="h-10 w-10 text-sm"
                  />
                  <div className="absolute -bottom-0.5 -right-0.5 flex h-4.5 w-4.5 items-center justify-center rounded-full border-2 border-background bg-background">
                    <PlatformIcon
                      platform={conversation.platform}
                      className="h-3 w-3"
                      size={12}
                    />
                  </div>
                </div>

                {/* Content */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between">
                    <p className="truncate text-sm font-medium">
                      {conversation.contacts?.display_name ?? "Unknown"}
                    </p>
                    <span
                      suppressHydrationWarning
                      className="ml-2 flex flex-shrink-0 items-center gap-1 text-[11px] text-muted-foreground group-hover:invisible [@media(hover:none)]:visible [@media(hover:none)]:mr-7"
                    >
                      {conversation.pinned_at && <Pin aria-label="Pinned" className="h-3 w-3 fill-current text-primary" />}
                      {mounted ? formatTime(conversation.last_message_at) : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {conversation.last_message_preview ?? "No messages yet"}
                    </p>
                    {conversation.unread_count > 0 && (
                      <span className="ml-2 flex h-5 min-w-5 flex-shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">
                        {conversation.unread_count}
                      </span>
                    )}
                  </div>
                  {chatPhone(conversation) && (
                    <p className="mt-1 flex items-center gap-1 text-xs tabular-nums text-foreground">
                      <Phone aria-label="Shared number" className="h-3 w-3 text-muted-foreground" />
                      {whatsappNumber(chatPhone(conversation))}
                    </p>
                  )}
                  {conversation.ad_id && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                      <Megaphone aria-label="From the Meta ad" className="h-3 w-3 flex-shrink-0" />
                      <span className="truncate">{ads.get(conversation.ad_id)}</span>
                    </p>
                  )}
                  <RowTags tags={tags.filter((t) => wearsTag(conversation, t.id))} />
                </div>
              </button>
              <button
                type="button"
                onClick={() => togglePin(conversation)}
                title={conversation.pinned_at ? "Unpin" : "Pin to the top"}
                aria-label={conversation.pinned_at ? "Unpin chat" : "Pin chat to the top"}
                className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
              >
                {conversation.pinned_at ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function FilterToggle({
  on,
  onToggle,
  icon: Icon,
  label,
  count,
}: {
  on: boolean;
  onToggle: () => void;
  icon: LucideIcon;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
        on
          ? "border-primary bg-primary/10 text-primary"
          : "border-input text-muted-foreground hover:bg-accent hover:text-foreground"
      )}
    >
      <Icon className="h-3 w-3" />
      {label}
      <span className="tabular-nums">{count}</span>
    </button>
  );
}

/** What matters while scanning chats: the stage, who they are and what they want. */
function RowTags({ tags }: { tags: InboxTag[] }) {
  const shown = tags
    .filter((t) => t.category === "stage" || t.category === "person" || t.category === "intent" || t.category === "ai")
    .sort(compareTags);
  if (shown.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {shown.map((t) => (
        <TagChip key={t.id} tag={t} solid={t.category === "stage"} className="px-1.5 py-0 text-[10px]" />
      ))}
    </div>
  );
}
