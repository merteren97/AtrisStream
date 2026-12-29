import test from "node:test";
import assert from "node:assert/strict";
import {
  NATIVE_AUDIO_SWITCH_GUARD_MS,
  audioChoice,
  preferredTrack,
  preferAudio,
  resolveActiveNativeAudioIndex,
  selectNativeAudioTrack,
  shouldAutoApplyAudioPreference,
} from "./audioPreference.ts";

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

test("selectNativeAudioTrack enables target before disabling others", () => {
  const ops = [];
  const makeTrack = (idx, initial) => {
    let enabled = initial;
    return {
      get enabled() {
        return enabled;
      },
      set enabled(v) {
        enabled = v;
        const enabledCount = tracks.filter((t) => t.enabled).length;
        ops.push({ idx, value: v, enabledCount });
      },
    };
  };
  const tracks = [makeTrack(0, true), makeTrack(1, false), makeTrack(2, false)];

  assert.equal(selectNativeAudioTrack(tracks, 1), true);
  assert.deepEqual(ops, [
    { idx: 1, value: true, enabledCount: 2 },
    { idx: 0, value: false, enabledCount: 1 },
  ]);
  assert.equal(tracks[0].enabled, false);
  assert.equal(tracks[1].enabled, true);
  assert.equal(tracks[2].enabled, false);

  assert.equal(selectNativeAudioTrack(tracks, 5), false);
  assert.equal(selectNativeAudioTrack(null, 0), false);
});

test("resolveActiveNativeAudioIndex ignores 0-enabled and guarded stale echoes", () => {
  assert.ok(NATIVE_AUDIO_SWITCH_GUARD_MS >= 2500);
  const noneEnabled = [{ enabled: false }, { enabled: false }];
  assert.equal(resolveActiveNativeAudioIndex(noneEnabled, null, 1000), null);

  const guard = { targetIndex: 1, untilMs: 1000 + NATIVE_AUDIO_SWITCH_GUARD_MS };
  const staleOldEnabled = [{ enabled: true }, { enabled: false }];
  assert.equal(resolveActiveNativeAudioIndex(staleOldEnabled, guard, 1100), null);

  const targetEnabled = [{ enabled: false }, { enabled: true }];
  assert.equal(resolveActiveNativeAudioIndex(targetEnabled, guard, 1200), 1);

  assert.equal(resolveActiveNativeAudioIndex(staleOldEnabled, guard, guard.untilMs), 0);
  assert.equal(resolveActiveNativeAudioIndex(noneEnabled, guard, guard.untilMs), null);
});

test("shouldAutoApplyAudioPreference applies once per stream and preference", () => {
  const streamA = { url: "a.m3u8" };
  const streamB = { url: "b.m3u8" };

  assert.equal(shouldAutoApplyAudioPreference(streamA, null, 1, "ja", null), false);
  assert.equal(shouldAutoApplyAudioPreference(streamA, null, 2, "ja", null), true);

  const applied = { stream: streamA, pref: "ja" };
  assert.equal(shouldAutoApplyAudioPreference(streamA, null, 2, "ja", applied), false);
  assert.equal(shouldAutoApplyAudioPreference(streamA, null, 2, "en", applied), true);
  assert.equal(shouldAutoApplyAudioPreference(streamB, null, 2, "ja", applied), true);
  assert.equal(shouldAutoApplyAudioPreference(streamA, streamA, 2, "en", applied), false);
});
