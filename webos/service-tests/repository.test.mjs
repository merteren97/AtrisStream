import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

test("offline seed, retries, integrity, cache retention and restart", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repository-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function bundle(name) {
    const outfile = path.join(dir, name + ".cjs");
    buildSync({ entryPoints: ["service-src/" + name + ".ts"], outfile, platform: "node", bundle: true });
    return createRequire(import.meta.url)(outfile);
  }
  const { ServiceRuntime } = bundle("rpcRouter");
  const { networkCode, repositoryUrl } = bundle("repositoryHttp");
  for (const [code, label] of [["EAI_AGAIN", "DNS"], ["ETIMEDOUT", "TIMEOUT"],
    ["ECONNRESET", "RESET"], ["CERT_HAS_EXPIRED", "TLS"]]) {
    assert.equal(networkCode({ code, message: "" }), "REPO_" + label);
  }
  assert.throws(() => repositoryUrl("http://example.org/repo.json"), /REPO_URL/);
  let count = 0;
  let status = [503, 429, 200];
  let body;
  const server = http.createServer((req, res) => {
    count++;
    res.writeHead(status.shift() || 200, { "Retry-After": "0" });
    res.end(req.url === "/plugin.js" ? "tampered" : body);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  body = JSON.stringify({ sources: [{ id: "fixture", manifestUrl: url + "/plugin.js", sha256: "0".repeat(64) }] });
  const runtime = new ServiceRuntime(dir);
  const engine = runtime.sourceEngine;
  engine.prepareDefaultRepository();
  assert.equal(engine.getSourceRepositories()[0].repository.lastSyncedAt, 0);
  const [view] = await Promise.all([engine.addSourceRepository(url), engine.addSourceRepository(url)]);
  assert.equal(count, 3);
  assert.equal(view.sources.length, 1);
  await assert.rejects(engine.installSourceFromRepo(url, "fixture"), /REPO_INTEGRITY/);
  status = [404];
  const stale = await engine.refreshSourceRepository(url + "/");
  assert.equal(stale.repository.lastError, "REPO_HTTP_404");
  assert.equal(count, 5);
  body = "{";
  const invalid = await engine.refreshSourceRepository(url + "/");
  assert.equal(invalid.repository.lastError, "REPO_JSON");
  assert.equal(invalid.repository.lastSyncedAt, view.repository.lastSyncedAt);
  const restarted = new ServiceRuntime(dir);
  assert.equal(restarted.sourceEngine.getSourceRepositories().length, 2);
  assert.equal(restarted.sourceEngine.getSourceRepositories()[1].sources.length, 1);
  assert.deepEqual(restarted.storage.getAllSources(), []);
});

test("official index and plugins switch to GitHub Contents on reset, never other origins", async () => {
  const { outputFiles } = buildSync({
    entryPoints: ["service-src/repositoryHttp.ts"], bundle: true, platform: "node",
    external: ["./httpClient"], write: false,
  });
  const calls = [];
  const mod = {};
  const load = createRequire(import.meta.url);
  const { runInNewContext } = await import("node:vm");
  const root = "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/";
  const api = "https://api.github.com/repos/merteren97/AtrisStream-Sources/contents/";
  runInNewContext(outputFiles[0].text, {
    module: mod, URL, setTimeout: fn => fn(),
    require: name => name !== "./httpClient" ? load(name) : {
      httpRequestRaw: async (url, opts) => {
        calls.push(url);
        if (url === root + "repo.json") throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
        if (!url.startsWith(api)) return { status: 404, headers: {} };
        assert.equal(opts.headers.Accept, "application/vnd.github.raw+json");
        assert.equal(opts.maxRedirects, 0);
        return { status: 200, buffer: Buffer.from("fixture") };
      },
    },
  });
  const { download } = mod.exports;
  assert.equal(await download(root + "repo.json", 1024), "fixture");
  assert.equal(await download(root + "plugins/example.js", 1024), "fixture");
  await assert.rejects(download("https://example.org/repo.json", 1024), /REPO_HTTP_404/);
  assert.deepEqual(calls, [root + "repo.json", api + "repo.json?ref=main",
    api + "plugins/example.js?ref=main", "https://example.org/repo.json"]);
});
