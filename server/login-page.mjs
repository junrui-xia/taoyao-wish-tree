/**
 * Self-contained login page apart from the deliberately public cinematic backdrop.
 * All interactive behavior remains inline so authentication is still independent of
 * the application bundle.
 */
export function renderLoginPage(nonce, returnTo = "/") {
  const safeNonce = String(nonce).replace(/[^A-Za-z0-9_-]/g, "");
  const returnCandidate = typeof returnTo === "string" ? returnTo : "/";
  const returnHasControlCharacters = Array.from(returnCandidate).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
  const safeReturnTo = returnCandidate.length <= 2048 && /^\/(?!\/)/.test(returnCandidate) && !returnCandidate.includes("\\") && !returnHasControlCharacters
    ? returnCandidate
    : "/";
  const serializedReturnTo = JSON.stringify(safeReturnTo)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#130f22">
  <title>桃夭愿境 · 登录</title>
  <link rel="preload" as="image" href="/visuals/taoyao-login-cinematic.webp" type="image/webp" fetchpriority="high">
  <style nonce="${safeNonce}">
    :root {
      --ink: #301a31;
      --rose: #b96f91;
      --rose-light: #f1d5e1;
      --gold: #d1b477;
      --paper: rgba(255, 249, 251, .76);
      --muted: #705a6e;
      font-family: "Noto Serif SC", "Songti SC", "STSong", "Microsoft YaHei", serif;
      color: var(--ink);
      background: #090713;
    }

    * { box-sizing: border-box; }
    html, body { width: 100%; min-height: 100%; margin: 0; }
    body { min-height: 100svh; overflow: hidden; }

    .scene {
      position: fixed;
      inset: 0;
      isolation: isolate;
      overflow: hidden;
      background: #090713;
    }

    .scene::before, .scene::after {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
    }

    .scene::before {
      z-index: 0;
      background: url("/visuals/taoyao-login-cinematic.webp") center center / cover no-repeat;
      transform: scale(1.012);
      transform-origin: center;
    }

    .scene::after {
      z-index: 1;
      background:
        radial-gradient(circle at 73% 18%, rgba(255, 241, 224, .10), transparent 28%),
        linear-gradient(90deg, rgba(7, 4, 17, .54) 0%, rgba(11, 7, 24, .24) 40%, rgba(8, 5, 19, .10) 70%, rgba(7, 4, 17, .32) 100%),
        linear-gradient(180deg, rgba(8, 5, 18, .04), rgba(8, 5, 18, .24));
    }

    #realm {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 2;
      pointer-events: none;
    }

    .moon {
      position: absolute;
      z-index: -1;
      top: 7.5%;
      right: 14%;
      width: clamp(92px, 11vw, 168px);
      aspect-ratio: 1;
      border-radius: 50%;
      background: radial-gradient(circle at 38% 34%, #fffdf4 0 9%, #fff2e4 40%, #eabeca 72%, rgba(235,181,204,.18) 73%);
      box-shadow: 0 0 38px rgba(255,226,238,.58), 0 0 110px rgba(255,181,218,.25);
      opacity: .78;
      animation: moon-breathe 7s ease-in-out infinite;
      display: none;
    }

    .mountains {
      position: absolute;
      inset: auto -8% -8% -8%;
      height: 52%;
      z-index: -1;
      opacity: .42;
      background:
        linear-gradient(148deg, transparent 0 42%, #211a33 42.3% 62%, transparent 62.3%) 0 100%/45% 100% no-repeat,
        linear-gradient(218deg, transparent 0 42%, #30233d 42.3% 65%, transparent 65.3%) 35% 100%/48% 82% no-repeat,
        linear-gradient(148deg, transparent 0 42%, #1c192e 42.3% 64%, transparent 64.3%) 92% 100%/58% 92% no-repeat;
      filter: blur(1px);
      display: none;
    }

    .mist {
      position: absolute;
      z-index: 3;
      left: -35%;
      width: 170%;
      height: 18%;
      border-radius: 50%;
      pointer-events: none;
      filter: blur(24px);
      background: linear-gradient(90deg, transparent, rgba(235,223,246,.12) 24%, rgba(255,239,247,.25) 51%, rgba(221,207,238,.11) 72%, transparent);
      animation: mist-drift 18s ease-in-out infinite alternate;
      will-change: transform;
    }
    .mist.one { bottom: 8%; opacity: .9; }
    .mist.two { bottom: 28%; opacity: .47; animation-delay: -9s; animation-duration: 25s; }

    .shell {
      position: relative;
      z-index: 5;
      display: grid;
      place-items: center;
      width: min(47%, 630px);
      min-height: 100svh;
      padding: clamp(24px, 5vw, 72px);
    }

    .brand {
      position: absolute;
      top: clamp(25px, 4.5vh, 54px);
      left: clamp(28px, 5vw, 76px);
      color: rgba(255,246,247,.88);
      letter-spacing: .32em;
      font-size: 14px;
      text-shadow: 0 2px 24px rgba(0,0,0,.58), 0 0 16px rgba(230,187,209,.16);
      user-select: none;
    }

    .brand::before {
      content: "✦";
      margin-right: .8em;
      color: var(--gold);
      font-size: 10px;
    }

    .card-wrap {
      width: min(100%, 420px);
      perspective: 1200px;
    }

    .card {
      position: relative;
      padding: 42px clamp(26px, 4vw, 45px) 30px;
      border: 1px solid rgba(255,255,255,.64);
      border-radius: 28px;
      background:
        linear-gradient(145deg, rgba(255,255,255,.84), rgba(255,244,249,.68)),
        var(--paper);
      box-shadow:
        0 34px 95px rgba(8,4,20,.47),
        0 0 46px rgba(224,156,190,.10),
        0 1px 0 rgba(255,255,255,.90) inset,
        0 0 0 1px rgba(209,180,119,.10) inset,
        0 0 0 7px rgba(255,255,255,.025);
      backdrop-filter: blur(24px) saturate(1.15);
      -webkit-backdrop-filter: blur(24px) saturate(1.15);
      color-scheme: light;
      overflow: hidden;
      animation: card-arrive .85s cubic-bezier(.2,.75,.2,1) both;
    }

    .card::before, .card::after {
      content: "";
      position: absolute;
      pointer-events: none;
    }
    .card::before {
      width: 230px;
      height: 150px;
      top: -96px;
      right: -70px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(255,222,237,.42), rgba(209,180,119,.10) 42%, transparent 72%);
      filter: blur(2px);
      transform: rotate(18deg);
    }
    .card::after {
      inset: 11px;
      border: 1px solid rgba(132,82,112,.08);
      border-radius: 19px;
    }

    .seal {
      position: relative;
      z-index: 1;
      display: grid;
      place-items: center;
      width: 45px;
      height: 45px;
      margin: 0 auto 16px;
      border-radius: 50% 45% 52% 44%;
      color: #fff9f5;
      background: linear-gradient(145deg, #b96f91, #815071);
      box-shadow: 0 9px 22px rgba(82,41,73,.24), 0 0 0 4px rgba(193,127,158,.09), 0 0 20px rgba(209,180,119,.08);
      font-size: 21px;
      transform: rotate(-7deg);
    }
    .seal span { transform: rotate(7deg); }

    h1 {
      position: relative;
      z-index: 1;
      margin: 0;
      text-align: center;
      font-weight: 500;
      font-size: clamp(30px, 3.4vw, 40px);
      letter-spacing: .22em;
      text-indent: .22em;
      color: #3b233a;
      text-shadow: 0 1px 0 rgba(255,255,255,.58);
    }

    .subtitle {
      position: relative;
      z-index: 1;
      margin: 10px 0 30px;
      color: var(--muted);
      text-align: center;
      font-size: 13px;
      letter-spacing: .12em;
    }

    .view { position: relative; z-index: 1; }
    .view[hidden] { display: none; }

    .field { margin: 0 0 17px; }
    label {
      display: block;
      margin: 0 0 8px 3px;
      color: #685064;
      font-size: 13px;
      letter-spacing: .1em;
    }

    .input-shell { position: relative; }
    .input-shell::after {
      content: "";
      position: absolute;
      left: 15px;
      right: 15px;
      bottom: 0;
      height: 1px;
      transform: scaleX(0);
      transition: transform .3s ease;
      background: linear-gradient(90deg, transparent, #b96f91, #d1b477, transparent);
    }
    .input-shell:focus-within::after { transform: scaleX(1); }

    input {
      width: 100%;
      height: 51px;
      border: 1px solid rgba(118,77,105,.18);
      border-radius: 13px 4px 13px 4px;
      outline: none;
      padding: 0 16px;
      color: #321d32;
      background: rgba(255,255,255,.58);
      box-shadow: 0 3px 14px rgba(73,36,65,.035) inset, 0 1px 0 rgba(255,255,255,.56);
      font: 15px/1.2 "Microsoft YaHei", sans-serif;
      transition: border-color .25s, box-shadow .25s, background .25s;
    }
    input::placeholder { color: #b8a5b2; }
    input:focus {
      border-color: rgba(177,105,143,.62);
      background: rgba(255,255,255,.88);
      box-shadow: 0 0 0 4px rgba(190,117,152,.11), 0 0 22px rgba(212,171,111,.07);
    }

    .error {
      min-height: 21px;
      margin: -2px 2px 9px;
      color: #aa345e;
      font: 12px/1.6 "Microsoft YaHei", sans-serif;
      text-align: center;
    }

    .submit {
      position: relative;
      width: 100%;
      height: 51px;
      border: 0;
      border-radius: 14px 4px 14px 4px;
      overflow: hidden;
      color: #fff;
      background: linear-gradient(105deg, #80506f, #ad688a 54%, #b69265);
      background-size: 210% 100%;
      box-shadow: 0 13px 30px rgba(75,34,69,.27), 0 1px 0 rgba(255,255,255,.22) inset;
      cursor: pointer;
      font: 500 15px/1 "Microsoft YaHei", sans-serif;
      letter-spacing: .22em;
      text-indent: .22em;
      transition: transform .2s, box-shadow .2s, filter .2s;
    }
    .submit::after {
      content: "";
      position: absolute;
      inset: 0;
      transform: translateX(-110%);
      background: linear-gradient(100deg, transparent 25%, rgba(255,255,255,.34), transparent 75%);
      transition: transform .65s ease;
    }
    .submit:hover { transform: translateY(-2px); box-shadow: 0 17px 34px rgba(75,34,69,.33), 0 1px 0 rgba(255,255,255,.22) inset; }
    .submit:hover::after { transform: translateX(110%); }
    .submit:active { transform: translateY(0); }
    .submit:disabled { cursor: wait; filter: grayscale(.2); opacity: .72; transform: none; }

    .switcher {
      position: relative;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 11px;
      margin-top: 24px;
      color: #99818f;
      font: 12px/1.4 "Microsoft YaHei", sans-serif;
    }
    .switcher::before, .switcher::after {
      content: "";
      flex: 1;
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(133,78,108,.20));
    }
    .switcher::after { transform: scaleX(-1); }
    .switcher button {
      border: 0;
      padding: 5px 2px;
      color: #ad4f78;
      background: transparent;
      cursor: pointer;
      font: inherit;
      text-decoration: underline;
      text-decoration-color: rgba(173,79,120,.28);
      text-underline-offset: 4px;
    }
    .switcher button:hover { color: #813454; }

    .submit:focus-visible, .switcher button:focus-visible, input:focus-visible {
      outline: 2px solid rgba(112,72,130,.72);
      outline-offset: 3px;
    }

    .footnote {
      position: absolute;
      z-index: 5;
      bottom: max(19px, env(safe-area-inset-bottom));
      left: 0;
      width: min(47%, 630px);
      text-align: center;
      color: rgba(255,242,247,.48);
      font-size: 11px;
      letter-spacing: .19em;
      pointer-events: none;
    }

    .scene::before,
    .scene::after,
    .shell,
    .footnote {
      transition: transform .9s cubic-bezier(.2,.7,.2,1), opacity .72s ease, filter .9s ease;
    }
    .scene.is-departing::before {
      transform: scale(1.045);
      filter: brightness(1.12) saturate(1.08);
    }
    .scene.is-departing::after { opacity: .34; }
    .scene.is-departing .shell,
    .scene.is-departing .footnote {
      opacity: 0;
      transform: translateX(-22px);
    }
    .scene.is-departing .mist { animation-duration: 1.2s; }
    .scene.is-departing #realm { opacity: 1; }

    @keyframes moon-breathe { 50% { opacity: .95; transform: scale(1.025); } }
    @keyframes mist-drift { from { transform: translate3d(-5%,0,0) scaleY(.86); } to { transform: translate3d(7%,2vh,0) scaleY(1.08); } }
    @keyframes card-arrive { from { opacity: 0; transform: translateY(18px) rotateX(3deg); } to { opacity: 1; transform: none; } }

    @media (max-width: 850px) {
      .scene::before { background-position: 64% center; }
      .scene::after {
        background:
          linear-gradient(180deg, rgba(8,5,18,.20), rgba(8,5,18,.49)),
          radial-gradient(circle at 50% 48%, rgba(11,7,21,.08), rgba(8,5,18,.38) 76%);
      }
      .shell { width: 100%; padding: 76px 18px 56px; }
      .card-wrap { width: min(100%, 390px); }
      .card {
        padding: 32px 25px 25px;
        background: linear-gradient(145deg, rgba(255,255,255,.89), rgba(255,244,249,.79));
        backdrop-filter: blur(18px) saturate(1.1);
        -webkit-backdrop-filter: blur(18px) saturate(1.1);
      }
      .brand { left: 50%; top: 25px; transform: translateX(-50%); white-space: nowrap; }
      .footnote { width: 100%; }
      #realm { opacity: .68; }
      input { font-size: 16px; }
    }

    @media (max-height: 690px) {
      body { overflow-y: auto; }
      .shell { padding-top: 67px; padding-bottom: 42px; }
      .card { padding-top: 26px; }
      .seal { width: 38px; height: 38px; margin-bottom: 10px; }
      .subtitle { margin-bottom: 20px; }
      .field { margin-bottom: 12px; }
      input, .submit { height: 46px; }
      .switcher { margin-top: 17px; }
      .footnote { display: none; }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation: none !important; scroll-behavior: auto !important; transition-duration: .01ms !important; }
    }
  </style>
</head>
<body>
  <main class="scene">
    <div class="moon" aria-hidden="true"></div>
    <div class="mountains" aria-hidden="true"></div>
    <canvas id="realm" aria-hidden="true"></canvas>
    <div class="mist one" aria-hidden="true"></div>
    <div class="mist two" aria-hidden="true"></div>

    <section class="shell" aria-label="桃夭愿境账号入口">
      <div class="brand">桃夭愿境</div>
      <div class="card-wrap">
        <div class="card">
          <div class="seal" aria-hidden="true"><span>愿</span></div>
          <h1 id="title">重入桃源</h1>
          <p class="subtitle" id="subtitle">一树桃花，一纸心愿</p>

          <form class="view" id="login-form" autocomplete="on" novalidate>
            <div class="field">
              <label for="login-username">账号</label>
              <div class="input-shell"><input id="login-username" name="username" autocomplete="username" minlength="3" maxlength="24" placeholder="请输入账号" required></div>
            </div>
            <div class="field">
              <label for="login-password">密码</label>
              <div class="input-shell"><input id="login-password" name="password" type="password" autocomplete="current-password" minlength="3" maxlength="128" placeholder="请输入密码" required></div>
            </div>
            <div class="error" id="login-error" role="alert" aria-live="polite"></div>
            <button class="submit" type="submit">步入愿境</button>
          </form>

          <form class="view" id="register-form" autocomplete="on" novalidate hidden>
            <div class="field">
              <label for="register-username">创建账号</label>
              <div class="input-shell"><input id="register-username" name="username" autocomplete="username" minlength="3" maxlength="24" placeholder="3—24 位字母、数字、横线或下划线" required></div>
            </div>
            <div class="field">
              <label for="register-password">设置密码</label>
              <div class="input-shell"><input id="register-password" name="password" type="password" autocomplete="new-password" minlength="6" maxlength="128" placeholder="至少 6 位" required></div>
            </div>
            <div class="field">
              <label for="register-confirm">确认密码</label>
              <div class="input-shell"><input id="register-confirm" name="confirm" type="password" autocomplete="new-password" minlength="6" maxlength="128" placeholder="请再次输入密码" required></div>
            </div>
            <div class="error" id="register-error" role="alert" aria-live="polite"></div>
            <button class="submit" type="submit">结下桃缘</button>
          </form>

          <div class="switcher">
            <span id="switch-copy">还没有账号？</span>
            <button id="switch-mode" type="button">创建账号</button>
          </div>
        </div>
      </div>
    </section>
    <div class="footnote">愿你所求皆如愿 · 所行皆坦途</div>
  </main>

  <script nonce="${safeNonce}">
    (() => {
      "use strict";

      const loginForm = document.getElementById("login-form");
      const registerForm = document.getElementById("register-form");
      const switchButton = document.getElementById("switch-mode");
      const switchCopy = document.getElementById("switch-copy");
      const title = document.getElementById("title");
      const subtitle = document.getElementById("subtitle");
      const returnTo = ${serializedReturnTo};
      let registering = false;

      function safeDestination(value) {
        try {
          const destination = new URL(typeof value === "string" ? value : returnTo, window.location.origin);
          if (destination.origin === window.location.origin) {
            return destination.pathname + destination.search + destination.hash;
          }
        } catch {}
        return returnTo;
      }

      function setMode(next) {
        registering = next;
        loginForm.hidden = next;
        registerForm.hidden = !next;
        title.textContent = next ? "结缘桃源" : "重入桃源";
        subtitle.textContent = next ? "以一方名字，珍藏每一份心愿" : "一树桃花，一纸心愿";
        switchCopy.textContent = next ? "已有账号？" : "还没有账号？";
        switchButton.textContent = next ? "返回登录" : "创建账号";
        document.getElementById(next ? "register-username" : "login-username").focus({ preventScroll: true });
      }

      switchButton.addEventListener("click", () => setMode(!registering));

      async function submit(form, endpoint, errorId) {
        const error = document.getElementById(errorId);
        const button = form.querySelector("button[type=submit]");
        const values = new FormData(form);
        const username = String(values.get("username") || "").trim();
        const password = String(values.get("password") || "");
        error.textContent = "";

        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/.test(username)) {
          error.textContent = "账号需为 3—24 位字母、数字、横线或下划线";
          return;
        }
        const minimumPasswordLength = endpoint === "/api/register" ? 6 : 3;
        if (password.length < minimumPasswordLength || password.length > 128) {
          error.textContent = "密码长度需为 " + minimumPasswordLength + "—128 位";
          return;
        }
        if (endpoint === "/api/register" && password !== String(values.get("confirm") || "")) {
          error.textContent = "两次输入的密码不一致";
          return;
        }

        button.disabled = true;
        const original = button.textContent;
        button.textContent = endpoint === "/api/register" ? "正在结缘…" : "正在开启…";
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ username, password, returnTo })
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            error.textContent = data.error || (response.status === 429 ? "尝试过于频繁，请稍后再试" : "未能完成，请稍后再试");
            return;
          }
          button.textContent = endpoint === "/api/register" ? "桃缘已结" : "愿境已启";
          document.querySelector(".scene")?.classList.add("is-departing");
          const departureDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 80 : 720;
          window.setTimeout(() => window.location.replace(safeDestination(data.redirect)), departureDelay);
        } catch {
          error.textContent = "暂时无法连接愿境，请稍后再试";
        } finally {
          if (!document.hidden) {
            window.setTimeout(() => {
              button.disabled = false;
              button.textContent = original;
            }, 500);
          }
        }
      }

      loginForm.addEventListener("submit", (event) => {
        event.preventDefault();
        submit(loginForm, "/api/login", "login-error");
      });
      registerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        submit(registerForm, "/api/register", "register-error");
      });

      const canvas = document.getElementById("realm");
      const ctx = canvas.getContext("2d", { alpha: true });
      const DRAW_PROCEDURAL_TREE = false;
      const treeLayer = DRAW_PROCEDURAL_TREE ? document.createElement("canvas") : null;
      const treeCtx = treeLayer?.getContext("2d", { alpha: true });
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      const MAX_CANVAS_PIXELS = 3000000;
      const MOBILE_DPR_CAP = 1.35;
      const FRAME_INTERVAL = 32;
      let width = 0;
      let height = 0;
      let dpr = 1;
      let raf = 0;
      let last = 0;
      let petals = [];
      let lights = [];

      if (!ctx || (DRAW_PROCEDURAL_TREE && !treeCtx)) return;

      function hash(seed) {
        const value = Math.sin(seed * 78.233 + 12.9898) * 43758.5453;
        return value - Math.floor(value);
      }

      function viewportDpr(nextWidth, nextHeight) {
        const cap = nextWidth <= 850 ? MOBILE_DPR_CAP : 2;
        const pixelBudget = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, nextWidth * nextHeight));
        return Math.min(window.devicePixelRatio || 1, cap, pixelBudget);
      }

      function inputIsFocused() {
        return document.activeElement?.tagName === "INPUT";
      }

      function resize(force) {
        const nextWidth = Math.max(1, window.innerWidth);
        const nextHeight = Math.max(1, window.innerHeight);
        const widthChanged = Math.abs(nextWidth - width) > 1;
        const heightChanged = Math.abs(nextHeight - height) > 1;
        if (!force && !widthChanged && !heightChanged) return;
        if (!force && !widthChanged && inputIsFocused()) return;

        width = nextWidth;
        height = nextHeight;
        dpr = viewportDpr(width, height);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = width + "px";
        canvas.style.height = height + "px";
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (DRAW_PROCEDURAL_TREE) {
          treeLayer.width = canvas.width;
          treeLayer.height = canvas.height;
          treeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        const count = Math.max(36, Math.min(105, Math.round(width * height / 14500)));
        petals = Array.from({ length: count }, (_, index) => ({
          x: hash(index + 1) * width,
          y: hash(index + 31) * height,
          size: 2.2 + hash(index + 71) * 4.4,
          speed: 8 + hash(index + 91) * 18,
          sway: 15 + hash(index + 121) * 40,
          phase: hash(index + 151) * Math.PI * 2,
          spin: hash(index + 181) * Math.PI * 2,
          opacity: .24 + hash(index + 211) * .54
        }));
        lights = Array.from({ length: Math.max(8, Math.round(width / 150)) }, (_, index) => ({
          x: width * (.48 + hash(index + 250) * .5),
          y: height * (.12 + hash(index + 280) * .68),
          r: 1 + hash(index + 310) * 2,
          phase: hash(index + 340) * Math.PI * 2
        }));
        if (DRAW_PROCEDURAL_TREE) drawTreeCache();
        const frameTime = motion.matches ? 0 : performance.now();
        renderFrame(frameTime);
        last = frameTime;
        ensureAnimation();
      }

      function blossom(target, x, y, size, rotation, alpha) {
        target.save();
        target.translate(x, y);
        target.rotate(rotation);
        target.globalAlpha = alpha;
        target.shadowColor = "rgba(255,139,190,.7)";
        target.shadowBlur = size * 1.8;
        const gradient = target.createRadialGradient(0, -size * .25, 0, 0, -size * .25, size);
        gradient.addColorStop(0, "#fff8fb");
        gradient.addColorStop(.42, "#ffc2d9");
        gradient.addColorStop(1, "rgba(219,91,145,.6)");
        target.fillStyle = gradient;
        for (let petal = 0; petal < 5; petal += 1) {
          target.rotate(Math.PI * 2 / 5);
          target.beginPath();
          target.moveTo(0, 0);
          target.bezierCurveTo(-size * .72, -size * .28, -size * .56, -size * 1.14, 0, -size * 1.26);
          target.bezierCurveTo(size * .56, -size * 1.14, size * .72, -size * .28, 0, 0);
          target.fill();
        }
        target.shadowBlur = 0;
        target.fillStyle = "#f5cf7c";
        target.beginPath();
        target.arc(0, 0, Math.max(1, size * .16), 0, Math.PI * 2);
        target.fill();
        target.restore();
      }

      function drawBranch(target, length, thickness, depth, seed) {
        const restingSway = Math.sin(seed * 1.71) * (.003 + (8 - depth) * .0018);
        target.rotate(restingSway);
        const bend = (hash(seed + 2) - .5) * length * .24;
        const branchGradient = target.createLinearGradient(0, 0, bend, -length);
        branchGradient.addColorStop(0, depth > 5 ? "#3d2230" : "#593044");
        branchGradient.addColorStop(1, "#75415b");
        target.strokeStyle = branchGradient;
        target.lineWidth = thickness;
        target.lineCap = "round";
        target.beginPath();
        target.moveTo(0, 3);
        target.bezierCurveTo(bend * .15, -length * .34, bend * 1.2, -length * .68, bend, -length);
        target.stroke();

        target.translate(bend, -length);
        if (depth <= 2) {
          const flowerCount = depth === 0 ? 2 : 1;
          for (let index = 0; index < flowerCount; index += 1) {
            const size = 3.2 + hash(seed + index * 9) * 4.3;
            blossom(
              target,
              (hash(seed + index * 13) - .5) * 12,
              (hash(seed + index * 17) - .5) * 10,
              size,
              hash(seed + index * 21) * 6.28,
              .65 + hash(seed + index * 29) * .32
            );
          }
        }
        if (depth === 0) return;

        const split = depth > 6 ? .48 : .58;
        target.save();
        target.rotate(-split - hash(seed + 4) * .22);
        drawBranch(target, length * (.70 + hash(seed + 8) * .06), thickness * .69, depth - 1, seed * 2 + 1);
        target.restore();

        target.save();
        target.rotate(split + hash(seed + 12) * .22);
        drawBranch(target, length * (.68 + hash(seed + 16) * .08), thickness * .67, depth - 1, seed * 2 + 2);
        target.restore();

        if (depth === 5 || (depth === 3 && hash(seed + 20) > .58)) {
          target.save();
          target.rotate((hash(seed + 24) - .5) * .34);
          drawBranch(target, length * .56, thickness * .58, depth - 2, seed * 3 + 7);
          target.restore();
        }
      }

      function drawTreeCache() {
        const compact = width <= 850;
        const treeX = compact ? width * .72 : width * .77;
        const treeY = height * 1.04;
        const scale = Math.min(compact ? width / 540 : width / 1250, height / 850);

        treeCtx.clearRect(0, 0, width, height);
        treeCtx.save();
        treeCtx.translate(treeX, treeY);
        treeCtx.scale(Math.max(.72, scale), Math.max(.72, scale));
        treeCtx.rotate(-.12);
        treeCtx.shadowColor = "rgba(24,7,24,.38)";
        treeCtx.shadowBlur = 13;
        drawBranch(treeCtx, 205, 29, 8, 4);
        treeCtx.restore();

        treeCtx.save();
        treeCtx.translate(treeX - 13 * scale, treeY - 132 * scale);
        treeCtx.scale(Math.max(.72, scale), Math.max(.72, scale));
        treeCtx.rotate(-1.04);
        drawBranch(treeCtx, 133, 13, 6, 97);
        treeCtx.restore();
      }

      function drawPetal(petal, time) {
        const seconds = time / 1000;
        const y = (petal.y + seconds * petal.speed) % (height + 40) - 20;
        const x = petal.x + Math.sin(seconds * .54 + petal.phase) * petal.sway + y * .035;
        ctx.save();
        ctx.translate((x % (width + 30)) - 15, y);
        ctx.rotate(petal.spin + seconds * .35);
        ctx.scale(1, .62);
        ctx.globalAlpha = petal.opacity;
        ctx.beginPath();
        ctx.moveTo(0, -petal.size);
        ctx.bezierCurveTo(petal.size, -petal.size * .6, petal.size * .85, petal.size * .62, 0, petal.size);
        ctx.bezierCurveTo(-petal.size * .85, petal.size * .62, -petal.size, -petal.size * .6, 0, -petal.size);
        ctx.fill();
        ctx.restore();
      }

      function renderFrame(time) {
        ctx.clearRect(0, 0, width, height);
        if (DRAW_PROCEDURAL_TREE) {
          ctx.save();
          ctx.translate(motion.matches ? 0 : Math.sin(time * .00033) * 1.4, 0);
          ctx.drawImage(treeLayer, 0, 0, width, height);
          ctx.restore();
        }
        ctx.fillStyle = "#ffc1d8";
        petals.forEach((petal) => drawPetal(petal, motion.matches ? 0 : time));
        ctx.fillStyle = "#ffe6ad";
        ctx.shadowColor = "#ffd79b";
        ctx.shadowBlur = 9;
        lights.forEach((light) => {
          const glow = .25 + (Math.sin(time * .0015 + light.phase) + 1) * .22;
          ctx.globalAlpha = motion.matches ? .35 : glow;
          ctx.beginPath();
          ctx.arc(light.x, light.y + Math.sin(time * .0004 + light.phase) * 9, light.r, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
      }

      function stopAnimation() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      }

      function ensureAnimation() {
        if (!raf && !document.hidden && !motion.matches) {
          raf = requestAnimationFrame(animationFrame);
        }
      }

      function animationFrame(time) {
        raf = 0;
        if (document.hidden || motion.matches) return;
        if (time - last >= FRAME_INTERVAL) {
          last = time;
          renderFrame(time);
        }
        ensureAnimation();
      }

      function syncMotion() {
        stopAnimation();
        const frameTime = motion.matches ? 0 : performance.now();
        renderFrame(frameTime);
        last = frameTime;
        ensureAnimation();
      }

      let resizeTimer = 0;
      function scheduleResize(delay) {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => resize(false), delay || 120);
      }

      window.addEventListener("resize", () => scheduleResize(120), { passive: true });
      document.addEventListener("focusout", () => scheduleResize(180), true);
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) stopAnimation();
        else syncMotion();
      });
      motion.addEventListener?.("change", syncMotion);
      resize(true);
    })();
  </script>
</body>
</html>`;
}
