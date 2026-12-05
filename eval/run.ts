// Retrieval and abstention evaluation.
//   node eval/run.ts
// - Retrieval: for answerable questions, is an expected claim at rank 1 (hit@1), in the top 5 (recall@5), and MRR.
//   Compared across bm25, vector and hybrid search.
// - Abstention: the "no match" threshold is tuned on the dev split only, then reported on the test split,
//   so the reported number isn't fitted to the questions it's measured on.
// Writes eval/results.md and exits with an error if results fall below eval/baseline.json (the CI gate).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KnowledgeBase, ABSTAIN_THRESHOLD, type Mode } from "../src/kb.ts";
import { MODEL } from "../src/embed.ts";

type Q = { q: string; expect: string[]; split: "dev" | "test" };
const questions = JSON.parse(readFileSync(join(import.meta.dirname, "questions.json"), "utf8")) as Q[];
const kb = await KnowledgeBase.open();

const unknown = questions.flatMap((q) => q.expect.filter((id) => !kb.getClaim(id)));
if (unknown.length) throw new Error(`questions.json references unknown claims: ${unknown.join(", ")}`);

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const answerable = questions.filter((q) => q.expect.length);
const unanswerable = questions.filter((q) => !q.expect.length);

type Run = { q: Q; rank: number; best: number };
const runs: Record<Mode, Run[]> = { bm25: [], vector: [], hybrid: [] };
for (const mode of ["bm25", "vector", "hybrid"] as Mode[]) {
  for (const q of questions) {
    const r = await kb.search(q.q, { mode, k: 5, abstain: false });
    const rank = r.hits.findIndex((h) => q.expect.includes(h.id)) + 1;
    runs[mode].push({ q, rank, best: r.bestSimilarity });
  }
}

const retrieval = (mode: Mode, split?: "dev" | "test") => {
  const rs = runs[mode].filter((r) => r.q.expect.length && (!split || r.q.split === split));
  return {
    n: rs.length,
    hit1: rs.filter((r) => r.rank === 1).length / rs.length,
    recall5: rs.filter((r) => r.rank > 0).length / rs.length,
    mrr: rs.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / rs.length,
  };
};

// Abstention: answer when best similarity >= t. Balanced accuracy = mean of
// (answerable questions answered) and (unanswerable questions refused).
const abstention = (rs: Run[], t: number) => {
  const a = rs.filter((r) => r.q.expect.length);
  const u = rs.filter((r) => !r.q.expect.length);
  const answered = a.filter((r) => r.best >= t).length / a.length;
  const refused = u.filter((r) => r.best < t).length / u.length;
  return { answered, refused, balanced: (answered + refused) / 2 };
};
const dev = runs.hybrid.filter((r) => r.q.split === "dev");
const test = runs.hybrid.filter((r) => r.q.split === "test");
let bestT = 0;
let bestScore = -1;
for (let t = 0.5; t <= 0.9001; t += 0.005) {
  const s = abstention(dev, t).balanced;
  if (s > bestScore + 1e-9) [bestT, bestScore] = [Number(t.toFixed(3)), s];
}
const devAbs = abstention(dev, bestT);
const testAbs = abstention(test, bestT);
const testAbsCurrent = abstention(test, ABSTAIN_THRESHOLD);
const misses = runs.hybrid.filter((r) => r.q.expect.length && r.rank !== 1).map((r) => `| ${r.q.q} | ${r.rank || "not in top 5"} | ${r.q.split} |`);
const problems = kb.check();

const md = `# Evaluation results

Knowledge base: ${kb.size} claims, ${Object.keys(kb.allSources).length} sources. Embedding model: \`${MODEL}\` (local, quantized).
Questions: ${questions.length} (${answerable.length} answerable, ${unanswerable.length} the knowledge base can't answer), split into dev (${questions.filter((q) => q.split === "dev").length}) and test (${questions.filter((q) => q.split === "test").length}).

## Retrieval (answerable questions, all splits)

| Mode | hit@1 | recall@5 | MRR |
|---|---|---|---|
${(["bm25", "vector", "hybrid"] as Mode[]).map((m) => { const r = retrieval(m); return `| ${m} | ${pct(r.hit1)} | ${pct(r.recall5)} | ${r.mrr.toFixed(3)} |`; }).join("\n")}

Test split only:

| Mode | hit@1 | recall@5 | MRR |
|---|---|---|---|
${(["bm25", "vector", "hybrid"] as Mode[]).map((m) => { const r = retrieval(m, "test"); return `| ${m} | ${pct(r.hit1)} | ${pct(r.recall5)} | ${r.mrr.toFixed(3)} |`; }).join("\n")}

## Abstention ("no match" instead of a loosely related answer)

The threshold on the best semantic similarity is tuned on dev, then measured on test.

| | threshold | answerable answered | unanswerable refused | balanced accuracy |
|---|---|---|---|---|
| dev (tuning) | ${bestT} | ${pct(devAbs.answered)} | ${pct(devAbs.refused)} | ${pct(devAbs.balanced)} |
| **test** | ${bestT} | ${pct(testAbs.answered)} | ${pct(testAbs.refused)} | **${pct(testAbs.balanced)}** |
${bestT !== ABSTAIN_THRESHOLD ? `| test with the threshold in src/kb.ts | ${ABSTAIN_THRESHOLD} | ${pct(testAbsCurrent.answered)} | ${pct(testAbsCurrent.refused)} | ${pct(testAbsCurrent.balanced)} |\n` : ""}
## Verdict rules

${problems.length ? `${problems.length} claims break the rules:\n\n${problems.map((p) => `- ${p}`).join("\n")}` : `All ${kb.size} claims carry exactly the verdict the rules in \`src/verdict.ts\` compute from their sources.`}

## Hybrid misses (expected claim not at rank 1)

| Question | Rank | Split |
|---|---|---|
${misses.join("\n") || "| none | | |"}
`;
writeFileSync(join(import.meta.dirname, "results.md"), md);
console.log(md);
if (bestT !== ABSTAIN_THRESHOLD) console.warn(`Note: tuned threshold ${bestT} differs from ABSTAIN_THRESHOLD ${ABSTAIN_THRESHOLD} in src/kb.ts.`);

// CI gate: compare with the committed minimums. The abstention gate uses the threshold the app actually ships with.
type Baseline = { hybrid: { hit1: number; recall5: number; mrr: number }; abstentionTestBalanced: number; verdictProblems: number };
const baseline = JSON.parse(readFileSync(join(import.meta.dirname, "baseline.json"), "utf8")) as Baseline;
const hybrid = retrieval("hybrid");
const failures = [
  hybrid.hit1 < baseline.hybrid.hit1 && `hybrid hit@1 ${pct(hybrid.hit1)} < ${pct(baseline.hybrid.hit1)}`,
  hybrid.recall5 < baseline.hybrid.recall5 && `hybrid recall@5 ${pct(hybrid.recall5)} < ${pct(baseline.hybrid.recall5)}`,
  hybrid.mrr < baseline.hybrid.mrr && `hybrid MRR ${hybrid.mrr.toFixed(3)} < ${baseline.hybrid.mrr}`,
  testAbsCurrent.balanced < baseline.abstentionTestBalanced && `abstention balanced accuracy on test ${pct(testAbsCurrent.balanced)} < ${pct(baseline.abstentionTestBalanced)}`,
  problems.length > baseline.verdictProblems && `${problems.length} claims break the verdict rules`,
].filter((f): f is string => Boolean(f));
if (failures.length) {
  console.error(`\nEval gate FAILED:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("Eval gate passed (eval/baseline.json).");
