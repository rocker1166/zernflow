import { getWorkspace } from "@/lib/workspace";
import { InboxView } from "./inbox-view";
import { loadAccounts } from "@/lib/accounts";

const CHAT =
  "*, contacts(*, contact_channels(channel_id, platform_username, platform_sender_id), contact_tags(tag_id))" as const;

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { workspace, supabase } = await getWorkspace();
  const { c: openId } = await searchParams;

  const [{ data: conversations }, { data: leads }, { data: tags }, accounts] = await Promise.all([
    supabase
      .from("conversations")
      .select(CHAT)
      .eq("workspace_id", workspace.id)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      // Enough for the tag filter to mean something.
      .limit(500),
    // Everyone with a number (typed, or they write on WhatsApp), from an ad, or pinned, however old the chat: leads must not drop off the filter.
    supabase
      .from("conversations")
      .select(CHAT)
      .eq("workspace_id", workspace.id)
      .or("shared_phone.not.is.null,platform.eq.whatsapp,ad_id.not.is.null,pinned_at.not.is.null")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(1000),
    supabase.from("tags").select("id, name, color, category").eq("workspace_id", workspace.id).order("name"),
    loadAccounts(supabase, workspace.id),
  ]);

  // ?c=<id> opens one conversation (links from Comment to DM activity). Fetch it when it is
  // older than the ones loaded.
  const loaded = new Set((conversations ?? []).map((c) => c.id));
  let list = [...(conversations ?? []), ...(leads ?? []).filter((c) => !loaded.has(c.id))];
  if (openId && !list.some((c) => c.id === openId)) {
    const { data: extra } = await supabase
      .from("conversations")
      .select(CHAT)
      .eq("workspace_id", workspace.id)
      .eq("id", openId)
      .maybeSingle();
    if (extra) list = [extra, ...list];
  }

  return (
    <InboxView
      conversations={list}
      tags={tags ?? []}
      accounts={accounts}
      workspaceId={workspace.id}
      initialSelectedId={openId ?? null}
    />
  );
}
