import test from "node:test";
import assert from "node:assert/strict";
import { nextReleasedEpisode, createPositionStore, createProgressWriter, orderStreams } from "./playbackPolicy.ts";

test("native HLS preference preserves quality, language and fallback options", () => {
  const first = { url: "video.mp4", quality: "1080p", audioLang: "tr" };
  const hls = { ...first, url: "video.M3U8?x=1" };
  const streams = [first, { ...hls, audioLang: "en" }, { ...hls, quality: "720p" }, hls];
  assert.deepEqual(orderStreams(streams, "Auto", true), [hls, ...streams.slice(0,3)]);
  assert.equal(orderStreams(streams, "Auto", false), streams);
  assert.equal(orderStreams(streams, "720p", true)[0], streams[2]);
  assert.equal(orderStreams(streams, "480p", true), streams);
});

test("hidden timeline keeps the most recent position without renders", () => {
  const store = createPositionStore(100);
  let updates = 0;
  const dispose = store.subscribe(() => updates++);
  store.update(200);
  store.update(200);
  dispose();
  store.update(300);
  assert.equal(updates, 1);
  assert.equal(store.read(), 300);
});

test("deduplicate pause, capture late duration and preserve completion", async () => {
  const write = createProgressWriter();
  const calls = [];
  const save = n => async () => { calls.push(n); };
  const start = write(12000, 0, false, save(1));
  assert.equal(write(12000, 0, false, save(2)), start);
  write(12000, 12000, false, save(3));
  write(12000, 12000, true, save(4));
  await write(12000, 12000, false, save(5));
  assert.deepEqual(calls, [1,3,4]);
});

test("failed saves may be retried", async () => {
  const write = createProgressWriter();
  await write(12000, 0, false, async () => { throw Error("offline"); });
  let retried = false;
  await write(12000, 0, false, async () => { retried = true; });
  assert.ok(retried);
});

test("autoplay only moves forward to a released episode", () => {
  const episodes = [4, 3, 2, 2, 1].map(episodeNumber => ({
    seasonNumber: 1, episodeNumber, isReleased: episodeNumber !== 4,
  }));
  const session = { episodes, seasonNumber: 1, episodeNumber: 2 };
  assert.equal(nextReleasedEpisode(session).episodeNumber, 3);
  assert.equal(nextReleasedEpisode({ ...session, episodeNumber: 3 }), null);
  assert.equal(nextReleasedEpisode({ ...session, episodeNumber: null }), null);
  episodes.push({ seasonNumber: 2, episodeNumber: 1 });
  assert.equal(nextReleasedEpisode({ ...session, episodeNumber: 3 }).seasonNumber, 2);
});
