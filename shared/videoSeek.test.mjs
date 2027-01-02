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
  // Watchdog must not force play() while video is still seeking.
  assert.equal(video.paused, true);
});

test("waits for canplay / readyState >= 3 before resuming after seeked", t => {
  const {controller, video, tick, saves} = player(t);
  controller.seek(20);
  assert.ok(video.paused);
  video.readyState = 2; // HAVE_CURRENT_DATA
  video.land(20);
  assert.equal(video.paused, true);
  assert.equal(controller.holding, true);
  assert.deepEqual(saves, [20]);
  // Still waiting at < 3500ms
  t.mock.timers.tick(500);
  assert.equal(video.paused, true);
  // Video finishes decoding ahead
  video.readyState = 3;
  video.dispatchEvent(new Event("canplay"));
  assert.equal(video.paused, false);
  assert.equal(controller.holding, false);
  tick();
});

test("bounded fallback resumes after 3500ms only when readyState >= 2 and not seeking", t => {
  const {controller, video} = player(t);
  controller.seek(25);
  video.readyState = 2;
  video.land(25);
  assert.equal(video.paused, true);
  t.mock.timers.tick(3499);
  assert.equal(video.paused, true);
  t.mock.timers.tick(1);
  assert.equal(video.paused, false);
  assert.equal(controller.holding, false);

  // If readyState < 2 at 3500ms, keep listening for canplay rather than forcing play.
  video.paused = false;
  video.readyState = 4;
  controller.seek(35);
  video.readyState = 1;
  video.land(35);
  t.mock.timers.tick(3500);
  assert.equal(video.paused, true);
  assert.equal(controller.holding, true);
  video.readyState = 3;
  video.dispatchEvent(new Event("canplay"));
  assert.equal(video.paused, false);
  assert.equal(controller.holding, false);
});

test("cancelResume and dispose clear pending canplay resume wait", t => {
  const {controller, video} = player(t);
  controller.seek(30);
  video.readyState = 2;
  video.land(30);
  assert.equal(controller.holding, true);
  controller.cancelResume();
  assert.equal(controller.holding, false);
  t.mock.timers.tick(3600);
  assert.equal(video.paused, true);

  video.paused = false;
  video.readyState = 4;
  controller.seek(40);
  video.readyState = 2;
  video.land(40);
  assert.equal(controller.holding, true);
  controller.dispose();
  video.readyState = 3;
  video.dispatchEvent(new Event("canplay"));
  t.mock.timers.tick(3600);
  assert.equal(video.paused, true);
});

test("non-holding mode (iOS native HLS) serializes rapid seeks without pausing", t => {
  const {controller, video, tick, writes, saves} = player(t, false, false);
  controller.seek(10, true);
  controller.seek(10, true);
  tick();
  assert.deepEqual(writes, [28.25]);
  assert.equal(video.paused, false);
  controller.seek(10, true);
  tick();
  assert.deepEqual(writes, [28.25]);
  video.land(28.25);
  assert.deepEqual(writes, [28.25, 38.25]);
  assert.equal(video.paused, false);
  video.land(38.25);
  assert.deepEqual(saves, [38.25]);
});

test("scrub drag arriving while video.seeking is stuck true is force-applied on watchdog", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writes = [];
  let current = 12;
  const video = Object.assign(new EventTarget(), {
    paused: false,
    duration: 200,
    readyState: 4,
    seeking: true,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  });
  Object.defineProperty(video, "currentTime", {
    get: () => current,
    set(value) {
      writes.push(value);
      video.seeking = true;
    },
  });
  const saves = [];
  const controller = createVideoSeek(video, time => saves.push(time), true);
  t.after(() => controller.dispose());

  controller.seek(88, false);
  assert.deepEqual(writes, []);
  t.mock.timers.tick(3999);
  assert.deepEqual(writes, []);
  t.mock.timers.tick(1);
  assert.deepEqual(writes, [88]);
  assert.equal(video.paused, true);
  assert.equal(controller.pending, true);

  // If the forced seek still never emits seeked, give up cleanly without forcing play.
  t.mock.timers.tick(4000);
  assert.equal(controller.pending, false);
  assert.equal(video.paused, true);
  assert.deepEqual(saves, [12]);
});

test("waits for requestVideoFrameCallback (bounded by 160ms) before resuming on iOS holdPlayback", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let pendingFrameCb = null;
  let cancelledHandle = null;
  let current = 20;
  const video = Object.assign(new EventTarget(), {
    paused: false,
    duration: 200,
    readyState: 4,
    seeking: false,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
    requestVideoFrameCallback(cb) {
      pendingFrameCb = cb;
      return 7;
    },
    cancelVideoFrameCallback(id) {
      cancelledHandle = id;
      pendingFrameCb = null;
    },
    land(time) {
      current = time;
      this.seeking = false;
      this.dispatchEvent(new Event("seeked"));
    },
  });
  Object.defineProperty(video, "currentTime", {
    get: () => current,
    set() { video.seeking = true; },
  });
  const controller = createVideoSeek(video, () => {}, true);
  t.after(() => controller.dispose());

  controller.seek(10, true);
  t.mock.timers.tick(200);
  assert.equal(video.paused, true);
  video.land(30);
  // Must stay paused until decoded post-seek frame arrives (not synchronous play)
  assert.equal(video.paused, true);
  assert.equal(controller.holding, true);
  assert.ok(pendingFrameCb);
  pendingFrameCb();
  assert.equal(video.paused, false);
  assert.equal(controller.holding, false);

  // Bounded 160ms fallback when rVFC does not fire in time
  controller.seek(10, true);
  t.mock.timers.tick(200);
  video.land(40);
  assert.equal(video.paused, true);
  t.mock.timers.tick(159);
  assert.equal(video.paused, true);
  t.mock.timers.tick(1);
  assert.equal(video.paused, false);
  assert.equal(cancelledHandle, 7);
});
