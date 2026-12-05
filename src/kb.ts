// The knowledge base: a SQLite file (node:sqlite, no native add-ons) with
//   - an FTS5 table for keyword search (BM25), and
//   - one embedding per claim for semantic search.
// Hybrid search fuses both rankings with Reciprocal Rank Fusion. If even the best semantic match is
// weak, the search abstains ("no match") instead of returning something loosely related.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT, CLAIMS_PATH, SOURCES_PATH, loadClaims, loadSources, type Claim, type Source, type Verdict } from "./data.ts";
import { computeVerdict, newestSourceDate } from "./verdict.ts";
import { MODEL, embedDocuments, embedQuery } from "./embed.ts";

export const DB_PATH = join(ROOT, ".cache", "kb.sqlite");
// Tuned on the dev split of eval/questions.json (see eval/results.md); not on the test split.
export const ABSTAIN_THRESHOLD = 0.65;
const RRF_K = 60;

export type Mode = "bm25" | "vector" | "hybrid";
export type SearchOptions = {
  k?: number;
  mode?: Mode;
  topic?: string;
  verdicts?: Verdict[];
  // News mode: only claims with a source dated within maxAgeDays before asOf (YYYY-MM-DD).
  asOf?: string;
  maxAgeDays?: number;
  abstain?: boolean;
};
export type Hit = {
  id: string;
  text: string;
  verdict: Verdict;
  topic: string;
  kind: Claim["kind"];
  conflict?: string;
  note?: string;
  newestSourceDate: string | null;
  sources: (Pick<Source, "title" | "publisher" | "url" | "published" | "type"> & { updated?: string })[];
  score: number;
  similarity: number;
};
export type SearchResult = { hits: Hit[]; noMatch: boolean; bestSimilarity: number };

const fingerprint = () => createHash("sha256").update(MODEL).update(readFileSync(CLAIMS_PATH)).update(readFileSync(SOURCES_PATH)).digest("hex").slice(0, 16);

export class KnowledgeBase {
  private db: DatabaseSync;
  private claims: Claim[] = [];
  private sources: Record<string, Source> = {};
  private vectors: Float32Array[] = [];

  private constructor() {
    mkdirSync(join(ROOT, ".cache"), { recursive: true });
    this.db = new DatabaseSync(DB_PATH);
  }

  // Opens the index and rebuilds it when claims, sources or the model changed.
  static async open(): Promise<KnowledgeBase> {
    const kb = new KnowledgeBase();
    await kb.sync();
    return kb;
  }

  async sync() {
    this.claims = loadClaims();
    this.sources = loadSources();
    const fp = fingerprint();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, text_hash TEXT, embedding BLOB);
      CREATE VIRTUAL TABLE IF NOT EXISTS claims_fts USING fts5(id UNINDEXED, topic, text, tokenize = 'porter unicode61');
    `);
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'fingerprint'").get() as { value: string } | undefined;
    if (row?.value !== fp) await this.rebuild(fp);
    const stored = new Map((this.db.prepare("SELECT id, embedding FROM vectors").all() as { id: string; embedding: Uint8Array }[]).map((r) => [r.id, r.embedding]));
    this.vectors = this.claims.map((c) => {
      const b = stored.get(c.id)!;
      return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    });
  }

  private async rebuild(fp: string) {
    // Re-embed only claims whose text changed; vectors are keyed by claim id + text hash.
    const hash = (t: string) => createHash("sha256").update(MODEL + t).digest("hex").slice(0, 16);
    const known = new Map((this.db.prepare("SELECT id, text_hash FROM vectors").all() as { id: string; text_hash: string }[]).map((r) => [r.id, r.text_hash]));
    const todo = this.claims.filter((c) => known.get(c.id) !== hash(c.text));
    const embeddings = todo.length ? await embedDocuments(todo.map((c) => c.text)) : [];
    this.db.exec("BEGIN");
    const put = this.db.prepare("INSERT OR REPLACE INTO vectors (id, text_hash, embedding) VALUES (?, ?, ?)");
    todo.forEach((c, i) => put.run(c.id, hash(c.text), new Uint8Array(embeddings[i].buffer)));
    const ids = new Set(this.claims.map((c) => c.id));
    for (const id of known.keys()) if (!ids.has(id)) this.db.prepare("DELETE FROM vectors WHERE id = ?").run(id);
    this.db.exec("DELETE FROM claims_fts");
    const fts = this.db.prepare("INSERT INTO claims_fts (id, topic, text) VALUES (?, ?, ?)");
    for (const c of this.claims) fts.run(c.id, c.topic, c.text);
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fingerprint', ?)").run(fp);
    this.db.exec("COMMIT");
  }

  get size() {
    return this.claims.length;
  }
  get allClaims() {
    return this.claims;
  }
  get allSources() {
    return this.sources;
  }

  getClaim(id: string): Hit | undefined {
    const i = this.claims.findIndex((c) => c.id === id);
    return i < 0 ? undefined : this.toHit(i, 0, 0);
  }

  // Validation report: verdict mismatches, unknown sources, duplicate ids.
  check(): string[] {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const c of this.claims) {
      if (seen.has(c.id)) problems.push(`${c.id}: duplicate id`);
      seen.add(c.id);
      const v = computeVerdict(c, this.sources);
      problems.push(...v.errors.map((e) => `${c.id}: ${e}`));
      if (v.verdict !== c.verdict) problems.push(`${c.id}: stored verdict ${c.verdict}, rules say ${v.verdict} (${v.reason})`);
    }
    return problems;
  }

  private bm25(query: string, n: number): number[] {
    const terms = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t}"`).join(" OR ");
    const rows = this.db.prepare("SELECT id FROM claims_fts WHERE claims_fts MATCH ? ORDER BY bm25(claims_fts) LIMIT ?").all(match, n) as { id: string }[];
    return rows.map((r) => this.claims.findIndex((c) => c.id === r.id));
  }

  private similarities(q: Float32Array): number[] {
    return this.vectors.map((v) => {
      let s = 0;
      for (let i = 0; i < v.length; i++) s += v[i] * q[i];
      return s;
    });
  }

  async search(query: string, opts: SearchOptions = {}): Promise<SearchResult> {
    const { k = 5, mode = "hybrid", abstain = true } = opts;
    const pool = 20;
    const sims = mode === "bm25" ? this.claims.map(() => 0) : this.similarities(await embedQuery(query));
    const vectorRank = sims.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]).slice(0, pool).map(([, i]) => i);
    const keywordRank = mode === "vector" ? [] : this.bm25(query, pool);

    const scores = new Map<number, number>();
    const add = (rank: number[]) => rank.forEach((i, r) => scores.set(i, (scores.get(i) ?? 0) + 1 / (RRF_K + r + 1)));
    if (mode !== "bm25") add(vectorRank);
    if (mode !== "vector") add(keywordRank);

    const allowed = (i: number) => {
      const c = this.claims[i];
      if (opts.topic && c.topic !== opts.topic) return false;
      if (opts.verdicts?.length && !opts.verdicts.includes(c.verdict)) return false;
      if (opts.asOf) {
        const newest = newestSourceDate(c, this.sources);
        if (!newest) return false;
        const age = (Date.parse(opts.asOf) - Date.parse(newest)) / 86_400_000;
        if (age < 0 || age > (opts.maxAgeDays ?? 3)) return false;
      }
      return true;
    };
    const ranked = [...scores.entries()].filter(([i]) => allowed(i)).sort((a, b) => b[1] - a[1]).slice(0, k);
    const best = ranked.length ? Math.max(...ranked.map(([i]) => sims[i])) : 0;
    const noMatch = abstain && mode !== "bm25" && best < ABSTAIN_THRESHOLD;
    return { hits: noMatch ? [] : ranked.map(([i, s]) => this.toHit(i, s, sims[i])), noMatch, bestSimilarity: Number(best.toFixed(3)) };
  }

  private toHit(i: number, score: number, similarity: number): Hit {
    const c = this.claims[i];
    return {
      id: c.id,
      text: c.text,
      verdict: c.verdict,
      topic: c.topic,
      kind: c.kind,
      ...(c.conflict ? { conflict: c.conflict } : {}),
      ...(c.note ? { note: c.note } : {}),
      newestSourceDate: newestSourceDate(c, this.sources),
      sources: c.sources.map((id) => {
        const s = this.sources[id];
        return { title: s.title, publisher: s.publisher, type: s.type, url: s.url, published: s.published, ...(s.updated ? { updated: s.updated } : {}) };
      }),
      score: Number(score.toFixed(4)),
      similarity: Number(similarity.toFixed(3)),
    };
  }
}
