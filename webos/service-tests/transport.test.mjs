import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

function client(service, dev = false) {
  const { outputFiles } = buildSync({
    entryPoints: ["src/lib/lunaClient.ts"], bundle: true, write: false, format: "cjs",
    define: { "import.meta.env.DEV": String(dev), "import.meta.env.VITE_WEBOS_RPC_URL": "undefined" },
  });
  const calls = [];
  const context = { module: {}, window: { webOS: { service } }, clearTimeout,
    setTimeout: fn => setTimeout(fn, 20),
    fetch: async url => {
      calls.push(url);
      return { json: () => ({ returnValue: true, result: 42 }) };
    },
  };
  vm.runInNewContext(outputFiles[0].text, context);
  return { api: context.module.exports.tvApi, calls, window: context.window };
}

test("missing bridge never calls dev port; reconnect and preserve null result", async () => {
  const { api, calls, window } = client();
  await assert.rejects(api.ping(), /BRIDGE_UNAVAILABLE/);
  assert.deepEqual(calls, []);
  window.webOS.service = { request(_, o) {
    o.onSuccess({ returnValue: true, result: null });
    o.onFailure({});
  } };
  assert.equal(await api.ping(), null);
  const dev = client(undefined, true);
  assert.equal(await dev.api.ping(), 42);
  assert.deepEqual(dev.calls, ["http://127.0.0.1:8789/rpc/ping"]);
});

test("Luna timeout cancels once per attempt and only ping retries", async () => {
  const rejected = client({ request(_, o) { o.onSuccess({ returnValue: false, errorText: "busy", errorCode: 7 }); } });
  await assert.rejects(rejected.api.ping(), /busy \(7\)/);
  let cancelled = 0;
  const stalled = client({ request() { return { cancel() { cancelled++; } }; } });
  await assert.rejects(stalled.api.ping(), /LUNA_TIMEOUT/);
  assert.equal(cancelled, 2);
  let count = 0;
  const cold = client({ request(_, o) {
    if (++count === 2) o.onSuccess({ returnValue: true, result: 23 });
  } });
  assert.equal(await cold.api.ping(), 23);
  await assert.rejects(stalled.api.pairDevice("localhost", 8787, "123456"), /LUNA_TIMEOUT/);
  assert.equal(cancelled, 3);
});

test("register exactly the private dispatcher methods and respond once, even after storage failure", async () => {
  const id = "com.atrishub.atrisstream.webos.service";
  const dir = "services/" + id;
  const metadata = JSON.parse(readFileSync(dir + "/services.json"));
  assert.equal(metadata.services[0].name, id);
  assert.equal(metadata.services[0].public, false);
  const handlers = new Map();
  class Service {
    constructor(name) { assert.equal(name, id); }
    register(name, fn) { assert.ok(!handlers.has(name)); handlers.set(name, fn); }
  }
  const { createRequire } = await import("node:module");
  const load = createRequire(import.meta.url);
  const fs = load("fs");
  const tmp = fs.mkdtempSync(load("path").join(load("os").tmpdir(), "luna-"));
  const env = { ATRIS_WEBOS_DATA_DIR: dir + "/index.js" };
  try {
    vm.runInNewContext(readFileSync(dir + "/index.js", "utf8"), {
      require: name => name === "webos-service" ? Service : load(name),
      process: { argv: ["node", "index.js"], env }, console, Buffer, URL, setTimeout, clearTimeout,
    });
    const cases = [...readFileSync("service-src/rpcRouter.ts", "utf8").matchAll(/case "([^"]+)":/g)];
    assert.deepEqual([...handlers.keys()].sort(), cases.map(m => m[1]).sort());
    async function rpc(method, payload = {}) {
      const responses = [];
      handlers.get(method)({ payload, respond: res => responses.push(res) });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(responses.length, 1);
      return responses[0];
    }
    assert.equal((await rpc("ping")).errorText, "STORAGE_UNAVAILABLE");
    env.ATRIS_WEBOS_DATA_DIR = tmp;
    const ping = await rpc("ping");
    assert.equal(ping.result.version, load("../package.json").version);
    assert.equal(ping.result.proxyPort, 0);
    assert.equal((await rpc("getSourceRepositories")).result.length, 1);
    assert.equal((await rpc("ping", [])).errorText, "INVALID_ARGUMENTS");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("activity renews without duplicates and handles close before creation", () => {
  const { outputFiles } = buildSync({ entryPoints: ["service-src/activity.ts"], write: false, format: "cjs" });
  const context = { module: {}, setTimeout, clearTimeout };
  vm.runInNewContext(outputFiles[0].text, context);
  let created = 0, released = 0, ready;
  const update = context.module.exports.sessionActivity({
    create(_, cb) { created++; ready = cb; },
    complete() { released++; },
  });
  update(true);
  update(true);
  update(false);
  ready({});
  update(true);
  ready({});
  update(true);
  update(false);
  update(false);
  assert.equal(created, 2);
  assert.equal(released, 2);
});
