// Loads and validates the knowledge base files in data/.
// claims.jsonl: one claim per line, written in our own words (no copied article text).
// sources.json: every source a claim can cite, with its publication date.
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const ROOT = join(import.meta.dirname, "..");
export const CLAIMS_PATH = join(ROOT, "data", "claims.jsonl");
export const SOURCES_PATH = join(ROOT, "data", "sources.json");

export const VERDICTS = ["CONFIRMED", "PLAYER REPORT", "RUMOR", "SPECULATION"] as const;
export type Verdict = (typeof VERDICTS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

export const SourceSchema = z.object({
  title: z.string().min(3),
  publisher: z.string().min(2),
  // official: Rockstar or Take-Two's own page. store: PlayStation Store / Microsoft Store.
  // guide / wiki / news: third-party sites. Social media posts are never a source.
  type: z.enum(["official", "store", "guide", "wiki", "news"]),
  url: z.url(),
  published: isoDate.nullable(),
  updated: isoDate.optional(),
  accessed: isoDate,
  // Set by the owner (a human) after checking the page in person. Agents can't set it.
  ownerChecked: z.boolean().optional(),
  note: z.string().optional(),
});
export type Source = z.infer<typeof SourceSchema>;

export const ClaimSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  topic: z.string().regex(/^[a-z0-9-]+$/),
  // official: patches, frame rate, prices, languages, dates, sales (needs Rockstar/Take-Two/store pages).
  // gameplay: controls, locations, missions, mechanics (needs independent guides).
  // inference: our own reasoning.
  kind: z.enum(["official", "gameplay", "inference"]),
  text: z.string().min(10),
  sources: z.array(z.string()).min(1),
  verdict: z.enum(VERDICTS),
  conflict: z.string().optional(),
  note: z.string().optional(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export function loadSources(): Record<string, Source> {
  const raw = JSON.parse(readFileSync(SOURCES_PATH, "utf8")) as Record<string, unknown>;
  const out: Record<string, Source> = {};
  for (const [id, s] of Object.entries(raw)) out[id] = SourceSchema.parse(s);
  return out;
}

export function loadClaims(): Claim[] {
  return readFileSync(CLAIMS_PATH, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l, i) => {
      const r = ClaimSchema.safeParse(JSON.parse(l));
      if (!r.success) throw new Error(`claims.jsonl line ${i + 1}: ${r.error.message}`);
      return r.data;
    });
}

export function appendClaim(c: Claim) {
  appendFileSync(CLAIMS_PATH, JSON.stringify(c) + "\n");
}

export function saveSources(s: Record<string, Source>) {
  writeFileSync(SOURCES_PATH, JSON.stringify(s, null, 2) + "\n");
}
