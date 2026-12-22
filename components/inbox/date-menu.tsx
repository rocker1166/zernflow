"use client";

import { useEffect, useRef, useState } from "react";
import { Calendar, Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { DATE_PRESETS, dayRange, presetRange, type DatePreset, type DateRange } from "@/lib/inbox-filter";

/** What the Inbox date filter holds: a preset (worked out when chosen) or two picked days. */
export interface DateChoice {
  key: DatePreset | "custom";
  label: string;
  range: DateRange;
}

const short = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** Pure: the button text for two picked days. */
export function customLabel(from: string, to: string): string {
  if (from && to) return from === to ? short(from) : `${short(from)} – ${short(to)}`;
  return from ? `From ${short(from)}` : `Until ${short(to)}`;
}

/** The Inbox's date filter: by each chat's last message. Each choice shows how many chats it leaves. */
export function DateMenu({
  value,
  onChange,
  count,
}: {
  value: DateChoice | null;
  onChange: (choice: DateChoice | null) => void;
  count: (range: DateRange) => number;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function close(e: MouseEvent | KeyboardEvent) {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  function pick(choice: DateChoice | null) {
    onChange(choice);
    setOpen(false);
  }

  const badRange = Boolean(from && to && from > to);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setNow(Date.now());
          setOpen(!open);
        }}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
          value
            ? "border-primary bg-primary/10 text-primary"
            : "border-input text-muted-foreground hover:bg-accent hover:text-foreground"
        )}
      >
        <Calendar className="h-3 w-3" />
        {value?.label ?? "Date"}
        <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Filter by date"
          className="absolute left-0 top-full z-50 mt-1 w-72 rounded-lg border border-border bg-popover p-1 shadow-lg"
        >
          <p className="px-2 pb-1 pt-1.5 text-[11px] text-muted-foreground">Chats with a message in</p>
          {DATE_PRESETS.map((p) => {
            const range = presetRange(p.value, now);
            const on = value?.key === p.value;
            return (
              <button
                key={p.value}
                type="button"
                aria-pressed={on}
                onClick={() => pick(on ? null : { key: p.value, label: p.label, range })}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent"
              >
                <Check className={cn("h-3.5 w-3.5 flex-shrink-0", on ? "text-primary" : "invisible")} />
                <span className="flex-1">{p.label}</span>
                <span className="tabular-nums text-muted-foreground">{count(range)}</span>
              </button>
            );
          })}
          <div className="mt-1 border-t border-border px-2 pb-2 pt-2">
            <p className="pb-1.5 text-[11px] text-muted-foreground">Pick dates</p>
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label="From date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-1.5 py-1 text-xs"
              />
              <span className="text-xs text-muted-foreground">to</span>
              <input
                type="date"
                aria-label="To date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-1.5 py-1 text-xs"
              />
            </div>
            {badRange && <p className="pt-1 text-[11px] text-destructive">The first date is after the second.</p>}
            <button
              type="button"
              disabled={(!from && !to) || badRange}
              onClick={() => pick({ key: "custom", label: customLabel(from, to), range: dayRange(from, to) })}
              className="mt-2 w-full rounded-md bg-primary px-2 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              {from || to ? `Show ${count(dayRange(from, to))} chats` : "Show chats"}
            </button>
          </div>
          {value && (
            <button
              type="button"
              onClick={() => pick(null)}
              className="w-full rounded-md px-2 py-1.5 text-left text-xs text-primary hover:bg-accent"
            >
              Any time
            </button>
          )}
        </div>
      )}
    </div>
  );
}
