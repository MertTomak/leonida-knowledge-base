// Command line:
//   node src/cli.ts build                 build or refresh the index
//   node src/cli.ts check                 check every claim's verdict against the rules
//   node src/cli.ts search "<question>" [--mode bm25|vector|hybrid] [--k 5] [--as-of YYYY-MM-DD]
//   node src/cli.ts stats
import { KnowledgeBase, type Mode } from "./kb.ts";
import { VERDICTS } from "./data.ts";

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

const kb = await KnowledgeBase.open();

if (cmd === "build") {
  console.log(`Index ready: ${kb.size} claims, ${Object.keys(kb.allSources).length} sources.`);
} else if (cmd === "check") {
  const problems = kb.check();
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`All ${kb.size} claims pass the verdict rules.`);
} else if (cmd === "stats") {
  for (const v of VERDICTS) console.log(`${v.padEnd(14)} ${kb.allClaims.filter((c) => c.verdict === v).length}`);
  const topics = [...new Set(kb.allClaims.map((c) => c.topic))];
  console.log(`\n${topics.length} topics: ${topics.join(", ")}`);
} else if (cmd === "search") {
  const q = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--")).join(" ");
  const r = await kb.search(q, { mode: (flag("mode") as Mode) ?? "hybrid", k: Number(flag("k") ?? 5), asOf: flag("as-of") });
  if (r.noMatch) console.log(`No match (best similarity ${r.bestSimilarity}). The knowledge base doesn't know this.`);
  for (const h of r.hits) {
    console.log(`\n[${h.verdict}] ${h.text}`);
    if (h.conflict) console.log(`  conflict: ${h.conflict}`);
    for (const s of h.sources) console.log(`  - ${s.publisher}, ${s.published ?? s.updated ?? "no date"}: ${s.url}`);
    console.log(`  id ${h.id} · similarity ${h.similarity} · score ${h.score}`);
  }
} else {
  console.log("Commands: build, check, stats, search \"<question>\"");
}
