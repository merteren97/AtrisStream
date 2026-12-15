import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

function loadStreamProxy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subproxy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outfile = path.join(dir, "streamProxy.cjs");
  buildSync({
    entryPoints: ["service-src/streamProxy.ts"],
    outfile,
    platform: "node",
    target: "node12",
    format: "cjs",
    bundle: true,
  });
  return createRequire(import.meta.url)(outfile);
}

test("convertSubtitleToVtt normalizes WEBVTT-prefixed commas, short hours, MM:SS, 4-part colons, spaceless arrows, and ASS overrides", (t) => {
  const { convertSubtitleToVtt } = loadStreamProxy(t);

  const mislabelledVtt = [
    "\uFEFFWEBVTT",
    "",
    "1",
    "0:01:02,500-->0:01:05,5 align:center",
    "{\\an8}Hello world",
    "",
    "01:06,25 --> 00:01:09:50",
    "{\\pos(100,200)}Second line",
  ].join("\r\n");

  const vttOut = convertSubtitleToVtt(mislabelledVtt, "VTT");
  assert.ok(vttOut.startsWith("WEBVTT\n"));
  assert.ok(vttOut.includes("00:01:02.500 --> 00:01:05.500 align:center\nHello world"));
  assert.ok(vttOut.includes("00:01:06.250 --> 00:01:09.500\nSecond line"));
  assert.ok(!vttOut.includes("{\\an8}"));
  assert.ok(!vttOut.includes("{\\pos"));

  const srt = [
    "1",
    "0:00:01,5-->0:00:04,20",
    "{\\an8}Line one",
    "",
    "2",
    "00:01:02:500 --> 02:05,123",
    "Line two",
  ].join("\n");

  const srtOut = convertSubtitleToVtt(srt, "SRT");
  assert.ok(srtOut.startsWith("WEBVTT\n\n"));
  assert.ok(srtOut.includes("00:00:01.500 --> 00:00:04.200\nLine one"));
  assert.ok(srtOut.includes("00:01:02.500 --> 00:02:05.123\nLine two"));
  assert.ok(!srtOut.includes("{\\an8}"));
});

test("LocalStreamProxy retries headerless on 403, network error, and 200 HTML, and rejects HTML with 502 + CORS", async (t) => {
  const { LocalStreamProxy } = loadStreamProxy(t);

  const seen = [];
  const server = http.createServer((req, res) => {
    const hasCustom = Boolean(req.headers.referer || req.headers.origin || req.headers["x-custom"]);
    seen.push({ url: req.url, hasCustom });

    if (req.url === "/403-then-ok.srt") {
      if (hasCustom) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("1\n0:00:01,000-->0:00:02,500\nRecovered 403\n");
      return;
    }

    if (req.url === "/html-then-ok.srt") {
      if (hasCustom) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<!DOCTYPE html><html><body>Challenge</body></html>");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("1\n00:00:03,000 --> 00:00:04,500\nRecovered HTML\n");
      return;
    }

    if (req.url === "/drop-then-ok.srt") {
      if (hasCustom) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("1\n00:05,000 --> 00:07,000\nRecovered Drop\n");
      return;
    }

    if (req.url === "/always-html.srt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("<html><body>Error page</body></html>");
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const proxy = new LocalStreamProxy();
  await proxy.ensureStarted();
  t.after(() => proxy.stop());

  const customHeaders = {
    Origin: "https://evil-origin.example",
    Referer: "https://evil-ref.example/",
    "X-Custom": "1",
  };

  // 1. 403 with custom headers -> retries headerless -> 200 VTT
  const u1 = proxy.registerSubtitle(`${base}/403-then-ok.srt`, customHeaders, "SRT");
  const r1 = await fetch(u1);
  assert.equal(r1.status, 200);
  const t1 = await r1.text();
  assert.ok(t1.startsWith("WEBVTT\n\n"));
  assert.ok(t1.includes("00:00:01.000 --> 00:00:02.500\nRecovered 403"));

  // 2. 200 OK HTML with custom headers -> retries headerless -> 200 VTT
  const u2 = proxy.registerSubtitle(`${base}/html-then-ok.srt`, customHeaders, "SRT");
  const r2 = await fetch(u2);
  assert.equal(r2.status, 200);
  const t2 = await r2.text();
  assert.ok(t2.includes("00:00:03.000 --> 00:00:04.500\nRecovered HTML"));

  // 3. Network drop with custom headers -> retries headerless -> 200 VTT
  const u3 = proxy.registerSubtitle(`${base}/drop-then-ok.srt`, customHeaders, "SRT");
  const r3 = await fetch(u3);
  assert.equal(r3.status, 200);
  const t3 = await r3.text();
  assert.ok(t3.includes("00:00:05.000 --> 00:00:07.000\nRecovered Drop"));

  // 4. Persistent HTML payload -> 502 with CORS headers, NOT wrapped in WEBVTT
  const u4 = proxy.registerSubtitle(`${base}/always-html.srt`, customHeaders, "SRT");
  const r4 = await fetch(u4);
  assert.equal(r4.status, 502);
  assert.equal(r4.headers.get("access-control-allow-origin"), "*");
  const t4 = await r4.text();
  assert.ok(!t4.includes("WEBVTT"));
});
