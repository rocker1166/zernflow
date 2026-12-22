import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isSheetKey, keepRows } from "@/lib/ai-agent/call-sheet";
import { agentWorkspaces } from "@/lib/ai-agent/run";
import { markOnSheet, sheetWork } from "@/lib/ai-agent/sheet-sync";

export const maxDuration = 60;

const isRows = (x: unknown): x is string[][] =>
  Array.isArray(x) && x.length > 1 && x.length < 5000 && x.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"));

/**
 * Called by the script in the team's calling sheet (integrations/call-sheet.gs), first with { key, rows } to learn what
 * to write, then with { key, done } once it is written.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { key?: unknown; rows?: unknown; done?: unknown } | null;
  if (!isSheetKey(body?.key)) return NextResponse.json({ error: "wrong key" }, { status: 401 });
  const workspace = agentWorkspaces()[0];
  if (!workspace) return NextResponse.json({ error: "no workspace is set" }, { status: 503 });
  try {
    const db = await createServiceClient();
    if (Array.isArray(body?.done)) return NextResponse.json({ marked: await markOnSheet(db, workspace, body.done) });
    if (!isRows(body?.rows)) return NextResponse.json({ error: "rows are missing" }, { status: 400 });
    keepRows(body.rows);
    return NextResponse.json(await sheetWork(db, workspace, body.rows));
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("Calling sheet:", error);
    return NextResponse.json({ error }, { status: 500 });
  }
}
