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
  assert.match(html, /三大心愿归宿圣物/);
  assert.match(html, /万愿灵花/);
  assert.match(html, /同心古鉴/);
  assert.match(html, /悬月琉璃盏/);
  assert.match(html, /同心祈愿谱/);
  assert.match(html, /长明仙录/);
  assert.match(html, /正从共享桃树取回心愿/);
  assert.match(html, /<form[^>]*\baction=["']\/api\/logout["']/i);
  assert.doesNotMatch(html, /wish-admin-visitor-badge|累计访客/i);

  assert.doesNotMatch(
    html,
    /Your site is taking shape|Building your site|react-loading-skeleton|codex-preview/i,
  );
});

test("wish experience source retains the complete wish-flow landmarks", async () => {
  const [source, ceremonySource, ceremonyPlanSource] = await Promise.all([
    readFile(
      new URL("../app/components/WishTreeExperience.tsx", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("../app/components/WishCeremonyAnimation.tsx", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("../app/lib/wish-ceremony.ts", import.meta.url),
      "utf8",
    ),
  ]);

  assert.match(source, /^"use client";/);
  assert.match(source, /说出你的愿望/);
  assert.match(source, /确认心愿/);
  assert.match(ceremonyPlanSource, /心愿已化作信笺，正穿过桃花飞向枝头。/);
  assert.match(source, /所有设备的共享桃树上开花/);
  assert.match(ceremonySource, /className="wish-letter wish-letter--flying"/);
  assert.match(ceremonySource, /RedKnotCeremony/);
  assert.match(ceremonySource, /LanternCeremony/);
  assert.match(ceremonySource, /wish-ceremony-red-weave/);
  assert.match(ceremonySource, /wish-ceremony-fireflies/);
  assert.match(source, /previewWish=/);
  assert.match(source, /\/api\/wishes\/canopy/);
  assert.match(source, /method: "DELETE"/);
  assert.match(source, /LEGACY_MIGRATION_KEY/);
  assert.match(source, /万愿花册/);
  assert.match(source, /结伴同心/);
  assert.match(source, /春风信箱/);
  assert.match(source, /微光桃花/);
  assert.match(source, /金辉心愿/);
  assert.match(source, /祈福红绳/);
  assert.match(source, /长明仙灯/);
  assert.match(source, /onTreeWishEvents/);
  assert.match(source, /onSceneGeometry/);
  assert.match(source, /赠予春风/);
  assert.match(source, /寄一缕回响/);
  assert.match(source, /下载 2 倍高清分享图/);
  assert.match(source, /api[/]echoes/);
  assert.match(source, /api[/]together/);
  assert.match(source, /role="dialog"/);
});

test("administrator visitor tally is identity-gated and viewport-safe", async () => {
  const [source, styles] = await Promise.all([
    readFile(
      new URL("../app/components/WishTreeExperience.tsx", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(
    source,
    /function isPrimaryVisitorAdmin[\s\S]*user\.role === "admin"[\s\S]*user\.username\.toLowerCase\(\) === "admin"/,
  );
  assert.match(
    source,
    /if \(isPrimaryVisitorAdmin\(currentUser\)\) \{[\s\S]{0,1200}requestJson<\{ uniqueVisitors: number \}>\("\/api\/admin\/visitor-stats"/,
  );
  assert.match(
    source,
    /isPrimaryVisitorAdmin\(user\) \? <div className="wish-admin-private-tools">[\s\S]{0,400}uniqueVisitors !== null/,
  );
  assert.match(
    source,
    /className="wish-admin-visitor-badge"[\s\S]{0,240}aria-label=\{`累计访客 \$\{uniqueVisitors\.toLocaleString\("zh-CN"\)\} 人`\}/,
  );
  assert.match(
    styles,
    /\.wish-admin-visitor-badge\s*\{[\s\S]*position:\s*absolute;[\s\S]*max-width:\s*min\(210px,\s*calc\(100vw - 24px\)\);[\s\S]*pointer-events:\s*none;/,
  );
  assert.match(
    styles,
    /@media \(max-width: 760px\)[\s\S]*\.wish-admin-visitor-badge/,
  );
  assert.match(
    styles,
    /@media \(max-width: 390px\) and \(max-height: 680px\)[\s\S]*\.wish-admin-visitor-badge/,
  );
  assert.match(
    styles,
    /@media \(min-width: 761px\) and \(orientation: landscape\) and \(max-height: 700px\)[\s\S]*\.wish-admin-visitor-badge/,
  );
});

test("wish opening themes and admin cleanup controls remain type-routed", async () => {
  const [source, canvasSource, transitionSource, cleanupSource, styles] = await Promise.all([
    readFile(new URL("../app/components/WishTreeExperience.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/PeachTreeCanvas.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/WishOpenTransition.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/AdminWishCleanupDialog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(source, /externalWishOpenTransition/);
  assert.match(canvasSource, /if \(externalWishOpenTransitionRef\.current && match\.kind !== "golden"\) \{[\s\S]{0,180}onWishSelectRef\.current/);
  assert.match(canvasSource, /GOLDEN_SELECTION_MORPH_MS = SELECTION_MORPH_MS \+ 500/);
  assert.match(canvasSource, /rawElapsed \* \(SELECTION_MORPH_MS \/ morphDuration\)/);
  assert.match(canvasSource, /selectionMorph = createSelectionMorph\(match, now\);[\s\S]{0,180}onWishSelectRef\.current[\s\S]{0,180}startAnimation\(\)/);
  assert.match(source, /const kind = blossoms\.find\(\(wish\) => wish\.id === wishId\)\?\.kind \?\? "blossom"/);
  assert.match(source, /<WishOpenTransition[\s\S]{0,420}completeWishOpenTransition/);
  assert.match(transitionSource, /BlossomOpenTransition/);
  assert.match(transitionSource, /GoldenOpenTransition/);
  assert.match(transitionSource, /RedKnotOpenTransition/);
  assert.match(transitionSource, /LanternOpenTransition/);

  for (const themeClass of [
    "wish-modal--blossom",
    "wish-modal--golden",
    "wish-modal--redstring",
    "wish-modal--lantern",
  ]) {
    assert.match(source, new RegExp(themeClass));
    assert.match(styles, new RegExp(`\\.${themeClass.replaceAll("-", "\\-")}`));
  }
  assert.match(styles, /rgba\(232, 121, 154, \.3\)/);
  assert.match(styles, /wish-modal-red-scroll-in/);
  assert.match(styles, /wish-modal-candle-glow/);
  assert.match(styles, /wish-modal-gold-border/);
  assert.match(styles, /wish-open-golden-ring 1\.08s \.16s/);
  assert.match(styles, /wish-open-gold-scatter 1\.12s calc\(\.2s \+ var\(--wish-open-delay\)\)/);

  assert.match(source, /isPrimaryVisitorAdmin\(user\) && isAdminCleanupOpen \? <AdminWishCleanupDialog/);
  assert.match(source, /requestJson<\{ deleted\?: unknown \}>\("\/api\/admin\/wishes"/);
  assert.match(source, /删除这条心愿/);
  assert.match(source, /批量管理该账号的心愿/);
  assert.match(cleanupSource, /ADMIN_WISH_CLEANUP_KINDS\.map/);
  assert.match(cleanupSource, /checked=\{kind === null\}/);
  assert.match(cleanupSource, /再次确认/);
});
