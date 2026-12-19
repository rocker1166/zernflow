"use client";

import { useEffect, useState } from "react";
import { Sparkles, Send, Pencil, X, Loader2, PhoneCall, AlertTriangle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Database } from "@/lib/types/database";

type AiReply = Database["public"]["Tables"]["ai_replies"]["Row"];
type Message = Database["public"]["Tables"]["messages"]["Row"];

/**
 * The AI agent's suggested reply for this chat, above the composer. Send posts each bubble through the normal
 * Inbox send (same 24-hour and human-agent rules), Edit moves the text into the composer, Dismiss drops it.
 */
export function AiDraft({
  conversationId,
  refreshKey,
  onSent,
  onEdit,
}: {
  conversationId: string;
  /** Changes when the thread gets new messages, so a fresh draft is picked up. */
  refreshKey: string | number;
  onSent: (messages: Message[]) => void;
  onEdit: (text: string) => void;
}) {
  const [draft, setDraft] = useState<AiReply | null>(null);
  const [busy, setBusy] = useState<"send" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The text went out, but the trip's PDF did not. */
  const [pdfNotice, setPdfNotice] = useState<{ conversationId: string; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      createClient()
        .from("ai_replies")
        .select("*")
        .eq("conversation_id", conversationId)
        .eq("status", "draft")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data }) => {
          if (live) setDraft(data ?? null);
        });
    load();
    const t = setInterval(load, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [conversationId, refreshKey]);

  if (!draft) {
    return pdfNotice?.conversationId === conversationId ? (
      <p className="mb-3 flex items-start gap-1.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
        {pdfNotice.text}
      </p>
    ) : null;
  }
  const bubbles = (draft.messages as string[] | null) ?? [];
  if (bubbles.length === 0) return null;
  const notes = (draft.notes ?? []).filter(Boolean);

  async function settle(status: "sent" | "dismissed", edited = false) {
    const res = await fetch(`/api/v1/ai-replies/${draft!.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status, edited }),
    });
    return (await res.json().catch(() => ({}))) as { failedPdfs?: string[] };
  }

  async function send() {
    setBusy("send");
    setError(null);
    const sent: Message[] = [];
    try {
      for (const text of bubbles) {
        const res = await fetch("/api/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ conversationId, text }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? "Could not send");
        }
        sent.push(await res.json());
      }
      const { failedPdfs } = await settle("sent");
      if (failedPdfs?.length) setPdfNotice({ conversationId, text: `The message went out, but this PDF did not. Attach it by hand: ${failedPdfs.join(", ")}` });
      onSent(sent);
      setDraft(null);
    } catch (err) {
      if (sent.length) onSent(sent);
      setError(err instanceof Error ? err.message : "Could not send");
    } finally {
      setBusy(null);
    }
  }

  async function dismiss() {
    setBusy("dismiss");
    await settle("dismissed");
    setDraft(null);
    setBusy(null);
  }

  async function edit() {
    onEdit(bubbles.join("\n\n"));
    await settle("dismissed", true);
    setDraft(null);
  }

  const warn = notes.length > 0 || draft.handoff === "human";
  return (
    <div
      className={cn(
        "mb-3 rounded-xl border p-3 text-sm",
        warn ? "border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30" : "border-violet-200 bg-violet-50/60 dark:border-violet-800/60 dark:bg-violet-950/20"
      )}
    >
      <div className="mb-2 flex items-center gap-2 text-xs font-medium">
        <Sparkles className="h-3.5 w-3.5 text-violet-600" />
        <span>AI suggested reply</span>
        {draft.intent && <span className="rounded-full bg-background px-2 py-0.5 text-[10px] text-muted-foreground">{draft.intent.replace(/_/g, " ")}</span>}
        {draft.kind === "follow_up" && <span className="rounded-full bg-background px-2 py-0.5 text-[10px] text-muted-foreground">follow-up</span>}
      </div>
      {draft.handoff && draft.handoff !== "none" && (
        <p className="mb-2 flex items-start gap-1.5 text-sm font-semibold text-red-700 dark:text-red-400">
          <PhoneCall className="mt-0.5 h-4 w-4 flex-shrink-0" />
          {draft.handoff === "callback" ? "Call them back" : "Team needed"}
          {draft.handoff_reason ? `: ${draft.handoff_reason}` : ""}
          {phoneOf(draft) ? ` · ${phoneOf(draft)}` : ""}
        </p>
      )}
      <div className="space-y-1.5">
        {bubbles.map((b, i) => (
          <p key={i} className="whitespace-pre-wrap rounded-lg bg-background px-3 py-2 leading-5">
            {b}
          </p>
        ))}
      </div>
      {notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
          {notes.map((n, i) => (
            <li key={i} className="flex items-start gap-1">
              <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" />
              {n}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={send}
          disabled={!!busy}
          className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {busy === "send" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          Send
        </button>
        <button
          onClick={edit}
          disabled={!!busy}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium hover:bg-accent disabled:opacity-50"
        >
          <Pencil className="h-3.5 w-3.5" />
          Edit
        </button>
        <button
          onClick={dismiss}
          disabled={!!busy}
          className="ml-auto flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          {busy === "dismiss" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
          Dismiss
        </button>
      </div>
    </div>
  );
}

function phoneOf(d: AiReply): string | null {
  const lead = d.lead as { phone?: string } | null;
  return lead?.phone || null;
}
