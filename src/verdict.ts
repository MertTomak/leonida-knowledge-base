// The verdict rules as code. A claim's stored verdict must equal what these rules compute,
// so no agent can label a claim more confidently than its sources allow.
import type { Claim, Source, Verdict } from "./data.ts";

export type VerdictCheck = { verdict: Verdict; reason: string; errors: string[] };

const independentTypes = new Set(["guide", "wiki", "news"]);

export function computeVerdict(claim: Pick<Claim, "kind" | "sources" | "conflict">, sources: Record<string, Source>): VerdictCheck {
  const errors: string[] = [];
  const cited = claim.sources.map((id) => {
    const s = sources[id];
    if (!s) errors.push(`unknown source "${id}"`);
    return s;
  }).filter((s): s is Source => Boolean(s));

  if (claim.kind === "inference") return { verdict: "SPECULATION", reason: "our own inference", errors };

  if (claim.kind === "official") {
    // Official information only counts when a human has seen it on Rockstar's, Take-Two's or the store's own page.
    // News sites repeating the same statement never add up to CONFIRMED.
    const checked = cited.find((s) => (s.type === "official" || s.type === "store") && s.ownerChecked);
    if (checked) return { verdict: "CONFIRMED", reason: `seen by the owner on ${checked.publisher}'s own page`, errors };
    return { verdict: "RUMOR", reason: "official information not yet checked by the owner on an official page", errors };
  }

  // gameplay: count independent publishers (two pages from the same site count once)
  const publishers = new Set(cited.filter((s) => independentTypes.has(s.type)).map((s) => s.publisher.toLowerCase()));
  if (publishers.size === 0) errors.push("a gameplay claim needs at least one guide, wiki or news source");
  if (claim.conflict) return { verdict: "PLAYER REPORT", reason: "sources conflict, so it can't be CONFIRMED", errors };
  if (publishers.size >= 2) return { verdict: "CONFIRMED", reason: `${publishers.size} independent publishers agree`, errors };
  return { verdict: "PLAYER REPORT", reason: "only one independent publisher", errors };
}

// Newest date among a claim's sources (published or updated). Used for the 3-day news rule.
export function newestSourceDate(claim: Pick<Claim, "sources">, sources: Record<string, Source>): string | null {
  const dates = claim.sources.flatMap((id) => [sources[id]?.published, sources[id]?.updated]).filter((d): d is string => Boolean(d));
  return dates.length ? dates.sort().at(-1)! : null;
}
