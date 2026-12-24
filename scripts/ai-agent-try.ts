/**
 * Dry run of the AI DM agent on test chats: prints the reply, the guard's verdict and the tokens. Sends nothing.
 * Builds the prompt with the same prepare()/review() the live agent uses.
 *   GEMINI_API_KEY=... npx tsx scripts/ai-agent-try.ts <kb-dir> <tests.json> [case-name-filter]
 */
import { readFileSync } from "node:fs";
import { finishReply, prepare, review } from "../lib/ai-agent/prepare";
import { askBrain } from "../lib/ai-agent/brain";
import { invitedAs, withOutreach } from "../lib/ai-agent/host-reply";
import { decideReply, type ChatLine } from "../lib/ai-agent/chat";
import { alertText } from "../lib/ai-agent/team-alert";

type Case = {
  name: string;
  ad: string | null;
  chat: Array<[string, string]>;
  teamHoursAgo?: number;
  /** instagram (default), facebook or whatsapp */
  platform?: string;
  /** Slack team notes to try, as [scope, text]. */
  notes?: Array<[string, string]>;
  /** Trip slugs whose itinerary PDF this chat already got. */
  sentPdfs?: string[];
  /** WhatsApp: their number as the sender id, e.g. 919800000000 */
  waNumber?: string;
};

const [kbDir, testsPath, filter] = process.argv.slice(2);
process.env.AI_AGENT_KB_DIR = kbDir;
const tests = JSON.parse(readFileSync(testsPath, "utf8")) as { cases: Case[] };

/** Times that read like the real thing: Meta answers in 2 s, the team after minutes, their last message a minute ago. */
function toLines(c: Case, now: number): ChatLine[] {
  const step = 60_000;
  const start = now - (c.teamHoursAgo ?? 0) * 3_600_000 - (c.chat.length + 1) * step;
  return c.chat.map(([from, text], i) => {
    let at = start + i * step;
    if (from === "auto") at = start + (i - 1) * step + 2000;
    if (i === c.chat.length - 1 && from === "them") at = now - step;
    return { from: from === "them" ? "them" : "us", at, text, media: [] };
  });
}

async function main() {
  for (const c of tests.cases.filter((x) => !filter || x.name.includes(filter))) {
    const now = Date.now();
    const chat = toLines(c, now);
    if (invitedAs(chat) === "creator") {
      console.log(`\n=== ${c.name}  (a creator the team invited: the agent stays out)\n  -> guard: ok`);
      continue;
    }
    const d = decideReply(chat, withOutreach(new Set(), chat), now);
    const platform = c.platform ?? "instagram";
    const p = await prepare({
      platform,
      channelUsername: platform === "whatsapp" ? null : "kaafilaclub",
      contactName: null,
      adId: null,
      adTitle: c.ad,
      waSenderId: platform === "whatsapp" ? (c.waNumber ?? "919800000000") : null,
      chat,
      botTexts: new Set(),
      now,
      followUp: false,
      sentPdfs: c.sentPdfs,
      opening: !c.chat.some(([from]) => from === "us"),
      teamNotes: (c.notes ?? []).map(([scope, text], i) => ({ id: i + 1, scope, text, added_by: null, created_at: new Date(now).toISOString() })),
    });
    const res = await askBrain(p.input);
    const a = res.answer;
    const pdfs = finishReply(a, p);
    const problems = review(a, p, pdfs);
    console.log(`\n=== ${c.name} [${platform}]  (live agent would answer: ${d.answer ? "yes" : `no, ${(d as { reason: string }).reason}`})`);
    for (const [from, text] of c.chat) console.log(`  ${from.toUpperCase().padEnd(4)} ${text}`);
    for (const b of a.reply) console.log(`  AI   ${b.replace(/\n/g, "\n       ")}`);
    for (const f of pdfs) console.log(`  PDF  ${f.name}`);
    console.log(
      `  -> intent ${a.intent}, stage ${a.stage}, handoff ${a.handoff}${a.handoff_reason ? ` (${a.handoff_reason})` : ""}, confidence ${a.confidence}${a.lead.phone ? `, phone ${a.lead.phone}` : ""}`
    );
    console.log(
      `  -> guard: ${problems.length ? problems.join("; ") : "ok"} · ${res.usage.input} in (+${res.usage.cacheRead} cached), ${res.usage.output} out`
    );
    if (a.handoff !== "none") {
      const alert = alertText({
        name: a.lead.name || null,
        platform,
        phone: a.lead.phone || p.theirNumber,
        handoff: a.handoff,
        reason: a.handoff_reason,
        lastMessage: p.lastInbound,
        conversationId: "<conversation-id>",
      });
      console.log(`  -> team alert: ${alert}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
