import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function load(file, globals = {}) {
  const module = {};
  const build = buildSync({ entryPoints: [file], platform: "node", bundle: true, write: false, format: "cjs" });
  runInNewContext(build.outputFiles[0].text, { module, require: createRequire(import.meta.url), process, ...globals });
  return module.exports;
}

test("catalog shares requests, refreshes near expiry and ignores invalidated results", async () => {
  let now = 0;
  const { readCatalog, clearCatalog } = load("src/lib/catalogCache.ts", { Date: { now: () => now } });
  let calls = 0;
  const read = force => readCatalog("getHome", {}, async () => ++calls, force);
  assert.deepEqual(await Promise.all([read(), read()]), [1, 1]);
  now = 9 * 60000;
  const cached = read();
  const shared = read(true);
  assert.equal(await cached, 1);
  assert.equal(await shared, 2);
  assert.equal(await read(true), 3);
  now += 60000 * 11;
  assert.equal(await read(), 4);
  const old = read(true);
  clearCatalog();
  await old;
  await assert.rejects(readCatalog("getHome", {}, async () => { throw Error("offline"); }));
  assert.equal(await read(), 6);
});

test("resume checkpoints survive restart but cannot undo a later deletion", t => {
  const { ServiceStorage } = load("service-src/storage.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atris-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "atrisstream-tv-state.json");
  const storage = new ServiceStorage(dir);
  storage.setDefaultRepoSeeded(true);
  const initial = fs.readFileSync(file, "utf8");
  storage.upsertWatchProgress({ sourceId: "id", mediaId: "media", positionMs: 12345 }, true);
  assert.equal(fs.readFileSync(file, "utf8"), initial);
  const checkpoint = fs.readFileSync(file + ".progress");
  const restarted = new ServiceStorage(dir);
  assert.equal(restarted.getLatestProgress("id", "media").positionMs, 12345);
  restarted.deleteWatchProgress("id", "media");
  fs.writeFileSync(file + ".progress", checkpoint);
  assert.equal(new ServiceStorage(dir).getLatestProgress("id", "media"), null);
});
