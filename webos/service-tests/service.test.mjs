import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const rootDir = path.resolve(import.meta.dirname, "..");
const bundlePath = path.join(
  rootDir,
  "services",
  "com.atrishub.atrisstream.webos.service",
  "index.js"
);

async function rpcCall(rpcBase, method, params = {}) {
  const res = await fetch(`${rpcBase}/rpc/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const body = await res.json();
  if (!body.returnValue) {
    throw new Error(body.errorText || `RPC failed: ${method}`);
  }
  return body.result;
}

function startFixtureHttpServer() {
  const seenHeaders = [];
  let notifyFeed;
  const started = new Promise(resolve => { notifyFeed = resolve; });
  let releaseFeed;
  const hold = new Promise(resolve => { releaseFeed = resolve; });
  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    if (url === "/repo.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          name: "Test Repo",
          version: "1.0.0",
          sources: [
            {
              id: "fixture_js",
              name: "Fixture JS Source",
              version: "1.2.0",
              driverType: "JS_PLUGIN",
              manifestUrl: `http://127.0.0.1:${server.address().port}/fixture_js.js`,
              supportedTypes: ["MOVIE"],
              languages: ["en"],
            },
          ],
        })
      );
      return;
    }

    if (url === "/fixture_js.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(`
        var manifest = {
          id: "fixture_js",
          name: "Fixture JS Source",
          version: "1.0.0",
          baseUrl: "http://127.0.0.1:${server.address().port}",
          supportedTypes: ["MOVIE"],
          languages: ["en"]
        };
        function getHome() {
          var txt = httpGet("http://127.0.0.1:${server.address().port}/remote-feed.json");
          var parsed = JSON.parse(txt);
          return [{ title: "Fixture Feed", items: parsed.items }];
        }
        function search(q) {
          return { items: [{ id: "m1", sourceId: "fixture_js", title: "Found " + q, type: "MOVIE" }], page: 1, hasNextPage: false };
        }
        function getDetails(id) {
          return { id: id, sourceId: "fixture_js", title: "Fixture Movie", type: "MOVIE", genres: [], cast: [], seasons: [] };
        }
        function getEpisodes() { return []; }
        function getStreams() {
          return {
            streams: [{
              url: "http://127.0.0.1:${server.address().port}/master.m3u8",
              quality: "1080p",
              format: "HLS",
              serverName: "FixtureCDN",
              headers: { "Referer": "https://ref.example.com/" }
            }],
            subtitles: [{
              url: "http://127.0.0.1:${server.address().port}/sub.srt",
              language: "tr",
              label: "Turkish",
              format: "SRT",
              headers: {},
              isExternal: true
            }]
          };
        }
      `);
      return;
    }

    if (url === "/remote-feed.json") {
      notifyFeed();
      hold.then(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            items: [{ id: "m1", sourceId: "fixture_js", title: "Sync Bridge Works", type: "MOVIE" }],
          })
        );
      });
      return;
    }

    if (url === "/master.m3u8") {
      seenHeaders.push({ url, referer: req.headers.referer || "" });
      res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
      res.end(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="enc.key"\n#EXTINF:6.0,\nseg0.ts\n'
      );
      return;
    }

    if (url === "/seg0.ts" || url === "/enc.key") {
      seenHeaders.push({ url, referer: req.headers.referer || "" });
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(Buffer.from("OK-" + url));
      return;
    }

    if (url === "/sub.srt") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("1\n00:00:01,000 --> 00:00:03,500\nMerhaba webOS\n");
      return;
    }

    if (url === "/disguised-xor" || url === "/xor-playlist.m3u8") {
      const key = Buffer.from("secretkey");
      const plain = Buffer.from("#EXTM3U\n#EXTINF:5.0,\nseg0.png\n", "utf8");
      const cipher = Buffer.alloc(plain.length);
      for (let i = 0; i < plain.length; i += 1) {
        cipher[i] = plain[i] ^ key[i % key.length];
      }
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(cipher.toString("base64"));
      return;
    }

    if (url === "/seg0.png") {
      seenHeaders.push({
        url,
        referer: req.headers.referer || "",
        acceptLanguage: req.headers["accept-language"] || "",
      });
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x47, 0x40, 0x00, 0x01]));
      return;
    }

    if (url === "/movie.mp4") {
      const payload = Buffer.from("0123456789ABCDEF");
      if (req.headers.range === "bytes=0-3") {
        res.writeHead(206, {
          "Content-Type": "video/mp4",
          "Content-Range": "bytes 0-3/16",
          "Accept-Ranges": "bytes",
        });
        res.end(payload.slice(0, 4));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(payload.length),
      });
      res.end(payload);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        seenHeaders, started, releaseFeed,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("bundled Node 12 service runs JS plugins, repos, HLS/SRT proxy, and LAN sync", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atris-webos-test-"));
  const fixture = await startFixtureHttpServer();
  const rpcPort = 18789;
  const syncPort = 18787;

  const proc = spawn(process.env.WEBOS_SERVICE_NODE || process.execPath, [bundlePath, "--dev-port", String(rpcPort)], {
    env: {
      ...process.env,
      ATRIS_WEBOS_DATA_DIR: dataDir,
      ATRIS_WEBOS_SYNC_PORT: String(syncPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    // Wait until service prints ready line
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Service startup timeout")), 8000);
      proc.stdout.on("data", (d) => {
        if (d.toString().includes("[atrisstream-webos-service]")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proc.stderr.on("data", (d) => {
        const msg = d.toString();
        if (msg.trim()) console.error("[service stderr]", msg);
      });
    });

    const rpcBase = `http://127.0.0.1:${rpcPort}`;
    const ping = await rpcCall(rpcBase, "ping");
    assert.equal(ping.ok, true);
    assert.ok(ping.proxyPort > 0);

    // 1. Add repo & install JS_PLUGIN (notice repo advertises 1.2.0, script says 1.0.0, installed inherits 1.2.0)
    const repoView = await rpcCall(rpcBase, "addSourceRepository", {
      url: `http://127.0.0.1:${fixture.port}/repo.json`,
    });
    assert.equal(repoView.sources.length, 1);
    assert.equal(repoView.sources[0].installState, "notInstalled");

    await rpcCall(rpcBase, "installSourceFromRepo", {
      repoUrl: `http://127.0.0.1:${fixture.port}/repo.json`,
      sourceId: "fixture_js",
    });

    // 2. Execute synchronous httpGet inside Node vm plugin!
    const snapshot = await rpcCall(rpcBase, "getLibrarySnapshot");
    assert.equal(snapshot.sources[0].id, "fixture_js");
    assert.ok(!("rawConfig" in snapshot.sources[0]));
    assert.ok((await rpcCall(rpcBase, "getSources"))[0].rawConfig);
    const loading = rpcCall(rpcBase, "getHome", { sourceId: "fixture_js" });
    const limit = (ms) => new Promise((_, reject) => {
      setTimeout(() => reject(new Error("main service blocked by plugin")), ms).unref();
    });
    try {
      await Promise.race([fixture.started, limit(6000)]);
      const alive = await Promise.race([rpcCall(rpcBase, "ping"), limit(3000)]);
      assert.equal(alive.ok, true);
    } finally {
      fixture.releaseFeed();
    }
    const home = await loading;
    assert.equal(home[0].items[0].title, "Sync Bridge Works");

    // 3. HLS manifest rewriting + Referer propagation to /proxy-asset + SRT -> VTT conversion
    const streams = await rpcCall(rpcBase, "getStreams", {
      sourceId: "fixture_js",
      mediaId: "m1",
      mediaType: "MOVIE",
    });
    const proxiedM3u8Url = await rpcCall(rpcBase, "registerProxyStream", {
      url: streams.streams[0].url,
      headers: streams.streams[0].headers,
    });
    const m3u8Res = await fetch(proxiedM3u8Url);
    const m3u8Text = await m3u8Res.text();
    assert.ok(m3u8Text.includes("/proxy-asset?token="));
    assert.ok(m3u8Text.includes("&sid="));

    const segLine = m3u8Text
      .split("\n")
      .find((l) => l.startsWith("http://127.0.0.1:"));
    assert.ok(segLine);
    const segRes = await fetch(segLine);
    assert.equal(await segRes.text(), "OK-/seg0.ts");
    const segFetchRecord = fixture.seenHeaders.find((h) => h.url === "/seg0.ts");
    assert.equal(segFetchRecord.referer, "https://ref.example.com/");

    const subUrl = await rpcCall(rpcBase, "registerProxySubtitle", {
      url: streams.subtitles[0].url,
      headers: {},
      format: "SRT",
    });
    const subRes = await fetch(subUrl);
    const subText = await subRes.text();
    assert.ok(subText.startsWith("WEBVTT"));
    assert.ok(subText.includes("00:00:01.000 --> 00:00:03.500"));

    // 3b. Disguised XOR HLS playlist decryption + .png segment passthrough (no XOR corruption, normalized to video/mp2t)
    const xorKeyB64 = Buffer.from("secretkey").toString("base64");
    const disguisedProxyUrl = await rpcCall(rpcBase, "registerProxyStream", {
      url: `http://127.0.0.1:${fixture.port}/xor-playlist.m3u8`,
      headers: {
        "x-atris-playlist-xor-key": xorKeyB64,
        Referer: "https://ref.example.com/",
      },
    });
    const disguisedRes = await fetch(disguisedProxyUrl);
    assert.ok(
      (disguisedRes.headers.get("content-type") || "").includes("mpegurl")
    );
    const disguisedBody = await disguisedRes.text();
    assert.ok(disguisedBody.startsWith("#EXTM3U"));
    assert.ok(disguisedBody.includes("/proxy-asset?token="));

    const pngSegLine = disguisedBody
      .split("\n")
      .find((l) => l.startsWith("http://127.0.0.1:"));
    assert.ok(pngSegLine);
    const pngSegRes = await fetch(pngSegLine);
    assert.equal(pngSegRes.status, 200);
    assert.equal(pngSegRes.headers.get("content-type"), "video/mp2t");
    const pngSegBytes = Buffer.from(await pngSegRes.arrayBuffer());
    assert.deepEqual(
      pngSegBytes,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x47, 0x40, 0x00, 0x01])
    );
    const pngHeaderRecord = fixture.seenHeaders.find((h) => h.url === "/seg0.png");
    assert.ok(pngHeaderRecord);
    assert.equal(pngHeaderRecord.acceptLanguage, "en-US,en;q=0.9");

    const mp4ProxyUrl = await rpcCall(rpcBase, "registerProxyStream", {
      url: `http://127.0.0.1:${fixture.port}/movie.mp4`,
      headers: {},
    });
    const mp4RangeRes = await fetch(mp4ProxyUrl, {
      headers: { Range: "bytes=0-3" },
    });
    assert.equal(mp4RangeRes.status, 206);
    assert.equal(await mp4RangeRes.text(), "0123");

    // 4. LAN Sync server compatibility with Rust CanonicalMedia + MediaSourceLink
    const syncInfo = await rpcCall(rpcBase, "getSyncServerInfo");
    const infoResp = await fetch(`http://127.0.0.1:${syncInfo.port}/api/info`).then((r) =>
      r.json()
    );
    assert.equal(infoResp.platform, "webos");
    const v1 = "http://127.0.0.1:" + syncInfo.port + "/api/v1";
    const versioned = await fetch(v1 + "/info").then(r => r.json());
    assert.equal(versioned.revision, "r3");
    assert.equal(versioned.port, syncInfo.port);
    const post = (path, data, token = "") => fetch(v1 + path, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Atris-Token": token },
      body: JSON.stringify(data),
    });
    assert.equal((await post("/pair", { pin: "invalid" })).status, 401);
    assert.equal((await post("/sync", {}, "wrong")).status, 401);
    const paired = await post("/pair", { pin: syncInfo.pin, deviceName: "iPhone" }).then(r => r.json());
    assert.equal(paired.platform, "webos");
    assert.ok(paired.token);
    const synced = await post("/sync", { sources: [], watchProgress: [], watchlist: [] }, paired.token);
    assert.equal(synced.status, 200);
    assert.ok(Array.isArray((await synced.json()).watchProgress));

    // Exercise the actual outgoing client, including the token filter, on both protocols.
    for (const prefix of ["/api/v1", "/api"]) {
      const requests = [];
      const peer = http.createServer((req, res) => {
        requests.push([req.url, req.headers["x-atris-token"]]);
        req.resume();
        if (req.url === prefix + "/info") res.end('{"deviceName":"peer"}');
        else if (req.url === prefix + "/pair") res.end('{"token":"fixture-token"}');
        else if (req.url === prefix + "/sync" && req.headers["x-atris-token"] === "fixture-token") res.end("{}");
        else { res.writeHead(404); res.end(); }
      });
      await new Promise(resolve => peer.listen(0, "127.0.0.1", resolve));
      try {
        const device = await rpcCall(rpcBase, "pairDevice", {
          host: "127.0.0.1", port: peer.address().port, pin: "012345",
        });
        await rpcCall(rpcBase, "syncWithDevice", { deviceId: device.id });
        assert.deepEqual(requests.filter(([url]) => !url.endsWith("/info")), [
          [prefix + "/pair", undefined], [prefix + "/sync", "fixture-token"],
        ]);
      } finally { peer.close(); }
    }

    const pairResp = await fetch(`http://127.0.0.1:${syncInfo.port}/api/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: syncInfo.pin }),
    }).then((r) => r.json());
    assert.ok(pairResp.token);

    const syncResp = await fetch(`http://127.0.0.1:${syncInfo.port}/api/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Atris-Token": pairResp.token,
      },
      body: JSON.stringify({
        sources: [],
        watchProgress: [],
        watchlist: [],
        canonicalMedia: [
          {
            canonicalId: "tmdb:movie:603",
            mediaType: "MOVIE",
            primaryTitle: "The Matrix",
            tmdbId: 603,
            updatedAt: 1700000000000,
          },
        ],
        mediaSourceLinks: [
          {
            sourceId: "fixture_js",
            mediaId: "m1",
            canonicalId: "tmdb:movie:603",
            mediaType: "MOVIE",
            sourceTitle: "The Matrix",
            matchKind: "exact_id",
            episodeOffset: 0,
            linkedAt: 1700000000000,
          },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(syncResp.canonicalMedia[0].primaryTitle, "The Matrix");

    // 5. Primary source priority preferences + episode completion + source switcher migration
    const savedPrefs = await rpcCall(rpcBase, "savePreferences", {
      prefs: {
        primaryMovieSourceId: "fixture_js",
        primaryAnimeSourceId: "fixture_js",
        preferredQuality: "2160p",
        trackSeriesNewEpisodes: true,
      },
    });
    assert.equal(savedPrefs.primaryMovieSourceId, "fixture_js");
    assert.equal(savedPrefs.preferredQuality, "2160p");

    await rpcCall(rpcBase, "setEpisodeCompleted", {
      sourceId: "fixture_js",
      mediaId: "m1",
      mediaType: "TV",
      title: "Fixture Series",
      seasonNumber: 1,
      episodeNumber: 1,
      completed: true,
    });
    const switchResult = await rpcCall(rpcBase, "switchMediaSource", {
      fromSourceId: "fixture_js",
      fromMediaId: "m1",
      toSourceId: "alt_js",
      toMediaId: "alt1",
      mediaType: "TV",
      toTitle: "Fixture Series Alt",
    });
    assert.equal(switchResult.newSourceId, "alt_js");
    assert.equal(switchResult.migratedProgressCount, 1);
  } finally {
    proc.kill();
    await fixture.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
