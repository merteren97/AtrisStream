import test from "node:test";
import assert from "node:assert/strict";
import { scheduleLinks, upcomingLinks } from "./scheduleMatch.ts";

const row = { type: "ANIME", title: "Example 2", sourceId: "reanime", mediaId: "7", year: 2027 };
const entry = { id: "8", title: "Example", altTitles: ["Example 2"], externalIds: { anilistId: 8 }, seasonYear: 2027 };
test("unique title alias, not a prefix, another year or a different media type", () => {
  assert.equal(scheduleLinks([row], [entry]).get(row), entry);
  for (const change of [{title: "Example 3"}, {year: 2025}, {type: "TV"}, {externalIds: {anilistId: 9}}]) {
    assert.equal(scheduleLinks([{ ...row, ...change }], [entry]).size, 0);
  }
});
test("ambiguous titles require a confirmed identity", () => {
  const other = { ...entry, id: "9", externalIds: { anilistId: 9 } };
  assert.equal(scheduleLinks([row], [entry, other]).size, 0);
  const linked = { ...row, externalIds: other.externalIds };
  assert.equal(scheduleLinks([linked], [entry, other]).get(linked), other);
  assert.equal(scheduleLinks([], [{ ...entry, isInWatchlist: true }]).size, 0);
});
test("nearest future airing wins across second and millisecond timestamps", () => {
  const entries = [1800000000, 1800000200, 1800000100000].map(nextAiringAt => ({ ...entry, nextAiringAt }));
  assert.equal(upcomingLinks([row], entries, 1800000000000).get(row), entries[2]);
  assert.equal(upcomingLinks([row], entries, 1800000200000).size, 0);
});
