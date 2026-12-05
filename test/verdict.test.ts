// Unit tests for the verdict rules (no model or index needed).
//   node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeVerdict, newestSourceDate } from "../src/verdict.ts";
import { loadClaims, loadSources, type Source } from "../src/data.ts";

const src = (publisher: string, type: Source["type"], extra: Partial<Source> = {}): Source => ({
  title: `${publisher} page`,
  publisher,
  type,
  url: `https://example.com/${publisher}`,
  published: "2026-12-01",
  accessed: "2026-12-02",
  ...extra,
});
const sources: Record<string, Source> = {
  guideA: src("GuideA", "guide"),
  guideA2: src("GuideA", "guide", { url: "https://example.com/a2" }),
  guideB: src("GuideB", "guide", { published: null, updated: "2026-12-04" }),
  newsC: src("NewsC", "news"),
  wikiD: src("WikiD", "wiki"),
  store: src("PlayStation", "store"),
  storeChecked: src("PlayStation", "store", { ownerChecked: true }),
  officialChecked: src("Rockstar", "official", { ownerChecked: true }),
};

test("gameplay with two independent publishers is CONFIRMED", () => {
  assert.equal(computeVerdict({ kind: "gameplay", sources: ["guideA", "guideB"] }, sources).verdict, "CONFIRMED");
  assert.equal(computeVerdict({ kind: "gameplay", sources: ["newsC", "wikiD"] }, sources).verdict, "CONFIRMED");
});

test("two pages from the same publisher count once", () => {
  assert.equal(computeVerdict({ kind: "gameplay", sources: ["guideA", "guideA2"] }, sources).verdict, "PLAYER REPORT");
});

test("a single source is a PLAYER REPORT", () => {
  assert.equal(computeVerdict({ kind: "gameplay", sources: ["guideA"] }, sources).verdict, "PLAYER REPORT");
});

test("a conflict caps a gameplay claim at PLAYER REPORT", () => {
  const v = computeVerdict({ kind: "gameplay", sources: ["guideA", "guideB", "newsC"], conflict: "two locations" }, sources);
  assert.equal(v.verdict, "PLAYER REPORT");
});

test("official information repeated by news sites stays a RUMOR", () => {
  assert.equal(computeVerdict({ kind: "official", sources: ["newsC", "guideA", "guideB"] }, sources).verdict, "RUMOR");
});

test("a store page the owner hasn't checked keeps official information a RUMOR", () => {
  assert.equal(computeVerdict({ kind: "official", sources: ["store"] }, sources).verdict, "RUMOR");
});

test("official information becomes CONFIRMED only after the owner checks an official or store page", () => {
  assert.equal(computeVerdict({ kind: "official", sources: ["newsC", "storeChecked"] }, sources).verdict, "CONFIRMED");
  assert.equal(computeVerdict({ kind: "official", sources: ["officialChecked"] }, sources).verdict, "CONFIRMED");
});

test("inference is always SPECULATION", () => {
  assert.equal(computeVerdict({ kind: "inference", sources: ["officialChecked", "guideA"] }, sources).verdict, "SPECULATION");
});

test("unknown sources and source-less gameplay claims are errors", () => {
  assert.deepEqual(computeVerdict({ kind: "gameplay", sources: ["nope"] }, sources).errors, [
    'unknown source "nope"',
    "a gameplay claim needs at least one guide, wiki or news source",
  ]);
  assert.ok(computeVerdict({ kind: "gameplay", sources: ["store"] }, sources).errors.length > 0);
});

test("newest source date uses published and updated dates", () => {
  assert.equal(newestSourceDate({ sources: ["guideA", "guideB"] }, sources), "2026-12-04");
  assert.equal(newestSourceDate({ sources: ["guideA"] }, sources), "2026-12-01");
});

test("every stored claim matches the rules and cites known sources", () => {
  const all = loadSources();
  const claims = loadClaims();
  assert.equal(new Set(claims.map((c) => c.id)).size, claims.length, "duplicate claim ids");
  for (const c of claims) {
    const v = computeVerdict(c, all);
    assert.deepEqual(v.errors, [], c.id);
    assert.equal(c.verdict, v.verdict, `${c.id}: ${v.reason}`);
  }
});
