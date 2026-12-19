/**
 * The team talks to the AI agent in Slack: @mention it in the channel, DM it, or reply in a lead's thread.
 * It answers from data the code gathers (what it replied, to whom, today's and this week's numbers, and in a lead
 * thread that chat in full). It cannot message customers from Slack. When asked, it saves or removes team notes:
 * rules and facts that go live on the next reply (team-notes.ts).
 */

import { OUR_PHONE_TEXT, otherNumbers } from "@/lib/phone";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { createZernioClient } from "@/lib/zernio-client";
import { askSlack } from "./brain";
import { isInstruction } from "./instruction";
import { loadKnowledge } from "./knowledge";
import { SIGN_OFF_SCOPE, addTeamNote, listNotes, loadTeamNotes, removeTeamNotes, type TeamNote } from "./team-notes";
import { readChat } from "./run";
import { toChat, transcript } from "./chat";
import { recentReplies, renderReport, summarize, type ReplyRow } from "./report";
import { chatLink, slackChannel, slackPost, slackThread, toMrkdwn } from "./slack";

type Db = SupabaseClient<Database>;

export interface SlackAsk {
  channel: string;
  /** The thread the question is in (or the question's own ts when it starts one). */
  threadTs: string;
  text: string;
  inThread: boolean;
  /** Slack user id of the person asking (shown as <@id>). */
  user?: string | null;
}

export const SLACK_SYSTEM = `You are Kaafila's AI DM agent. You answer Instagram, Facebook and WhatsApp messages from people who see Kaafila's travel ads, and now a person on the Kaafila team is asking you something in Slack.
- Answer from the data below only. Numbers come from the data; never estimate one. If the data doesn't show it, say so.
- Be short and plain, like a teammate. Use Slack formatting: *bold*, bullet lines, <url|text> links. Link chats with the "open" links given.
- When they ask why you replied something, explain from the chat, the notes and the guard's reasons.
- You cannot send messages to customers from Slack: tell them to send it from the ZernFlow chat link.
- You can learn: when they clearly ask you to remember, add, change, always/never do something, or correct a fact or price, put it in add_notes as one clear standalone line with exact numbers ("Single occupancy for Kashmir is ₹32,999"). Pick the scope: a trip key when it is about one trip, 'global' for every chat, 'sign_off' ONLY when they change the closing line itself.
- A 'sign_off' text is pasted word for word at the end of every Instagram/Facebook reply, so it must be exactly the words a customer reads, with no "always add", no quotes and nothing about when to use it ('off' turns it off). "Add this message to the second message / to leads / when they ask X" is a rule, not a closing line: save it with a trip key or 'global'. When they give a message to send, keep their words for it in the rule, in quotes. It goes live on the next reply.
- If a new note replaces an older one, also put the old id in remove_note_ids. When they ask to forget/remove/undo a note, put its id there. Never remove a note they didn't point at.
- A question, a thank-you or a remark about one lead is NOT a note: leave add_notes empty.
- You can't edit the dm-agent/ files themselves; notes sit on top of them and win when they disagree.
- Never show anyone's phone number unless they ask about that lead.`;

const ist = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** One line per agent turn, newest first. Pure. */
export function replyLines(rows: ReplyRow[], max = 40): string {
  return rows
    .slice(0, max)
    .map((r) => {
      const who = r.lead?.name || r.conversations?.contacts?.display_name || "Someone";
      const said = (r.messages ?? []).join(" / ").slice(0, 300);
      const lead = [r.handoff !== "none" ? `handoff ${r.handoff} (${r.handoff_reason ?? ""})` : "", r.lead?.phone ? `phone ${r.lead.phone}` : ""]
        .filter(Boolean)
        .join(", ");
      return `- ${ist(r.created_at)} ${who} (${r.conversations?.platform ?? ""}${r.conversations?.ad_title ? `, ad "${r.conversations.ad_title}"` : ""}) ${r.kind} ${r.status}; intent ${r.intent}, stage ${r.stage}${lead ? `; ${lead}` : ""}${r.notes?.length ? `; notes: ${r.notes.join("; ")}` : ""}\n  they: ${(r.their_message ?? "").slice(0, 300)}\n  us: ${said}\n  open: ${chatLink(r.conversation_id)}`;
    })
    .join("\n");
}

export async function answerSlack(db: Db, workspaceId: string, ask: SlackAsk): Promise<void> {
  // "notes" lists what the team has taught it, straight from the database.
  if (/^(notes|team notes|list notes|show notes|rules)\??$/i.test(ask.text.trim())) {
    const notes = await loadTeamNotes(db, workspaceId);
    await slackPost({ channel: ask.channel, threadTs: ask.threadTs, text: `*Team notes* (on top of dm-agent/):\n${listNotes(notes)}`.slice(0, 3900) });
    return;
  }
  const now = Date.now();
  const [day, week] = await Promise.all([
    recentReplies(db, workspaceId, new Date(now - 24 * 3600_000).toISOString()),
    recentReplies(db, workspaceId, new Date(now - 7 * 24 * 3600_000).toISOString(), 1000),
  ]);

  const parts = [
    `Now: ${ist(new Date(now).toISOString())} IST`,
    `<last_24_hours>\n${renderReport(summarize(day), "Last 24 hours")}\n</last_24_hours>`,
    `<last_7_days>\n${renderReport(summarize(week), "Last 7 days")}\n</last_7_days>`,
    `<recent_turns newest_first="true">\n${replyLines(week) || "(none)"}\n</recent_turns>`,
  ];

  // In a lead's thread: that chat in full.
  if (ask.inThread) {
    const { data: conv } = await db
      .from("conversations")
      .select("id, channel_id, late_conversation_id, platform, ad_title, contacts(display_name)")
      .eq("workspace_id", workspaceId)
      .eq("slack_thread_ts", ask.threadTs)
      .maybeSingle();
    if (conv?.late_conversation_id) {
      const [{ data: ws }, { data: channel }, { data: turns }] = await Promise.all([
        db.from("workspaces").select("late_api_key_encrypted").eq("id", workspaceId).single(),
        db.from("channels").select("late_account_id").eq("id", conv.channel_id).single(),
        db
          .from("ai_replies")
          .select("id, conversation_id, status, kind, intent, stage, handoff, handoff_reason, lead, notes, messages, their_message, trip_key, input_tokens, output_tokens, created_at")
          .eq("conversation_id", conv.id)
          .order("created_at", { ascending: false })
          .limit(15),
      ]);
      let chatText = "(could not read the chat)";
      if (ws?.late_api_key_encrypted && channel) {
        const chat = toChat(await readChat(createZernioClient(ws.late_api_key_encrypted), conv.late_conversation_id, channel.late_account_id));
        chatText = transcript(chat, new Set());
      }
      const rows = ((turns ?? []) as unknown as ReplyRow[]).map((r) => ({
        ...r,
        conversations: { platform: conv.platform, ad_title: conv.ad_title, contacts: conv.contacts as { display_name: string | null } | null },
      }));
      parts.push(
        `<this_lead open="${chatLink(conv.id)}">\n<chat>\n${chatText}\n</chat>\n<our_turns>\n${replyLines(rows)}\n</our_turns>\n</this_lead>`
      );
    }
  }

  let history = "";
  if (ask.inThread) {
    const msgs = await slackThread(ask.channel, ask.threadTs).catch(() => []);
    history = msgs
      .slice(-15)
      .map((m) => `${m.fromBot ? "YOU" : "TEAM"}: ${m.text.slice(0, 800)}`)
      .join("\n");
  }

  const [notes, kb] = await Promise.all([loadTeamNotes(db, workspaceId), loadKnowledge().catch(() => null)]);
  const tripKeys = kb ? [...kb.trips.values()].map((t) => `${t.key}${t.name ? ` (${t.name})` : ""}`) : [];
  parts.push(
    `<team_notes>\n${notes.map((n) => `#${n.id} [${n.scope}] ${n.text}`).join("\n") || "(none)"}\n</team_notes>`,
    `<trip_keys>\n${tripKeys.join("\n") || "(none)"}\n</trip_keys>`
  );

  let text: string;
  try {
    const a = await askSlack(
      `${SLACK_SYSTEM}\n\n${parts.join("\n\n")}`,
      `${history ? `<slack_thread>\n${history}\n</slack_thread>\n\n` : ""}The team member asks: ${ask.text}`
    );
    const changes = await applyNoteChanges(db, workspaceId, a, notes, kb ? new Set(kb.trips.keys()) : new Set(), ask.user ?? null);
    text = [toMrkdwn(a.reply), changes].filter(Boolean).join("\n\n");
    // Taught in a DM or another channel: the team channel hears about it too.
    const team = slackChannel();
    if (changes && team && ask.channel !== team) {
      await slackPost({ channel: team, text: `${ask.user ? `<@${ask.user}> taught me` : "Taught"}:\n${changes}` }).catch(() => undefined);
    }
  } catch (err) {
    text = `I couldn't answer just now (${err instanceof Error ? err.message.slice(0, 120) : "error"}). Try again in a minute.`;
  }
  await slackPost({ channel: ask.channel, threadTs: ask.threadTs, text: text.slice(0, 3900) });
}

/** An instruction is never a closing line, whatever scope the model picked: it becomes a rule. Pure. */
export function asRule(n: { scope: string; text: string }): { scope: string; text: string } {
  return n.scope === SIGN_OFF_SCOPE && isInstruction(n.text) ? { ...n, scope: "global" } : n;
}

/** Saves and removes the notes the answer asked for; returns the lines that tell the team what changed. */
async function applyNoteChanges(
  db: Db,
  workspaceId: string,
  a: { add_notes: Array<{ scope: string; text: string }>; remove_note_ids: number[] },
  notes: TeamNote[],
  tripKeys: Set<string>,
  user: string | null
): Promise<string> {
  const lines: string[] = [];
  // Customers only ever get our official number, so a note with any other one is not kept.
  const adding = a.add_notes.filter((n) => !otherNumbers(n.text).length).map(asRule);
  if (adding.length < a.add_notes.length) {
    lines.push(`🚫 Not saved: it has a phone number that isn't ours. The agent only ever gives out ${OUR_PHONE_TEXT}.`);
  }
  const removeIds = new Set(a.remove_note_ids.filter((id) => notes.some((n) => n.id === id)));
  // A new closing line replaces the old one.
  if (adding.some((n) => n.scope === SIGN_OFF_SCOPE)) {
    for (const n of notes) if (n.scope === SIGN_OFF_SCOPE) removeIds.add(n.id);
  }
  for (const n of await removeTeamNotes(db, workspaceId, [...removeIds], user)) {
    lines.push(`🗑️ Removed *#${n.id}*: ${n.text}`);
  }
  for (const add of adding.slice(0, 5)) {
    const scope = add.scope === SIGN_OFF_SCOPE || tripKeys.has(add.scope) ? add.scope : "global";
    const saved = await addTeamNote(db, workspaceId, { scope, text: add.text, addedBy: user });
    lines.push(
      scope === SIGN_OFF_SCOPE
        ? `✅ Saved *#${saved.id}*. Customers will see exactly this at the end of each Instagram/Facebook reply:\n> ${saved.text.replace(/\n/g, "\n> ")}`
        : `✅ Saved *#${saved.id}* as a rule I follow (${scope === "global" ? "all chats" : scope}); customers never see these words: ${saved.text}`
    );
  }
  if (!lines.length) return "";
  if (lines.every((l) => l.startsWith("🚫"))) return lines.join("\n");
  return `${lines.join("\n")}\n_Live on the next reply. To undo, say "forget #id". Say "notes" to see them all._`;
}

