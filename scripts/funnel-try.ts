/**
 * Prints the daily ads-to-booking report from live data. Reads only: posts nothing, writes nothing.
 * Run inside the app container, where the keys already are:
 *   npx esbuild scripts/funnel-try.ts --bundle --platform=node --alias:@=. | ssh vm-updesk 'docker exec -i -e CALL_SHEET_CSV_URL=... zflow-app node -'
 */
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { funnelReport } from "@/lib/ai-agent/funnel";
import { agentWorkspaces } from "@/lib/ai-agent/run";

async function main() {
  const db = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const workspaces = agentWorkspaces();
  console.log(`(${workspaces.length} workspace)`);
  console.log(await funnelReport(db, workspaces[0]));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
