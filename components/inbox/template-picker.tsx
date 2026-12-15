"use client";

import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { firstNameOf, renderBody, slotsOf, valuesProblem, type WaTemplate } from "@/lib/whatsapp-templates";

const CATEGORY: Record<string, { label: string; note: string; tone: string }> = {
  UTILITY: { label: "Utility", note: "Billed as a utility message.", tone: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  MARKETING: { label: "Marketing", note: "Billed as a marketing message (about ₹0.86). Meta may hold it back from people who never wrote to us.", tone: "bg-amber-500/10 text-amber-700 dark:text-amber-400" },
};

/** The way back into a WhatsApp chat once Meta's 24 hours are over: a row of approved templates to pick from and send. */
export function TemplatePicker({
  conversationId,
  contactName,
  onSent,
}: {
  conversationId: string;
  contactName: string;
  onSent: (message: unknown) => void;
}) {
  const [templates, setTemplates] = useState<WaTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<WaTemplate | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/v1/whatsapp-templates?conversationId=${conversationId}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Could not load the templates.");
        if (live) setTemplates(body.templates);
      })
      .catch((e: Error) => live && setLoadError(e.message));
    return () => {
      live = false;
    };
  }, [conversationId]);

  function pick(t: WaTemplate) {
    setPicked(t);
    setValues(slotsOf(t, firstNameOf(contactName)).map((s) => s.initial));
    setError(null);
  }

  async function send() {
    if (!picked || sending) return;
    const problem = valuesProblem(slotsOf(picked, ""), values);
    if (problem) return setError(problem);
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/whatsapp-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, templateName: picked.name, values }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not send the template.");
      setPicked(null);
      onSent(body);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  if (loadError) return <p role="alert" className="rounded-lg bg-muted px-3 py-2 text-xs text-red-600">{loadError}</p>;
  if (!templates) {
    return (
      <p className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading approved templates…
      </p>
    );
  }
  if (templates.length === 0) {
    return <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">No approved template can be sent from here.</p>;
  }

  const slots = picked ? slotsOf(picked, firstNameOf(contactName)) : [];
  const category = picked?.category ? CATEGORY[picked.category] : undefined;

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">Pick an approved template. It reopens the chat; free typing works again once they reply.</p>
      <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-2" role="listbox" aria-label="Approved WhatsApp templates">
        {templates.map((t) => {
          const cat = t.category ? CATEGORY[t.category] : undefined;
          const active = picked?.name === t.name;
          return (
            <button
              key={t.name}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => pick(t)}
              className={cn(
                "flex w-56 flex-none snap-start flex-col rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent",
                active ? "border-primary ring-1 ring-primary" : "border-border"
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold">{t.name}</span>
                {cat && <span className={cn("flex-none rounded-full px-2 py-0.5 text-[10px] font-medium", cat.tone)}>{cat.label}</span>}
              </span>
              <span className="mt-1.5 line-clamp-4 text-xs text-muted-foreground">{renderBody(t, [])}</span>
            </button>
          );
        })}
      </div>

      {picked && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {slots.map((s) => (
              <label key={s.index} className={cn("block text-xs", s.kind === "body" && s.label !== "First name" && "sm:col-span-2")}>
                <span className="font-medium text-muted-foreground">{s.label}</span>
                <input
                  value={values[s.index] ?? ""}
                  onChange={(e) => setValues((v) => v.map((x, i) => (i === s.index ? e.target.value : x)))}
                  className="mt-1 w-full rounded-lg border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </label>
            ))}
          </div>
          <div>
            <p className="text-xs font-medium text-muted-foreground">They will read</p>
            <p className="mt-1 whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{renderBody(picked, values)}</p>
          </div>
          {category && <p className="text-xs text-muted-foreground">{category.note}</p>}
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={send}
              disabled={sending}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send template
            </button>
            <button type="button" onClick={() => setPicked(null)} className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-accent">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
