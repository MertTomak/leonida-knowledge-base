// MCP server (stdio) that gives agents the knowledge base as tools.
//   claude mcp add leonida-kb -- node /path/to/leonida-knowledge-base/src/mcp.ts
// Reading: search_knowledge, get_claim. Writing: add_source, add_claim (verdict is computed, never chosen),
// check_claim (dry run). Nothing here can mark a source as checked by the owner: that stays a human step.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { KnowledgeBase } from "./kb.ts";
import { VERDICTS, SourceSchema, appendClaim, saveSources, loadSources, type Claim } from "./data.ts";
import { computeVerdict } from "./verdict.ts";

// stdout belongs to the MCP protocol; send any library logging to stderr
console.log = console.error;
console.info = console.error;

const kb = await KnowledgeBase.open();
const server = new McpServer({ name: "leonida-knowledge-base", version: "1.0.0" });
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const DUPLICATE_SIMILARITY = 0.92;

server.registerTool(
  "search_knowledge",
  {
    title: "Search the GTA 6 knowledge base",
    description:
      "Hybrid (keyword + semantic) search over sourced GTA 6 claims. Every hit has a verdict (CONFIRMED, PLAYER REPORT, RUMOR, SPECULATION), " +
      "its sources with links and publication dates, and any known conflict between sources. If noMatch is true the knowledge base " +
      "doesn't know the answer: say so or research it, never fill the gap from memory. For news content pass as_of (publish day) " +
      "to keep only claims with a source at most max_age_days old.",
    inputSchema: {
      query: z.string().min(2),
      k: z.number().int().min(1).max(20).default(5),
      topic: z.string().optional(),
      verdicts: z.array(z.enum(VERDICTS)).optional().describe("Only return claims with these verdicts"),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      max_age_days: z.number().int().min(0).default(3),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ query, k, topic, verdicts, as_of, max_age_days }) => {
    await kb.sync();
    return json(await kb.search(query, { k, topic, verdicts, asOf: as_of, maxAgeDays: max_age_days }));
  },
);

server.registerTool(
  "get_claim",
  { title: "Get one claim", description: "Returns a claim with its verdict and sources by id.", inputSchema: { id: z.string() }, annotations: { readOnlyHint: true } },
  async ({ id }) => {
    await kb.sync();
    const c = kb.getClaim(id);
    return c ? json(c) : { ...json({ error: `no claim "${id}"` }), isError: true };
  },
);

const claimInput = {
  text: z.string().min(10).describe("One fact, in your own words. Never paste article text."),
  kind: z.enum(["official", "gameplay", "inference"]).describe("official: patches, frame rate, prices, languages, dates, sales. gameplay: controls, locations, missions. inference: our own reasoning."),
  sources: z.array(z.string()).min(1).describe("Source ids from add_source"),
  conflict: z.string().optional().describe("If sources disagree, describe how"),
};

async function review(c: Pick<Claim, "text" | "kind" | "sources" | "conflict">) {
  const verdict = computeVerdict(c, loadSources());
  const similar = (await kb.search(c.text, { k: 3, mode: "vector", abstain: false })).hits.filter((h) => h.similarity >= 0.8);
  return { verdict, similar };
}

server.registerTool(
  "check_claim",
  {
    title: "Dry-run a claim",
    description: "Shows the verdict the rules would give a claim and lists similar existing claims, without saving anything.",
    inputSchema: claimInput,
    annotations: { readOnlyHint: true },
  },
  async (c) => {
    await kb.sync();
    const { verdict, similar } = await review(c);
    return json({ ...verdict, similarExisting: similar.map((h) => ({ id: h.id, similarity: h.similarity, text: h.text, verdict: h.verdict })) });
  },
);

server.registerTool(
  "add_source",
  {
    title: "Register a source",
    description:
      "Adds a web page that claims can cite. Social media posts are not sources. 'official' is only for Rockstar's or Take-Two's own pages, " +
      "'store' for PlayStation Store / Microsoft Store pages. published is the page's own publication date (null if the page shows none).",
    inputSchema: {
      id: z.string().regex(/^[a-z0-9-]+$/),
      ...SourceSchema.omit({ ownerChecked: true }).shape,
    },
  },
  async ({ id, ...source }) => {
    const all = loadSources();
    if (all[id]) return { ...json({ error: `source "${id}" already exists` }), isError: true };
    const sameUrl = Object.entries(all).find(([, s]) => s.url === source.url);
    if (sameUrl) return { ...json({ error: `this URL is already registered as "${sameUrl[0]}"` }), isError: true };
    all[id] = SourceSchema.parse(source);
    saveSources(all);
    await kb.sync();
    return json({ added: id });
  },
);

server.registerTool(
  "add_claim",
  {
    title: "Add a claim",
    description:
      "Adds one fact to the knowledge base. The verdict is computed from the sources by the rules (you can't set it). " +
      "Rejected if a source is unknown or a near-duplicate claim exists; in that case update nothing and report it.",
    inputSchema: { id: z.string().regex(/^[a-z0-9-]+$/), topic: z.string().regex(/^[a-z0-9-]+$/), ...claimInput, note: z.string().optional() },
  },
  async ({ id, topic, text, kind, sources, conflict, note }) => {
    await kb.sync();
    if (kb.getClaim(id)) return { ...json({ error: `claim "${id}" already exists` }), isError: true };
    const { verdict, similar } = await review({ text, kind, sources, conflict });
    if (verdict.errors.length) return { ...json({ error: verdict.errors }), isError: true };
    const dup = similar.find((h) => h.similarity >= DUPLICATE_SIMILARITY);
    if (dup) return { ...json({ error: `near-duplicate of "${dup.id}" (similarity ${dup.similarity})`, existing: dup.text }), isError: true };
    const claim: Claim = { id, topic, kind, text, sources, verdict: verdict.verdict, ...(conflict ? { conflict } : {}), ...(note ? { note } : {}) };
    appendClaim(claim);
    await kb.sync();
    return json({ added: id, verdict: verdict.verdict, reason: verdict.reason });
  },
);

await server.connect(new StdioServerTransport());
console.error(`leonida-knowledge-base MCP server ready (${kb.size} claims)`);
