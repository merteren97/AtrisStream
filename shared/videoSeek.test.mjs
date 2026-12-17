import assert from "node:assert/strict";
import test from "node:test";
import { createVideoSeek } from "./videoSeek.ts";

function player(t, paused = false, holdPlayback = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const video = Object.assign(new EventTarget(), {
    paused, duration: 100, readyState: 4, seeking: false,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
    land(time) {
      current = time;
      this.seeking = false;
      this.dispatchEvent(new Event("seeked"));
    },
  });
  const writes = [], saves = [];
  let current = 8.25;
  Object.defineProperty(video, "currentTime", {
    get: () => current,
    set(value) {
      assert.equal(video.seeking, false);
      writes.push(value);
      video.seeking = true;
    },
  });
  const controller = createVideoSeek(video, time => saves.push(time), holdPlayback);
  t.after(() => controller.dispose());
  return { video, controller, writes, saves, tick: () => t.mock.timers.tick(200) };
}

test("a tap burst uses the actual playhead and the final target only", t => {
  const {controller, video, tick, writes, saves} = player(t);
  for (const step of [10, 10, -10, 10]) controller.seek(step, true);
  assert.deepEqual(writes, []);
  tick();
  assert.deepEqual(writes, [28.25]);
  assert.ok(video.paused);
  video.land(28.23);
  assert.equal(video.paused, false);
  assert.deepEqual(saves, [28.23]);
});

test("late decoder events never overwrite later relative taps", t => {
  const {controller, video, tick, writes, saves} = player(t);
  controller.seek(30);
  controller.seek(10, true);
  controller.seek(10, true);
  tick();
  assert.deepEqual(writes, [30]);
  video.land(29.9);
  assert.deepEqual(writes, [30, 50]);
  assert.deepEqual(saves, []);
  assert.ok(video.paused);
  controller.cancelResume();
  video.land(50);
  assert.ok(video.paused);
  assert.deepEqual(saves, [50]);
});

test("seek while paused, clamp, scrub override and dispose", t => {
  const {controller, video, tick, writes, saves} = player(t, true);
  controller.seek(-10, true);
  tick();
  video.land(0);
  assert.ok(video.paused);
  controller.seek(10, true);
  controller.seek(130);
  assert.deepEqual(writes, [0, 100]);
  controller.dispose();
  video.land(100);
  tick();
  assert.deepEqual(saves, [0]);
  assert.ok(video.paused);
});

test("an external seek is respected and a source change cancels pending taps", t => {
  const {controller, video, writes, tick} = player(t, false, false);
  video.seeking = true;
  controller.seek(45);
  assert.deepEqual(writes, []);
  video.land(14);
  assert.deepEqual(writes, [45]);
  assert.equal(video.paused, false);
  video.land(45);
  controller.seek(10, true);
  video.dispatchEvent(new Event("emptied"));
  tick();
  assert.deepEqual(writes, [45]);
});

test("no late resume or progress writes after stream disposal", t => {
  const {controller, video, saves} = player(t);
  controller.seek(54);
  controller.dispose();
  video.land(54);
  t.mock.timers.tick(11000);
  assert.equal(video.paused, true);
  assert.deepEqual(saves, []);
});

test("non-seekable streams and missing events cannot permanently hold playback", t => {
  const {controller, video, writes} = player(t);
  video.readyState = 0;
  controller.seek(13);
  video.readyState = 4;
  controller.seek(NaN);
  assert.deepEqual(writes, []);
  controller.seek(30);
  assert.ok(video.paused);
  t.mock.timers.tick(10001);
  assert.equal(controller.pending, false);
  assert.equal(video.paused, false);
});
