/**
 * Dry run of what the Slack agent would save when the team teaches it something. Saves nothing, sends nothing.
 *   GEMINI_API_KEY=... npx tsx scripts/ai-slack-try.ts "message" ["message" ...]
 */
import { askSlack } from "../lib/ai-agent/brain";
import { SLACK_SYSTEM, asRule } from "../lib/ai-agent/slack-chat";

async function main() {
  const system = `${SLACK_SYSTEM}\n\n<team_notes>\n(none)\n</team_notes>\n\n<trip_keys>\nkashmir-jan-2027 (Kashmir in Winter with Kirti)\n</trip_keys>`;
  const out = await Promise.all(process.argv.slice(2).map(async (m) => ({ m, a: await askSlack(system, `The team member asks: ${m}`) })));
  for (const { m, a } of out) {
    console.log(`\n=== ${m}\n  reply: ${a.reply}`);
    for (const n of a.add_notes) {
      const saved = asRule(n);
      console.log(`  note [${saved.scope}${saved.scope === n.scope ? "" : `, model said ${n.scope}`}] ${saved.text}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
