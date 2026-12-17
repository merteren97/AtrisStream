import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

test("conservative anime watchlist matching avoids wrong seasons and supports exact removal", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anime-match-"));
  const outfile = path.join(dir, "animeMatch.cjs");
  const storageOutfile = path.join(dir, "storage.cjs");
  try {
    buildSync({
      entryPoints: ["service-src/animeMatch.ts"],
      outfile,
      platform: "node",
      bundle: true,
    });
    buildSync({
      entryPoints: ["service-src/storage.ts"],
      outfile: storageOutfile,
      platform: "node",
      bundle: true,
    });
    const require = createRequire(import.meta.url);
    const {
      isConservativeAnimeMatch,
      findWatchlistMatchForScheduleItem,
      findScheduleMatchForWatchlistItem,
    } = require(outfile);
    const { ServiceStorage } = require(storageOutfile);

    const s2Candidate = {
      id: "anilist:166531",
      anilistId: 166531,
      malId: 55791,
      title: "Oshi no Ko Season 2",
      englishTitle: "Oshi no Ko Season 2",
      romajiTitle: "Oshi no Ko 2nd Season",
      altTitles: ["【Oshi no Ko】 Season 2"],
      seasonYear: 2024,
      format: "TV",
    };

    const s1ProviderItem = {
      mediaId: "prov-oshi-1",
      sourceId: "animepahe",
      type: "ANIME",
      title: "Oshi no Ko",
      year: 2023,
      addedAt: 1000,
    };

    assert.equal(isConservativeAnimeMatch(s1ProviderItem, s2Candidate), false);

    const s2ProviderItem = {
      mediaId: "prov-oshi-2",
      sourceId: "animepahe",
      type: "ANIME",
      title: "Oshi no Ko 2nd Season",
      year: 2024,
      addedAt: 2000,
    };
    assert.equal(isConservativeAnimeMatch(s2ProviderItem, s2Candidate), true);

    const conflictIdItem = {
      mediaId: "prov-oshi-conflict",
      sourceId: "animepahe",
      type: "ANIME",
      title: "Oshi no Ko Season 2",
      year: 2024,
      addedAt: 2000,
      externalIds: { anilistId: 150672 },
    };
    assert.equal(isConservativeAnimeMatch(conflictIdItem, s2Candidate), false);

    const oldYearItem = {
      mediaId: "prov-spice-2008",
      sourceId: "animepahe",
      type: "ANIME",
      title: "Spice and Wolf",
      year: 2008,
      addedAt: 1000,
    };
    const remakeCandidate = {
      id: "anilist:145728",
      anilistId: 145728,
      malId: 51122,
      title: "Spice and Wolf",
      altTitles: [],
      seasonYear: 2024,
      format: "TV",
    };
    assert.equal(isConservativeAnimeMatch(oldYearItem, remakeCandidate), false);

    const matchedWl = findWatchlistMatchForScheduleItem(
      [
        {
          mediaId: "anilist:166531",
          sourceId: "anilist",
          type: "ANIME",
          title: "Oshi no Ko Season 2",
          addedAt: 1000,
          externalIds: { anilistId: 166531 },
        },
        s2ProviderItem,
      ],
      s2Candidate
    );
    assert.equal(matchedWl?.sourceId, "animepahe");
    assert.equal(matchedWl?.mediaId, "prov-oshi-2");

    const scheduleMatch = findScheduleMatchForWatchlistItem(s1ProviderItem, [
      {
        ...s2Candidate,
        altTitles: s2Candidate.altTitles,
        studios: [],
        genres: [],
        externalIds: { anilistId: 166531, malId: 55791 },
        providerSource: "anilist",
        isInWatchlist: false,
      },
    ]);
    assert.equal(scheduleMatch, undefined);

    // Storage toggleWatchlist removal by anilistId fallback
    const storageDir = path.join(dir, "store");
    const storage = new ServiceStorage(storageDir);
    storage.toggleWatchlist({
      mediaId: "prov-1",
      sourceId: "animepahe",
      type: "ANIME",
      title: "Frieren",
      addedAt: 1000,
      externalIds: { anilistId: 154587 },
    });
    assert.equal(storage.getWatchlist().length, 1);
    const afterRemove = storage.toggleWatchlist({
      mediaId: "anilist:154587",
      sourceId: "anilist",
      type: "ANIME",
      title: "Frieren",
      addedAt: 2000,
      externalIds: { anilistId: 154587 },
    });
    assert.equal(afterRemove, false);
    assert.equal(storage.getWatchlist().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
