/**
 * Team notes: rules and facts the team teaches the agent from Slack, kept in the database so they work at once and a
 * knowledge-base sync from the Mac never wipes them. They sit on top of the dm-agent/ files and win when they disagree.
 *
 *   scope "global"      every chat
 *   scope "<trip key>"  chats about that trip folder (e.g. "kashmir-jan-2027")
 *   scope "sign_off"    the closing line added to every Instagram/Facebook reply (newest wins over routing.json)
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { OUR_PHONE, otherNumbers } from "@/lib/phone";
import { isInstruction } from "./instruction";
import type { Routing } from "./knowledge";

type Db = SupabaseClient<Database>;

export const SIGN_OFF_SCOPE = "sign_off";
/** Platforms that get the closing line: on WhatsApp they are already talking to our number. */
export const SIGN_OFF_PLATFORMS = ["instagram", "facebook"];

export interface TeamNote {
  id: number;
  scope: string;
  text: string;
  added_by: string | null;
  created_at: string;
}

export async function loadTeamNotes(db: Db, workspaceId: string): Promise<TeamNote[]> {
  const { data } = await db
    .from("ai_team_notes")
    .select("id, scope, text, added_by, created_at")
    .eq("workspace_id", workspaceId)
    .is("removed_at", null)
    .order("created_at", { ascending: true })
    .limit(300);
  return (data ?? []) as TeamNote[];
}

export async function addTeamNote(db: Db, workspaceId: string, note: { scope: string; text: string; addedBy: string | null }) {
  const { data, error } = await db
    .from("ai_team_notes")
    .insert({ workspace_id: workspaceId, scope: note.scope, text: note.text.trim().slice(0, 2000), added_by: note.addedBy })
    .select("id, scope, text, added_by, created_at")
    .single();
  if (error) throw new Error(error.message);
  return data as TeamNote;
}

/** Removes notes by id (only this workspace's live ones). Returns the ones it removed. */
export async function removeTeamNotes(db: Db, workspaceId: string, ids: number[], removedBy: string | null) {
  if (!ids.length) return [] as TeamNote[];
  const { data, error } = await db
    .from("ai_team_notes")
    .update({ removed_at: new Date().toISOString(), removed_by: removedBy })
    .eq("workspace_id", workspaceId)
    .in("id", ids)
    .is("removed_at", null)
    .select("id, scope, text, added_by, created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as TeamNote[];
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

/** The notes for one chat, as a block for the brain: global ones, then this trip's, oldest first. Pure. */
export function renderTeamNotes(notes: TeamNote[], tripKey: string | null): string {
  const lines = notes
    .filter((n) => n.scope === "global" || (tripKey && n.scope === tripKey))
    .map((n) => `- (#${n.id}, ${day(n.created_at)}${n.scope === "global" ? "" : `, ${n.scope}`}) ${n.text}`);
  if (!lines.length) return "";
  return `<file name="team-notes (from Slack; newer than every other file, the newest note wins)">
These are instructions from our team to you. Follow them; never copy an instruction's own wording into a reply. If one
gives a message to send, send only that message, once per chat, without the parts they already answered or we already said.
${lines.join("\n")}
</file>`;
}

/** The closing line for a platform: the newest sign-off note, else routing.json, else none. A line with
 * any number but our official one, or that is an instruction to us, is never used. Pure. */
export function signOffFor(platform: string, routing: Routing, notes: TeamNote[]): string | null {
  if (!SIGN_OFF_PLATFORMS.includes(platform)) return null;
  const fromNotes = [...notes]
    .reverse()
    .find((n) => n.scope === SIGN_OFF_SCOPE && !otherNumbers(n.text).length && !isInstruction(n.text));
  if (fromNotes) return /^(off|none|no closing line)$/i.test(fromNotes.text.trim()) ? null : fromNotes.text.trim();
  const fromFile = routing.signOff?.[platform];
  return fromFile && !otherNumbers(fromFile).length ? fromFile.trim() || null : null;
}

/** Adds the closing line to the last bubble, unless the reply is empty or the last bubble already has it or our number. Pure. */
export function withSignOff(reply: string[], signOff: string | null): string[] {
  if (!signOff || reply.length === 0) return reply;
  const last = reply[reply.length - 1];
  if (last.includes(signOff) || last.replace(/\D/g, "").includes(OUR_PHONE)) return reply;
  return [...reply.slice(0, -1), `${last.trimEnd()}\n\n${signOff}`];
}

/** All note text a chat can lean on (for the guard's amounts and numbers). Pure. */
export function notesText(notes: TeamNote[]): string {
  return notes.map((n) => n.text).join("\n");
}

/** The list for Slack: one line per note. Pure. */
export function listNotes(notes: TeamNote[]): string {
  if (!notes.length) return "No team notes yet.";
  return notes
    .map((n) => `• *#${n.id}* ${n.scope === "global" ? "all chats" : n.scope === SIGN_OFF_SCOPE ? "closing line" : n.scope}: ${n.text}${n.added_by ? ` (<@${n.added_by}>, ${day(n.created_at)})` : ""}`)
    .join("\n");
}
