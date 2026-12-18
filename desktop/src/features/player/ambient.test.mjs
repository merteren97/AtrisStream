import test from "node:test";
import assert from "node:assert/strict";
import { bars, sampleEdges } from "./ambient.ts";

test("only empty margins get color, rounded toward the outside", () => {
  assert.deepEqual(bars(844, 390, 16 / 9), { vertical: true, size: 75 });
  assert.deepEqual(bars(390, 844, 16 / 9), { vertical: false, size: 312 });
  for (const ratio of [0, Infinity, NaN, 16 / 9]) assert.equal(bars(1280, 720, ratio), null);
  assert.equal(bars(568, 320, 16 / 9), null);
});

test("left, right, top and bottom colors remain independent", () => {
  const frame = new Uint8ClampedArray(12 * 12 * 4);
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 12; x++) {
      frame.set([x < 3 ? 255 : 0, x > 8 ? 220 : 0, y < 3 ? 90 : y > 8 ? 180 : 0, 255], 4 * (12 * y + x));
    }
  }
  const rgb = sampleEdges(frame);
  assert.equal(rgb.length, 36);
  assert.deepEqual(rgb.slice(3, 6), [255, 0, 0]);
  assert.deepEqual(rgb.slice(12, 15), [0, 220, 0]);
  assert.deepEqual(rgb.slice(21, 24), [0, 0, 90]);
  assert.deepEqual(rgb.slice(30, 33), [0, 0, 180]);
});
