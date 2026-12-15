import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createZernioClient } from "@/lib/zernio-client";
import { messagePreview } from "@/lib/message-preview";
import { cleanValue, isSendable, renderBody, slotsOf, valuesProblem, type WaTemplate } from "@/lib/whatsapp-templates";

/** Zernio allows 60 calls a minute and the live flows share them, so a list is kept for a few minutes. */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; templates: WaTemplate[] }>();

async function loadWhatsAppChat(conversationId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const { data: conversation } = await supabase
    .from("conversations")
    .select("id, platform, workspace_id, contact_id, channel_id, channels(late_account_id), contacts(display_name, is_subscribed)")
    .eq("id", conversationId)
    .single();
  if (!conversation) return { error: NextResponse.json({ error: "Conversation not found" }, { status: 404 }) };
  if (conversation.platform !== "whatsapp") {
    return { error: NextResponse.json({ error: "Templates are for WhatsApp chats only." }, { status: 400 }) };
  }
  const accountId = (conversation.channels as { late_account_id: string } | null)?.late_account_id;
  if (!accountId) return { error: NextResponse.json({ error: "Channel not found" }, { status: 404 }) };

  const { data: workspace } = await supabase
    .from("workspaces")
    .select("late_api_key_encrypted")
    .eq("id", conversation.workspace_id)
    .single();
  if (!workspace?.late_api_key_encrypted) {
    return { error: NextResponse.json({ error: "API key not configured" }, { status: 400 }) };
  }
  const contact = conversation.contacts as { display_name: string | null; is_subscribed: boolean } | null;
  return { supabase, user, conversation, accountId, contact, zernio: createZernioClient(workspace.late_api_key_encrypted) };
}

async function sendableTemplates(zernio: ReturnType<typeof createZernioClient>, accountId: string): Promise<WaTemplate[]> {
  const hit = cache.get(accountId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.templates;
  const res = await zernio.whatsapp.getWhatsAppTemplates({ query: { accountId } });
  const all = ((res.data as { templates?: WaTemplate[] } | undefined)?.templates ?? []).filter(isSendable);
  cache.set(accountId, { at: Date.now(), templates: all });
  return all;
}

/** GET /api/v1/whatsapp-templates?conversationId=...  the approved templates this chat may be sent. */
export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get("conversationId");
  if (!conversationId) return NextResponse.json({ error: "conversationId required" }, { status: 400 });
  const chat = await loadWhatsAppChat(conversationId);
  if (chat.error) return chat.error;
  try {
    return NextResponse.json({ templates: await sendableTemplates(chat.zernio, chat.accountId) });
  } catch (error) {
    console.error("Failed to list WhatsApp templates:", error);
    return NextResponse.json({ error: "Could not load the templates. Try again." }, { status: 502 });
  }
}

/** POST /api/v1/whatsapp-templates  { conversationId, templateName, values[] }  sends one template into this chat. */
export async function POST(request: NextRequest) {
  const { conversationId, templateName, values } = (await request.json()) as {
    conversationId?: string;
    templateName?: string;
    values?: string[];
  };
  if (!conversationId || !templateName || !Array.isArray(values)) {
    return NextResponse.json({ error: "conversationId, templateName and values required" }, { status: 400 });
  }
  const chat = await loadWhatsAppChat(conversationId);
  if (chat.error) return chat.error;

  // A STOP means no more messages from us, templates included.
  if (chat.contact && !chat.contact.is_subscribed) {
    return NextResponse.json({ error: "This person opted out. Nothing can be sent to them." }, { status: 403 });
  }

  const { data: link } = await chat.supabase
    .from("contact_channels")
    .select("platform_sender_id")
    .eq("contact_id", chat.conversation.contact_id)
    .eq("channel_id", chat.conversation.channel_id)
    .single();
  if (!link?.platform_sender_id) return NextResponse.json({ error: "No WhatsApp number on this contact." }, { status: 400 });

  try {
    // Look the template up again: the browser's copy is not to be trusted.
    const template = (await sendableTemplates(chat.zernio, chat.accountId)).find((t) => t.name === templateName);
    if (!template) return NextResponse.json({ error: "That template is not available to send." }, { status: 400 });

    const slots = slotsOf(template, "");
    const problem = valuesProblem(slots, values);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const params = slots.map((s) => cleanValue(values[s.index]));

    const res = await chat.zernio.messages.createInboxConversation({
      body: {
        accountId: chat.accountId,
        participantId: link.platform_sender_id,
        templateName: template.name,
        templateLanguage: template.language,
        templateParams: params,
      },
    });
    const sent = (res.data as { data?: { messageId?: string } } | undefined)?.data;
    if (!sent?.messageId) {
      const detail = (res.error as { error?: string } | undefined)?.error;
      return NextResponse.json({ error: detail ?? "WhatsApp did not take the template." }, { status: 502 });
    }

    const text = renderBody(template, params);
    await chat.supabase
      .from("conversations")
      .update({ last_message_at: new Date().toISOString(), last_message_preview: messagePreview(text) })
      .eq("id", conversationId);

    return NextResponse.json(
      {
        id: sent.messageId,
        conversation_id: conversationId,
        direction: "outbound",
        text,
        attachments: null,
        quick_reply_payload: null,
        postback_payload: null,
        callback_data: null,
        platform_message_id: sent.messageId,
        sent_by_flow_id: null,
        sent_by_node_id: null,
        sent_by_user_id: chat.user.id,
        status: "sent",
        created_at: new Date().toISOString(),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Failed to send WhatsApp template via Zernio:", error);
    const detail = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: `Failed to send the template: ${detail}` }, { status: 500 });
  }
}
