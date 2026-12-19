"use client";

import { useState } from "react";
import { Sparkles, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { AiAgentMode } from "@/lib/types/database";

const MODES: Array<{ mode: AiAgentMode; label: string; help: string }> = [
  { mode: "off", label: "Off", help: "No AI answers. DMs wait for the team." },
  {
    mode: "draft",
    label: "Drafts",
    help: "The AI writes a suggested reply in the Inbox for every unanswered DM. A person sends, edits or dismisses it.",
  },
  {
    mode: "live",
    label: "Live",
    help: "The AI answers DMs on its own about 40 seconds after they write, and sends one follow-up a day later. Anything it is unsure of, or that needs the team, stays as a draft and is tagged \"Team needed\".",
  },
];

/** The AI DM agent's switch. Shown only for workspaces the server allows (AI_AGENT_WORKSPACES + a Gemini key). */
export function AiAgentCard({ workspaceId, initialMode }: { workspaceId: string; initialMode: AiAgentMode }) {
  const [mode, setMode] = useState<AiAgentMode>(initialMode);
  const [saving, setSaving] = useState<AiAgentMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(next: AiAgentMode) {
    if (next === mode) return;
    if (next === "live" && !window.confirm("Let the AI send replies to customers on its own?")) return;
    setSaving(next);
    setError(null);
    const { error } = await createClient().from("workspaces").update({ ai_agent_mode: next }).eq("id", workspaceId);
    setSaving(null);
    if (error) setError(error.message);
    else setMode(next);
  }

  return (
    <section>
      <div className="mb-1 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">AI DM agent</h2>
      </div>
      <p className="mb-4 text-xs text-muted-foreground">
        Answers Instagram and Facebook DMs that no flow handles, from the knowledge base and the live trip page.
      </p>
      <div className="flex gap-2" role="radiogroup" aria-label="AI DM agent mode">
        {MODES.map((m) => (
          <button
            key={m.mode}
            role="radio"
            aria-checked={mode === m.mode}
            onClick={() => choose(m.mode)}
            disabled={!!saving}
            className={cn(
              "flex h-9 items-center gap-1.5 rounded-lg border px-4 text-sm font-medium transition-colors disabled:opacity-60",
              mode === m.mode
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-background hover:bg-accent"
            )}
          >
            {saving === m.mode && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {m.label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{MODES.find((m) => m.mode === mode)?.help}</p>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </section>
  );
}
