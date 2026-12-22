import { afterEach, describe, expect, it, vi } from "vitest";
import { jobsUrl, kickJobsAfter } from "./kick";

describe("kick the jobs cron when an answer is due", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("only on a server with the cron secret", () => {
    expect(jobsUrl({ CRON_SECRET: "s", NODE_ENV: "production", PORT: "3000" })).toBe("http://localhost:3000/api/cron/jobs");
    expect(jobsUrl({ NODE_ENV: "production" })).toBeNull();
    expect(jobsUrl({ CRON_SECRET: "s", NODE_ENV: "test" })).toBeNull();
    expect(jobsUrl({ CRON_SECRET: "s", NODE_ENV: "production", AI_AGENT_KICK: "off" })).toBeNull();
  });

  it("calls once per chat, after the last message's wait", async () => {
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "s");
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetch);
    kickJobsAfter("chat-1", 16_000);
    await vi.advanceTimersByTimeAsync(10_000);
    kickJobsAfter("chat-1", 16_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].headers.authorization).toBe("Bearer s");
  });
});
