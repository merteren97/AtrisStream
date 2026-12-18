import test from "node:test";
import assert from "node:assert/strict";
import { audioChoice, preferredTrack, preferAudio } from "./audioPreference.ts";

const en = { lang: "en-US", label: "English" };
const ja = { lang: "jpn", label: "Japanese" };
const original = { lang: "ko", label: "Original" };

test("explicit original metadata wins over the anime language fallback", () => {
  assert.equal(preferredTrack([en, ja, original], "original", true), original);
  assert.equal(preferredTrack([en, ja], "original", true), ja);
  assert.equal(preferredTrack([en, ja], "original", false), undefined);
  assert.equal(preferredTrack([en, ja], "tr", true), undefined);
  assert.equal(audioChoice({ ...en, original: true }), "original");
});

test("manual audio choices survive different language codes and track order", () => {
  assert.equal(preferredTrack([ja, en], audioChoice(en), true), en);
  assert.equal(audioChoice({ lang: "und", label: "Japanese 2.0" }), "ja");
  assert.equal(audioChoice({ lang: "und", label: "Audio 2" }), "");
  assert.equal(audioChoice({ lang: "und", label: "Native" }), "original");
});

test("original and dubbed providers remain available as fallbacks", () => {
  const sub = { audioLang: "sub", serverName: "Anikoto (Sub)" };
  const dub = { audioLang: "dub", serverName: "Anikoto (Dub)" };
  assert.deepEqual(preferAudio([dub, sub], "original", true), [sub, dub]);
  assert.deepEqual(preferAudio([sub, dub], "dub", true), [dub, sub]);
  assert.deepEqual(preferAudio([sub, dub], "", true), [sub, dub]);
});
