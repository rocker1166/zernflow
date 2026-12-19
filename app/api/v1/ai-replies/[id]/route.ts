import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { tag } from "@/lib/ai-agent/run";
import { sendDraftItineraries } from "@/lib/ai-agent/itinerary";
import { createZernioClient } from "@/lib/zernio-client";

/**
 * POST /api/v1/ai-replies/:id  { status: "sent" | "dismissed", edited? }
 * A person sent (through the normal Inbox send) or dropped the AI's draft. Row access is checked by RLS.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { status, edited } = (await request.json()) as { status?: string; edited?: boolean };
  if (status !== "sent" && status !== "dismissed") {
    return NextResponse.json({ error: "status must be sent or dismissed" }, { status: 400 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: row, error } = await supabase
    .from("ai_replies")
    .update({
      status,
      sent_at: status === "sent" ? new Date().toISOString() : null,
      sent_by: user.id,
      ...(edited ? { error: "edited by a person" } : {}),
    })
    .eq("id", id)
    .eq("status", "draft")
    .select("workspace_id, contact_id, conversation_id, handoff, messages")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!row) return NextResponse.json({ error: "This draft was already handled." }, { status: 409 });

  if (row.contact_id) {
    await tag(supabase, { workspace_id: row.workspace_id, contact_id: row.contact_id }, {
      answered: status === "sent",
    }).catch((err) => console.error("AI tag update failed:", err));
  }
  const failedPdfs = status === "sent" ? await attachDraftPdfs(supabase, row) : [];
  return NextResponse.json({ ok: true, failedPdfs });
}

/** A sent draft that links to a trip gets the trip's PDF too, like the agent's own replies. Never throws. */
async function attachDraftPdfs(
  supabase: Awaited<ReturnType<typeof createClient>>,
  row: { workspace_id: string; conversation_id: string; messages: unknown }
): Promise<string[]> {
  try {
    const [{ data: conv }, { data: ws }] = await Promise.all([
      supabase.from("conversations").select("late_conversation_id, channels(late_account_id)").eq("id", row.conversation_id).single(),
      supabase.from("workspaces").select("late_api_key_encrypted").eq("id", row.workspace_id).single(),
    ]);
    const accountId = (conv?.channels as { late_account_id: string } | null)?.late_account_id;
    if (!conv?.late_conversation_id || !accountId || !ws?.late_api_key_encrypted) return [];
    return await sendDraftItineraries(
      supabase,
      createZernioClient(ws.late_api_key_encrypted),
      { conversationId: row.conversation_id, lateConversationId: conv.late_conversation_id, accountId },
      (row.messages as string[] | null) ?? []
    );
  } catch (err) {
    console.error("Draft itinerary failed:", err);
    return [];
  }
}
