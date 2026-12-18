import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = readFileSync(new URL("./PlayerTimelineBar.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const components = {};
new Function("require", "exports", outputText)(createRequire(import.meta.url), components);

function render(durationMs, externalPositionMs = 1242000) {
  return renderToStaticMarkup(createElement(components.PlayerTimelineBar, {
    durationMs, externalPositionMs, useExternalPosition: true, hudVisible: true,
    videoRef: { current: null }, onSeek() {}, formatTime: ms => String(ms),
  }));
}

test("unknown duration retains elapsed time and disables scrubbing", () => {
  for (const duration of [0, -1, NaN, Infinity]) {
    const html = render(duration);
    assert.match(html, />1242000</);
    assert.match(html, />--:--</);
    assert.match(html, /aria-disabled="true"/);
    assert.match(html, /width:0%/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  }
});

test("late duration restores progress at the actual position", () => {
  const html = render(1355000);
  assert.match(html, /aria-disabled="false"/);
  assert.match(html, /width:91\.66/);
  assert.match(html, />1355000</);
  assert.match(render(1355000, 1500000), /width:100%/);
});
