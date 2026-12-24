/**
 * The knowledge base: a folder of Markdown files synced from the Mac (`dm-agent/` in the travel app folder) and
 * mounted read-only at AI_AGENT_KB_DIR (default /kb). Re-read at most once a minute.
 *
 *   routing.json            which trip answers a chat
 *   _global/*.md            voice, rules, company facts
 *   trips/<key>/trip.md     front matter (slug, name) + facts the trip page lacks
 *   trips/<key>/**          any other .md / .txt (qa.md, dump/...)
 */

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export interface Routing {
  default?: string;
  ads?: Record<string, string>;
  adTitleWords?: Record<string, string>;
  messageWords?: Record<string, string>;
  /** Closing line per platform, added by the code to every reply there (see team-notes.ts). */
  signOff?: Record<string, string>;
  /** Replaces the fixed messages hosts get (see host-reply.ts); false = hosts get no answer either, like every other partner. */
  hostReplies?: false | { details?: string; hello?: string; thanks?: string };
}

export interface TripKnowledge {
  key: string;
  slug: string | null;
  name: string | null;
  text: string;
}

export interface Knowledge {
  routing: Routing;
  global: string;
  trips: Map<string, TripKnowledge>;
}

const TEXT_FILE = /\.(md|txt)$/i;
const MAX_TRIP_CHARS = 120_000;
const CACHE_MS = 60_000;

let cache: { at: number; dir: string; kb: Knowledge } | null = null;

export function knowledgeDir(): string {
  return process.env.AI_AGENT_KB_DIR || "/kb";
}

export async function loadKnowledge(dir = knowledgeDir()): Promise<Knowledge> {
  if (cache && cache.dir === dir && Date.now() - cache.at < CACHE_MS) return cache.kb;
  const routing = JSON.parse(await readFile(path.join(dir, "routing.json"), "utf8")) as Routing;
  const global = await readFolder(path.join(dir, "_global"));
  const trips = new Map<string, TripKnowledge>();
  for (const entry of await safeReaddir(path.join(dir, "trips"))) {
    if (!entry.isDirectory()) continue;
    const key = entry.name;
    const text = (await readFolder(path.join(dir, "trips", key))).slice(0, MAX_TRIP_CHARS);
    const front = frontMatter(await readFile(path.join(dir, "trips", key, "trip.md"), "utf8").catch(() => ""));
    trips.set(key, { key, slug: front.slug ?? null, name: front.name ?? null, text });
  }
  const kb = { routing, global, trips };
  cache = { at: Date.now(), dir, kb };
  return kb;
}

async function safeReaddir(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch(() => []);
}

/** Every text file under a folder, sorted by path, each under its own heading. */
async function readFolder(dir: string): Promise<string> {
  const files: string[] = [];
  const walk = async (d: string) => {
    for (const e of await safeReaddir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (TEXT_FILE.test(e.name)) files.push(p);
    }
  };
  await walk(dir);
  files.sort();
  const parts: string[] = [];
  for (const f of files) {
    const body = stripFrontMatter(await readFile(f, "utf8")).trim();
    if (body) parts.push(`<file name="${path.relative(dir, f)}">\n${body}\n</file>`);
  }
  return parts.join("\n\n");
}

export function frontMatter(text: string): Record<string, string> {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

function stripFrontMatter(text: string): string {
  return text.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, "");
}

/** Which trip answers this chat. First match wins: ad id, ad name, their words, default. Pure. */
export function pickTrip(
  routing: Routing,
  known: Set<string>,
  chat: { adId?: string | null; adTitle?: string | null; theirText: string }
): string | null {
  const ok = (k: string | undefined) => (k && known.has(k) ? k : null);
  if (chat.adId) {
    const hit = ok(routing.ads?.[chat.adId]);
    if (hit) return hit;
  }
  const byWords = (words: Record<string, string> | undefined, text: string) => {
    const lower = text.toLowerCase();
    for (const [word, key] of Object.entries(words ?? {})) {
      if (lower.includes(word.toLowerCase()) && ok(key)) return key;
    }
    return null;
  };
  return (
    (chat.adTitle ? byWords(routing.adTitleWords, chat.adTitle) : null) ??
    byWords(routing.messageWords, chat.theirText) ??
    ok(routing.default)
  );
}
