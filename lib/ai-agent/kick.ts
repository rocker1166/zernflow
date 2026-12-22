/**
 * Runs the jobs cron the moment an AI answer is due (Suman, 22 Dec 2026: answers took 1 to 3 minutes).
 *
 * The host cron calls /api/cron/jobs once a minute, so a job due at :05 waited until the next minute. This server is one
 * long-running Node process, so it can set its own timer when it queues an answer. The minute cron stays as the backup
 * (after a restart, or if this call fails), and the jobs route claims each job with a lock, so a kick and the cron
 * running together never answer twice.
 */
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Pure: the jobs route on this server, or null when it can't be called from here (no secret, or in tests). */
export function jobsUrl(env: Record<string, string | undefined> = process.env): string | null {
  if (!env.CRON_SECRET || env.NODE_ENV === "test" || env.AI_AGENT_KICK === "off") return null;
  return `http://localhost:${env.PORT || "3000"}/api/cron/jobs`;
}

/** Run the jobs cron for this chat once `ms` have passed. A newer message for the same chat moves the timer. */
export function kickJobsAfter(key: string, ms: number): void {
  const url = jobsUrl();
  if (!url) return;
  clearTimeout(timers.get(key));
  const timer = setTimeout(() => {
    timers.delete(key);
    fetch(url, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, signal: AbortSignal.timeout(120_000) })
      .then((res) => {
        if (!res.ok) console.error(`AI kick: the jobs route answered ${res.status}; the minute cron will pick it up`);
      })
      .catch((err) => console.error("AI kick failed; the minute cron will pick it up:", err));
  }, ms);
  timer.unref?.();
  timers.set(key, timer);
}
