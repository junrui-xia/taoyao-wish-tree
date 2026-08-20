import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function renderHomePage() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("production SSR renders the peach-blossom wish experience", async () => {
  const response = await renderHomePage();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();

  assert.match(html, /<html[^>]*\blang=["']zh-CN["']/i);
  assert.match(html, /<title>\s*桃夭愿境\s*<\/title>/i);
  assert.match(html, /<main[^>]*\bclass=["'][^"']*wish-tree-experience/i);
  assert.match(html, /id=["']wish-tree-title["'][^>]*>把心愿，交给春风</i);
  assert.match(html, /<button[^>]*\bclass=["'][^"']*wish-trigger[^"']*["'][^>]*>/i);
  assert.match(html, /许下心愿/);
  assert.match(html, /<canvas[^>]*\bclass=["'][^"']*peach-tree-canvas/i);
  assert.match(html, /class=["'][^"']*wish-community-panel/i);
  assert.match(html, /打开万愿花册/);
  assert.match(html, /正从共享桃树取回心愿/);
  assert.match(html, /<form[^>]*\baction=["']\/api\/logout["']/i);

  assert.doesNotMatch(
    html,
    /Your site is taking shape|Building your site|react-loading-skeleton|codex-preview/i,
  );
});

test("wish experience source retains the complete wish-flow landmarks", async () => {
  const source = await readFile(
    new URL("../app/components/WishTreeExperience.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /^"use client";/);
  assert.match(source, /说出你的愿望/);
  assert.match(source, /确认心愿/);
  assert.match(source, /心愿已化作信笺，正穿过桃花飞向枝头。/);
  assert.match(source, /所有设备都能看到这朵花。/);
  assert.match(source, /className="wish-letter wish-letter--flying"/);
  assert.match(source, /\/api\/wishes\/canopy/);
  assert.match(source, /method: "DELETE"/);
  assert.match(source, /LEGACY_MIGRATION_KEY/);
  assert.match(source, /万愿花册/);
  assert.match(source, /role="dialog"/);
});
