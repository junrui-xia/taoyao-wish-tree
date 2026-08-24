import assert from "node:assert/strict";
import { createHmac, randomUUID, scrypt as scryptCallback } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

const scryptAsync = promisify(scryptCallback);
const gatewayPath = path.resolve("server", "gateway.mjs");
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_SECRET = "integration-test-session-secret-is-over-32-bytes";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

async function passwordRecord(username, password, role = "user", authVersion = 1) {
  const salt = Buffer.from(`integration-test-salt-${username.padEnd(16, "x")}`).subarray(0, 24);
  const hash = await scryptAsync(password, salt, 64, SCRYPT_OPTIONS);
  return {
    username,
    usernameKey: username.toLowerCase(),
    role,
    authVersion,
    password: {
      algorithm: "scrypt",
      salt: salt.toString("base64"),
      hash: hash.toString("base64"),
      keyLength: 64,
      N: 16_384,
      r: 8,
      p: 1
    },
    createdAt: "2026-08-01T00:00:00.000Z"
  };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function sessionCookie(response) {
  const header = response.headers.get("set-cookie");
  assert.ok(header, "login response should set a session cookie");
  return header.split(";", 1)[0];
}

function setCookieHeaders(response) {
  if (typeof response.headers.getSetCookie === "function") return response.headers.getSetCookie();
  const header = response.headers.get("set-cookie");
  return header ? [header] : [];
}

function namedSetCookie(response, name) {
  return setCookieHeaders(response).find((header) => header.startsWith(`${name}=`)) || null;
}

function signedSessionCookie(sub, authVersion) {
  const now = Math.floor(Date.now() / 1000);
  const payloadValue = { sub, iat: now, exp: now + SESSION_TTL_SECONDS };
  if (authVersion !== undefined) payloadValue.ver = authVersion;
  const payload = Buffer.from(JSON.stringify(payloadValue), "utf8").toString("base64url");
  const unsigned = `v1.${payload}`;
  const signature = createHmac("sha256", SESSION_SECRET).update(unsigned).digest("base64url");
  return `taoyao_session=${unsigned}.${signature}`;
}

async function waitForGateway(origin, child, output) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`gateway exited early (${child.exitCode})\n${output()}`);
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.status === 200) return;
    } catch {
      // The child may still be starting and deriving built-in password hashes.
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`gateway did not become healthy\n${output()}`);
}

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000))
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function waitForChildExit(child, output) {
  const result = await Promise.race([
    new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`gateway did not exit\n${output()}`)), 10_000))
  ]);
  return result;
}

async function spawnGateway({ directory, usersFile, extraEnvironment = {}, waitUntilHealthy = true }) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const environment = {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    UPSTREAM: "http://127.0.0.1:9",
    PUBLIC_ORIGIN: origin,
    SESSION_SECRET,
    USERS_FILE: usersFile,
    WISHES_DB: path.join(directory, "wishes.sqlite"),
    WISHES_FILE: path.join(directory, "wishes.json"),
    ...extraEnvironment
  };
  if (extraEnvironment.ADMIN_BOOTSTRAP_PASSWORD === undefined) {
    delete environment.ADMIN_BOOTSTRAP_PASSWORD;
  }
  let logs = "";
  const child = spawn(process.execPath, [gatewayPath], {
    cwd: process.cwd(),
    env: environment,
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => { logs += chunk.toString(); });
  child.stderr.on("data", (chunk) => { logs += chunk.toString(); });
  if (waitUntilHealthy) await waitForGateway(origin, child, () => logs);
  return { child, origin, environment, logs: () => logs };
}

test("administrator bootstrap is explicit, strong, and fail closed", async (t) => {
  await t.test("a missing administrator and missing bootstrap secret do not create the account file", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-admin-missing-"));
    const usersFile = path.join(directory, "users.json");
    const gateway = await spawnGateway({ directory, usersFile, waitUntilHealthy: false });
    try {
      const exit = await waitForChildExit(gateway.child, gateway.logs);
      assert.notEqual(exit.code, 0);
      await assert.rejects(fs.access(usersFile), { code: "ENOENT" });
      assert.match(gateway.logs(), /ADMIN_BOOTSTRAP_PASSWORD/);
    } finally {
      await stopChild(gateway.child);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  await t.test("weak bootstrap values fail before users.json is written", async () => {
    const weakValues = [
      "x".repeat(31),
      `${"x".repeat(32)}\n`,
      "x".repeat(129),
      ["l", "yk"].join("")
    ];
    for (const bootstrapPassword of weakValues) {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-admin-weak-"));
      const usersFile = path.join(directory, "users.json");
      const gateway = await spawnGateway({
        directory,
        usersFile,
        extraEnvironment: { ADMIN_BOOTSTRAP_PASSWORD: bootstrapPassword },
        waitUntilHealthy: false
      });
      try {
        const exit = await waitForChildExit(gateway.child, gateway.logs);
        assert.notEqual(exit.code, 0);
        await assert.rejects(fs.access(usersFile), { code: "ENOENT" });
        assert.doesNotMatch(gateway.logs(), new RegExp(bootstrapPassword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      } finally {
        await stopChild(gateway.child);
        await fs.rm(directory, { recursive: true, force: true });
      }
    }
  });

  await t.test("a strong one-time bootstrap creates only admin and is not needed again", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-admin-strong-"));
    const usersFile = path.join(directory, "users.json");
    const bootstrapPassword = "春".repeat(11);
    let gateway = await spawnGateway({
      directory,
      usersFile,
      extraEnvironment: { ADMIN_BOOTSTRAP_PASSWORD: bootstrapPassword }
    });
    try {
      const state = JSON.parse(await fs.readFile(usersFile, "utf8"));
      assert.equal(state.users.length, 1, "ordinary legacy usernames must not be auto-created");
      assert.deepEqual(
        { username: state.users[0].username, usernameKey: state.users[0].usernameKey, role: state.users[0].role, authVersion: state.users[0].authVersion },
        { username: "admin", usernameKey: "admin", role: "admin", authVersion: 1 }
      );
      assert.doesNotMatch(gateway.logs(), new RegExp(bootstrapPassword));
      const loginResponse = await fetch(`${gateway.origin}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: gateway.origin },
        body: JSON.stringify({ username: "admin", password: bootstrapPassword })
      });
      assert.equal(loginResponse.status, 200);
      const usersAfterBootstrap = await fs.readFile(usersFile, "utf8");
      await stopChild(gateway.child);
      gateway = await spawnGateway({ directory, usersFile });
      assert.equal(await fs.readFile(usersFile, "utf8"), usersAfterBootstrap);
    } finally {
      await stopChild(gateway.child);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  await t.test("an existing non-admin admin record blocks startup without mutation", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-admin-role-"));
    const usersFile = path.join(directory, "users.json");
    const existingAdmin = await passwordRecord("admin", "preserved-non-admin-password", "user", 12);
    const originalText = `${JSON.stringify({ version: 1, users: [existingAdmin] }, null, 2)}\n`;
    await fs.writeFile(usersFile, originalText);
    const gateway = await spawnGateway({
      directory,
      usersFile,
      extraEnvironment: { ADMIN_BOOTSTRAP_PASSWORD: "强".repeat(32) },
      waitUntilHealthy: false
    });
    try {
      const exit = await waitForChildExit(gateway.child, gateway.logs);
      assert.notEqual(exit.code, 0);
      assert.match(gateway.logs(), /不是管理员/);
      assert.equal(await fs.readFile(usersFile, "utf8"), originalText);
    } finally {
      await stopChild(gateway.child);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

test("anonymous browser visitors are counted privately, exactly once, and survive restarts", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-visitors-"));
  const usersFile = path.join(directory, "users.json");
  const wishesDatabase = path.join(directory, "wishes.sqlite");
  const credentials = {
    admin: "visitor-stats-admin-password",
    viewer: "visitor-stats-viewer-password",
    auditor: "visitor-stats-auditor-password"
  };
  const users = [
    await passwordRecord("admin", credentials.admin, "admin", 3),
    await passwordRecord("viewer", credentials.viewer, "user", 2),
    await passwordRecord("auditor", credentials.auditor, "admin", 4)
  ];
  await fs.writeFile(usersFile, `${JSON.stringify({ version: 1, users }, null, 2)}\n`);

  const upstreamRequests = [];
  const upstream = http.createServer((req, res) => {
    upstreamRequests.push({ url: req.url, cookie: String(req.headers.cookie || "") });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>upstream</title>");
  });
  const upstreamPort = await listen(upstream);
  const extraEnvironment = {
    UPSTREAM: `http://127.0.0.1:${upstreamPort}`,
    COOKIE_SECURE: "true"
  };
  const navigationHeaders = {
    Accept: "text/html,application/xhtml+xml",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate"
  };

  let gateway;
  const login = async (username) => {
    const response = await fetch(`${gateway.origin}/api/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json", Origin: gateway.origin },
      body: JSON.stringify({ username, password: credentials[username] })
    });
    assert.equal(response.status, 200);
    return sessionCookie(response);
  };
  const visitorStats = async (cookie) => {
    const response = await fetch(`${gateway.origin}/api/admin/visitor-stats`, {
      redirect: "manual",
      headers: cookie ? { Cookie: cookie } : {}
    });
    return { response, body: await response.json() };
  };
  const cookiePair = (setCookie) => setCookie.split(";", 1)[0];
  const visitorToken = (pair) => pair.slice(pair.indexOf("=") + 1);
  const expectedVisitorHash = (pair) => createHmac("sha256", SESSION_SECRET)
    .update(Buffer.from("taoyao.site-visitor.v1\0", "utf8"))
    .update(Buffer.from(visitorToken(pair), "base64url"))
    .digest("hex")
    .toUpperCase();

  try {
    gateway = await spawnGateway({ directory, usersFile, extraEnvironment });

    const unauthenticatedStats = await visitorStats();
    assert.equal(unauthenticatedStats.response.status, 401);
    assert.equal(Object.hasOwn(unauthenticatedStats.body, "uniqueVisitors"), false);

    const firstNavigation = await fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: navigationHeaders
    });
    assert.equal(firstNavigation.status, 303);
    assert.equal(firstNavigation.headers.get("location"), "/login");
    const firstVisitorSetCookie = namedSetCookie(firstNavigation, "taoyao_visitor");
    assert.ok(firstVisitorSetCookie);
    assert.match(firstVisitorSetCookie, /; Path=\//i);
    assert.match(firstVisitorSetCookie, /; HttpOnly(?:;|$)/i);
    assert.match(firstVisitorSetCookie, /; SameSite=Lax(?:;|$)/i);
    assert.match(firstVisitorSetCookie, /; Secure(?:;|$)/i);
    const maxAge = Number(/; Max-Age=(\d+)/i.exec(firstVisitorSetCookie)?.[1]);
    assert.ok(maxAge >= 365 * 24 * 60 * 60, "visitor identifier should be long lived");
    const firstVisitorCookie = cookiePair(firstVisitorSetCookie);
    assert.match(visitorToken(firstVisitorCookie), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(visitorToken(firstVisitorCookie), "base64url").byteLength, 32);

    const loginPageSameBrowser = await fetch(`${gateway.origin}/login`, {
      redirect: "manual",
      headers: { ...navigationHeaders, Cookie: firstVisitorCookie }
    });
    assert.equal(loginPageSameBrowser.status, 200);
    assert.equal(namedSetCookie(loginPageSameBrowser, "taoyao_visitor"), null);

    const adminSession = await login("admin");
    const viewerSession = await login("viewer");
    const auditorSession = await login("auditor");
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 1 });

    const repeatedNavigations = await Promise.all(Array.from({ length: 16 }, () => fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: { ...navigationHeaders, Cookie: firstVisitorCookie }
    })));
    assert.ok(repeatedNavigations.every((response) => response.status === 303));
    assert.ok(repeatedNavigations.every((response) => namedSetCookie(response, "taoyao_visitor") === null));
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 1 });

    const concurrentVisitorCookie = `taoyao_visitor=${Buffer.alloc(32, 0xa7).toString("base64url")}`;
    const concurrentFirstVisits = await Promise.all(Array.from({ length: 20 }, () => fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: { ...navigationHeaders, Cookie: concurrentVisitorCookie }
    })));
    assert.ok(concurrentFirstVisits.every((response) => response.status === 303));
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 2 });

    for (const pathname of ["/healthz", "/api/me", "/visuals/taoyao-login-cinematic.webp", "/visuals/taoyao-main-cinematic.webp"]) {
      const response = await fetch(`${gateway.origin}${pathname}`, {
        redirect: "manual",
        headers: navigationHeaders
      });
      assert.equal(namedSetCookie(response, "taoyao_visitor"), null, `${pathname} must not count as an HTML navigation`);
    }
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 2 });

    const ordinaryStats = await visitorStats(viewerSession);
    assert.equal(ordinaryStats.response.status, 403);
    assert.equal(Object.hasOwn(ordinaryStats.body, "uniqueVisitors"), false);
    const secondaryAdminStats = await visitorStats(auditorSession);
    assert.equal(secondaryAdminStats.response.status, 403);
    assert.equal(Object.hasOwn(secondaryAdminStats.body, "uniqueVisitors"), false);

    const authenticatedHome = await fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: { ...navigationHeaders, Cookie: `${viewerSession}; theme=jade` }
    });
    assert.equal(authenticatedHome.status, 200);
    const homeVisitorSetCookie = namedSetCookie(authenticatedHome, "taoyao_visitor");
    assert.ok(homeVisitorSetCookie);
    const homeVisitorCookie = cookiePair(homeVisitorSetCookie);
    assert.equal(upstreamRequests.at(-1).cookie.includes("theme=jade"), true);
    assert.equal(upstreamRequests.at(-1).cookie.includes("taoyao_session"), false);
    assert.equal(upstreamRequests.at(-1).cookie.includes("taoyao_visitor"), false);
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 3 });

    const authenticatedRepeat = await fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: {
        ...navigationHeaders,
        Cookie: `${viewerSession}; ${homeVisitorCookie}; theme=jade`
      }
    });
    assert.equal(authenticatedRepeat.status, 200);
    assert.equal(namedSetCookie(authenticatedRepeat, "taoyao_visitor"), null);
    assert.equal(upstreamRequests.at(-1).cookie.includes("theme=jade"), true);
    assert.equal(upstreamRequests.at(-1).cookie.includes("taoyao_session"), false);
    assert.equal(upstreamRequests.at(-1).cookie.includes("taoyao_visitor"), false);
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 3 });

    const invalidVisitorNavigation = await fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: {
        ...navigationHeaders,
        Cookie: `${viewerSession}; taoyao_visitor=invalid; theme=jade`
      }
    });
    assert.equal(invalidVisitorNavigation.status, 200);
    const replacementVisitorSetCookie = namedSetCookie(invalidVisitorNavigation, "taoyao_visitor");
    assert.ok(replacementVisitorSetCookie);
    const replacementVisitorCookie = cookiePair(replacementVisitorSetCookie);
    assert.notEqual(replacementVisitorCookie, "taoyao_visitor=invalid");
    assert.equal(upstreamRequests.at(-1).cookie.includes("taoyao_visitor"), false);
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 4 });

    const logout = await fetch(`${gateway.origin}/api/logout`, {
      method: "POST",
      redirect: "manual",
      headers: { Origin: gateway.origin, Cookie: `${viewerSession}; ${homeVisitorCookie}` }
    });
    assert.equal(logout.status, 303);
    const logoutCookies = setCookieHeaders(logout);
    assert.ok(logoutCookies.some((header) => header.startsWith("taoyao_session=") && /Max-Age=0/i.test(header)));
    assert.equal(logoutCookies.some((header) => header.startsWith("taoyao_visitor=")), false);

    const storage = new DatabaseSync(wishesDatabase, { readOnly: true });
    try {
      const tableInfo = storage.prepare("PRAGMA table_info(site_visitors)").all();
      assert.deepEqual(tableInfo.map((column) => [column.name, column.type]), [
        ["visitor_hash", "BLOB"],
        ["first_seen_at", "TEXT"]
      ]);
      assert.equal(tableInfo[0].pk, 1);
      const tableList = storage.prepare("PRAGMA table_list(site_visitors)").get();
      assert.equal(tableList.strict, 1);
      const rows = storage.prepare(`
        SELECT hex(visitor_hash) AS hashHex, typeof(visitor_hash) AS storageType,
          length(visitor_hash) AS hashBytes, first_seen_at AS firstSeenAt
        FROM site_visitors
      `).all();
      assert.equal(rows.length, 4);
      assert.ok(rows.every((row) => row.storageType === "blob" && row.hashBytes === 32));
      assert.ok(rows.every((row) => Number.isFinite(Date.parse(row.firstSeenAt))));
      const storedHashes = new Set(rows.map((row) => row.hashHex));
      for (const visitorCookie of [firstVisitorCookie, concurrentVisitorCookie, homeVisitorCookie, replacementVisitorCookie]) {
        assert.ok(storedHashes.has(expectedVisitorHash(visitorCookie)), "database must store only the domain-separated visitor HMAC");
      }
    } finally {
      storage.close();
    }

    await stopChild(gateway.child);
    gateway = await spawnGateway({ directory, usersFile, extraEnvironment });
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 4 });
    const afterRestart = await fetch(`${gateway.origin}/`, {
      redirect: "manual",
      headers: { ...navigationHeaders, Cookie: `${viewerSession}; ${homeVisitorCookie}` }
    });
    assert.equal(afterRestart.status, 200);
    assert.equal(namedSetCookie(afterRestart, "taoyao_visitor"), null);
    assert.deepEqual((await visitorStats(adminSession)).body, { uniqueVisitors: 4 });
  } finally {
    if (gateway) await stopChild(gateway.child);
    await new Promise((resolve) => upstream.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("only the primary administrator can bulk-delete a target user's wishes", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-admin-wish-delete-"));
  const usersFile = path.join(directory, "users.json");
  const wishesDatabase = path.join(directory, "wishes.sqlite");
  const users = [];
  for (const [username, role, authVersion] of [
    ["admin", "admin", 7],
    ["Auditor", "admin", 5],
    ["TargetUser", "user", 3],
    ["Keeper", "user", 9]
  ]) {
    users.push(await passwordRecord(username, `${username}-bulk-delete-password`, role, authVersion));
  }
  await fs.writeFile(usersFile, `${JSON.stringify({ version: 1, users }, null, 2)}\n`);

  const gateway = await spawnGateway({ directory, usersFile });
  const cookies = {
    primary: signedSessionCookie("admin", 7),
    secondaryAdmin: signedSessionCookie("auditor", 5),
    target: signedSessionCookie("targetuser", 3),
    keeper: signedSessionCookie("keeper", 9)
  };
  const request = async (pathname, {
    method = "GET",
    cookie,
    body,
    origin = gateway.origin,
    headers = {}
  } = {}) => {
    const response = await fetch(`${gateway.origin}${pathname}`, {
      method,
      redirect: "manual",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: origin }),
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = response.status === 204 ? null : await response.json();
    return { response, result };
  };
  const createWish = async (cookie, kind, suffix) => {
    const created = await request("/api/wishes", {
      method: "POST",
      cookie,
      body: { text: `批量删除契约-${kind}-${suffix}`, kind }
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.result));
    return created.result.wish;
  };
  const inspectDatabase = (operation) => {
    const storage = new DatabaseSync(wishesDatabase, { readOnly: true });
    try {
      return operation(storage);
    } finally {
      storage.close();
    }
  };

  try {
    const targetWishes = new Map();
    for (const kind of ["blossom", "golden", "red-knot", "lantern"]) {
      targetWishes.set(kind, await createWish(cookies.target, kind, "initial"));
    }
    const keeperWish = await createWish(cookies.keeper, "lantern", "unrelated-owner");
    const goldenWish = targetWishes.get("golden");

    const keeperLikeOnTarget = await request(`/api/wishes/${goldenWish.id}/likes`, {
      method: "POST",
      cookie: cookies.keeper,
      body: {}
    });
    assert.equal(keeperLikeOnTarget.response.status, 200);
    const keeperCommentOnTarget = await request(`/api/wishes/${goldenWish.id}/comments`, {
      method: "POST",
      cookie: cookies.keeper,
      body: { text: "这条关联应随目标愿望级联删除" }
    });
    assert.equal(keeperCommentOnTarget.response.status, 201);

    const targetLikeOnKeeper = await request(`/api/wishes/${keeperWish.id}/likes`, {
      method: "POST",
      cookie: cookies.target,
      body: {}
    });
    assert.equal(targetLikeOnKeeper.response.status, 200);
    const targetCommentOnKeeper = await request(`/api/wishes/${keeperWish.id}/comments`, {
      method: "POST",
      cookie: cookies.target,
      body: { text: "目标用户在他人愿望下的关联必须保留" }
    });
    assert.equal(targetCommentOnKeeper.response.status, 201);

    const canopyBeforeDelete = await request("/api/wishes/canopy", { cookie: cookies.keeper });
    assert.equal(canopyBeforeDelete.response.status, 200);
    assert.ok(canopyBeforeDelete.result.blossoms.some((wish) => wish.id === goldenWish.id));

    const methodRejected = await request("/api/admin/wishes", { cookie: cookies.primary });
    assert.equal(methodRejected.response.status, 405);
    assert.equal(methodRejected.response.headers.get("allow"), "DELETE");

    const unauthenticated = await request("/api/admin/wishes", {
      method: "DELETE",
      body: { targetUsername: "TargetUser" }
    });
    assert.equal(unauthenticated.response.status, 401);
    const ordinaryUser = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.keeper,
      body: { targetUsername: "TargetUser" }
    });
    assert.equal(ordinaryUser.response.status, 403);
    const secondaryAdmin = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.secondaryAdmin,
      body: { targetUsername: "TargetUser" }
    });
    assert.equal(secondaryAdmin.response.status, 403);
    const crossSite = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "TargetUser" },
      origin: "https://attacker.invalid",
      headers: { "Sec-Fetch-Site": "cross-site" }
    });
    assert.equal(crossSite.response.status, 403);

    for (const body of [
      {},
      { targetUsername: "   " },
      { targetUsername: "not valid!" },
      { targetUsername: "TargetUser", kind: "unknown" },
      { targetUsername: "TargetUser", kind: null },
      { targetUsername: "TargetUser", unexpected: true }
    ]) {
      const rejected = await request("/api/admin/wishes", {
        method: "DELETE",
        cookie: cookies.primary,
        body
      });
      assert.equal(rejected.response.status, 400, JSON.stringify({ body, result: rejected.result }));
    }
    const missingTarget = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "Nobody" }
    });
    assert.equal(missingTarget.response.status, 404);
    assert.equal(inspectDatabase((db) => Number(db.prepare(
      "SELECT COUNT(*) AS total FROM wishes WHERE owner_key = 'targetuser'"
    ).get().total)), 4, "rejected requests must not mutate target wishes");

    const goldenRowId = inspectDatabase((db) => db.prepare(
      "SELECT rowid FROM wishes WHERE id = ?"
    ).get(goldenWish.id).rowid);
    const deleteGolden = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "  TARGETUSER  ", kind: "golden" }
    });
    assert.equal(deleteGolden.response.status, 200);
    assert.deepEqual(deleteGolden.result, { deleted: 1 });

    const canopyAfterDelete = await request("/api/wishes/canopy", { cookie: cookies.keeper });
    assert.equal(canopyAfterDelete.response.status, 200);
    assert.equal(canopyAfterDelete.result.blossoms.some((wish) => wish.id === goldenWish.id), false);
    inspectDatabase((db) => {
      assert.equal(db.prepare("SELECT 1 FROM wishes WHERE id = ?").get(goldenWish.id), undefined);
      assert.equal(db.prepare("SELECT 1 FROM wish_decorations WHERE wish_id = ?").get(goldenWish.id), undefined);
      assert.equal(db.prepare("SELECT 1 FROM wish_likes WHERE wish_id = ?").get(goldenWish.id), undefined);
      assert.equal(db.prepare("SELECT 1 FROM wish_comments WHERE wish_id = ?").get(goldenWish.id), undefined);
      assert.equal(db.prepare("SELECT 1 FROM wish_notifications WHERE wish_id = ?").get(goldenWish.id), undefined);
      assert.equal(db.prepare("SELECT 1 FROM wishes_fts WHERE rowid = ?").get(goldenRowId), undefined);
      assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);

      assert.ok(db.prepare("SELECT 1 FROM wishes WHERE id = ?").get(keeperWish.id));
      assert.ok(db.prepare("SELECT 1 FROM wish_decorations WHERE wish_id = ?").get(keeperWish.id));
      assert.ok(db.prepare(
        "SELECT 1 FROM wish_likes WHERE wish_id = ? AND actor_key = 'targetuser'"
      ).get(keeperWish.id));
      assert.ok(db.prepare(
        "SELECT 1 FROM wish_comments WHERE wish_id = ? AND author_key = 'targetuser'"
      ).get(keeperWish.id));
      assert.equal(Number(db.prepare(
        "SELECT COUNT(*) AS total FROM wish_notifications WHERE wish_id = ?"
      ).get(keeperWish.id).total), 2);
    });

    for (const kind of ["blossom", "red-knot", "lantern"]) {
      const deletion = await request("/api/admin/wishes", {
        method: "DELETE",
        cookie: cookies.primary,
        body: { targetUsername: "TargetUser", kind }
      });
      assert.equal(deletion.response.status, 200);
      assert.deepEqual(deletion.result, { deleted: 1 }, kind);
    }

    for (const kind of ["blossom", "golden", "red-knot", "lantern"]) {
      await createWish(cookies.target, kind, "delete-all");
    }
    const deleteAll = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "TargetUser" }
    });
    assert.equal(deleteAll.response.status, 200);
    assert.deepEqual(deleteAll.result, { deleted: 4 });
    const deleteAllAgain = await request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "TargetUser" }
    });
    assert.equal(deleteAllAgain.response.status, 200);
    assert.deepEqual(deleteAllAgain.result, { deleted: 0 });

    const racedWish = await createWish(cookies.target, "golden", "concurrent");
    const concurrentDeletes = await Promise.all(Array.from({ length: 12 }, () => request("/api/admin/wishes", {
      method: "DELETE",
      cookie: cookies.primary,
      body: { targetUsername: "TargetUser", kind: "golden" }
    })));
    assert.ok(concurrentDeletes.every(({ response }) => response.status === 200));
    assert.equal(concurrentDeletes.reduce((total, item) => total + item.result.deleted, 0), 1);
    assert.equal(concurrentDeletes.filter((item) => item.result.deleted === 1).length, 1);
    assert.equal(inspectDatabase((db) => db.prepare("SELECT 1 FROM wishes WHERE id = ?").get(racedWish.id)), undefined);

    const singleWish = await createWish(cookies.target, "red-knot", "single-delete-regression");
    const singleDelete = await request(`/api/wishes/${singleWish.id}`, {
      method: "DELETE",
      cookie: cookies.target,
      body: {}
    });
    assert.equal(singleDelete.response.status, 204, "existing owner DELETE semantics must remain unchanged");

    inspectDatabase((db) => {
      assert.equal(Number(db.prepare(
        "SELECT COUNT(*) AS total FROM wishes WHERE owner_key = 'targetuser'"
      ).get().total), 0);
      assert.ok(db.prepare("SELECT 1 FROM wishes WHERE id = ?").get(keeperWish.id));
      assert.ok(db.prepare(
        "SELECT 1 FROM wish_likes WHERE wish_id = ? AND actor_key = 'targetuser'"
      ).get(keeperWish.id));
      assert.ok(db.prepare(
        "SELECT 1 FROM wish_comments WHERE wish_id = ? AND author_key = 'targetuser'"
      ).get(keeperWish.id));
      assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    });
  } finally {
    await stopChild(gateway.child);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("social tables enforce indexes, foreign keys, retention, and hard quotas", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-social-quota-"));
  const usersFile = path.join(directory, "users.json");
  const wishesDatabase = path.join(directory, "wishes.sqlite");
  const credentials = {
    admin: "admin-quota-test-password",
    owner: "owner-quota-test-password",
    actor1: "actor-one-quota-password",
    actor2: "actor-two-quota-password",
    actor3: "actor-three-quota-password"
  };
  const users = [
    await passwordRecord("admin", credentials.admin, "admin", 2),
    await passwordRecord("owner", credentials.owner),
    await passwordRecord("actor1", credentials.actor1),
    await passwordRecord("actor2", credentials.actor2),
    await passwordRecord("actor3", credentials.actor3)
  ];
  await fs.writeFile(usersFile, `${JSON.stringify({ version: 1, users }, null, 2)}\n`);
  const gateway = await spawnGateway({
    directory,
    usersFile,
    extraEnvironment: {
      MAX_COMMENTS: "501",
      MAX_LIKES: "2",
      MAX_LIKES_PER_ACTOR: "1",
      MAX_TOGETHER_TREES: "21"
    }
  });

  const request = async (pathname, { method = "GET", cookie, body } = {}) => {
    const response = await fetch(`${gateway.origin}${pathname}`, {
      method,
      redirect: "manual",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: gateway.origin })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return {
      response,
      result: new Set([204, 304]).has(response.status) ? null : await response.json()
    };
  };
  const login = async (username) => {
    const result = await request("/api/login", {
      method: "POST",
      body: { username, password: credentials[username] }
    });
    assert.equal(result.response.status, 200, JSON.stringify(result.result));
    return sessionCookie(result.response);
  };

  let storage;
  try {
    const ownerCookie = await login("owner");
    const actor1Cookie = await login("actor1");
    const actor2Cookie = await login("actor2");
    const actor3Cookie = await login("actor3");
    const wishIds = [];
    for (let index = 0; index < 8; index += 1) {
      const created = await request("/api/wishes", {
        method: "POST",
        cookie: ownerCookie,
        body: { text: `容量边界愿望 ${index + 1}` }
      });
      assert.equal(created.response.status, 201, JSON.stringify(created.result));
      wishIds.push(created.result.wish.id);
    }

    storage = new DatabaseSync(wishesDatabase);
    storage.exec("PRAGMA foreign_keys = ON");
    const wishColumns = storage.prepare("PRAGMA table_info(wishes)").all().map((column) => column.name);
    assert.deepEqual(wishColumns, ["id", "text", "owner", "owner_key", "created_at", "seed", "legacy_id"]);
    const indexNames = new Set(storage.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'index'
    `).all().map((row) => row.name));
    for (const requiredIndex of [
      "idx_wish_comments_author_created",
      "idx_wish_notifications_wish_id",
      "idx_wish_notifications_comment_id",
      "idx_together_trees_creator_created",
      "idx_wish_likes_actor_created"
    ]) {
      assert.ok(indexNames.has(requiredIndex), `missing capacity/FK index ${requiredIndex}`);
    }
    const notificationForeignKeys = storage.prepare("PRAGMA foreign_key_list(wish_notifications)").all();
    assert.ok(notificationForeignKeys.some((key) => key.from === "wish_id" && key.table === "wishes" && key.on_delete === "CASCADE"));
    assert.ok(notificationForeignKeys.some((key) => key.from === "comment_id" && key.table === "wish_comments" && key.on_delete === "CASCADE"));
    const wishDeletePlan = storage.prepare(
      "EXPLAIN QUERY PLAN DELETE FROM wish_notifications WHERE wish_id = ?"
    ).all(wishIds[0]).map((step) => step.detail).join(" ");
    const commentDeletePlan = storage.prepare(
      "EXPLAIN QUERY PLAN DELETE FROM wish_notifications WHERE comment_id = ?"
    ).all(randomUUID()).map((step) => step.detail).join(" ");
    assert.match(wishDeletePlan, /idx_wish_notifications_wish_id/);
    assert.match(commentDeletePlan, /idx_wish_notifications_comment_id/);

    const firstLike = await request(`/api/wishes/${wishIds[0]}/likes`, {
      method: "POST", cookie: actor1Cookie, body: {}
    });
    assert.equal(firstLike.response.status, 200);
    const duplicateLike = await request(`/api/wishes/${wishIds[0]}/likes`, {
      method: "POST", cookie: actor1Cookie, body: {}
    });
    assert.equal(duplicateLike.response.status, 200, "idempotent retries must remain valid at the actor limit");
    const actorLikeLimit = await request(`/api/wishes/${wishIds[1]}/likes`, {
      method: "POST", cookie: actor1Cookie, body: {}
    });
    assert.equal(actorLikeLimit.response.status, 409);
    const secondLike = await request(`/api/wishes/${wishIds[1]}/likes`, {
      method: "POST", cookie: actor2Cookie, body: {}
    });
    assert.equal(secondLike.response.status, 200);
    const globalLikeLimit = await request(`/api/wishes/${wishIds[2]}/likes`, {
      method: "POST", cookie: actor3Cookie, body: {}
    });
    assert.equal(globalLikeLimit.response.status, 409);

    const insertComment = storage.prepare(`
      INSERT INTO wish_comments (id, wish_id, author, author_key, text, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    storage.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 100; index += 1) {
      insertComment.run(randomUUID(), wishIds[0], "seed", "wish-seed", "seed", `2025-01-01T00:00:${String(index).padStart(2, "0")}.000Z`);
    }
    storage.exec("COMMIT");
    const wishCommentLimit = await request(`/api/wishes/${wishIds[0]}/comments`, {
      method: "POST", cookie: actor1Cookie, body: { text: "不应越过单愿望上限" }
    });
    assert.equal(wishCommentLimit.response.status, 409);
    storage.prepare("DELETE FROM wish_comments WHERE author_key = 'wish-seed'").run();

    storage.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 500; index += 1) {
      insertComment.run(
        randomUUID(),
        wishIds[index % 6],
        "actor1",
        "actor1",
        "seed",
        `2025-02-${String((index % 28) + 1).padStart(2, "0")}T00:${String(index % 60).padStart(2, "0")}:00.000Z`
      );
    }
    storage.exec("COMMIT");
    const authorCommentLimit = await request(`/api/wishes/${wishIds[6]}/comments`, {
      method: "POST", cookie: actor1Cookie, body: { text: "不应越过作者上限" }
    });
    assert.equal(authorCommentLimit.response.status, 409);
    insertComment.run(randomUUID(), wishIds[6], "actor2", "actor2", "seed", "2025-03-01T00:00:00.000Z");
    const globalCommentLimit = await request(`/api/wishes/${wishIds[7]}/comments`, {
      method: "POST", cookie: actor3Cookie, body: { text: "不应越过全站上限" }
    });
    assert.equal(globalCommentLimit.response.status, 409);
    storage.prepare("DELETE FROM wish_comments").run();

    storage.prepare("DELETE FROM wish_notifications").run();
    const insertNotification = storage.prepare(`
      INSERT INTO wish_notifications
        (id, recipient_key, type, wish_id, actor, actor_key, text, comment_id, created_at, read_at)
      VALUES (?, 'owner', 'comment', ?, 'seed', 'seed', 'seed', NULL, ?, NULL)
    `);
    const oldestNotificationId = randomUUID();
    storage.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 100; index += 1) {
      insertNotification.run(
        index === 0 ? oldestNotificationId : randomUUID(),
        wishIds[0],
        `2024-01-01T00:00:${String(index).padStart(2, "0")}.000Z`
      );
    }
    storage.exec("COMMIT");
    const retainedComment = await request(`/api/wishes/${wishIds[0]}/comments`, {
      method: "POST", cookie: actor1Cookie, body: { text: "最新回响应被保留" }
    });
    assert.equal(retainedComment.response.status, 201);
    assert.equal(Number(storage.prepare(
      "SELECT COUNT(*) AS total FROM wish_notifications WHERE recipient_key = 'owner'"
    ).get().total), 100);
    assert.equal(storage.prepare(
      "SELECT 1 AS present FROM wish_notifications WHERE id = ?"
    ).get(oldestNotificationId), undefined);
    assert.ok(storage.prepare(
      "SELECT 1 AS present FROM wish_notifications WHERE comment_id = ?"
    ).get(retainedComment.result.comment.id));

    const insertTogether = storage.prepare(`
      INSERT INTO together_trees (id, creator_key, nickname_a, nickname_b, vow, created_at)
      VALUES (?, ?, '甲', '乙', '同心', ?)
    `);
    storage.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 20; index += 1) {
      insertTogether.run(randomUUID().replaceAll("-", "").slice(0, 24), "actor1", `2025-04-01T00:00:${String(index).padStart(2, "0")}.000Z`);
    }
    storage.exec("COMMIT");
    const creatorTogetherLimit = await request("/api/together", {
      method: "POST",
      cookie: actor1Cookie,
      body: { nicknameA: "甲", nicknameB: "乙", vow: "不应越过创建者上限" }
    });
    assert.equal(creatorTogetherLimit.response.status, 409);
    insertTogether.run(randomUUID().replaceAll("-", "").slice(0, 24), "actor2", "2025-04-02T00:00:00.000Z");
    const globalTogetherLimit = await request("/api/together", {
      method: "POST",
      cookie: actor3Cookie,
      body: { nicknameA: "丙", nicknameB: "丁", vow: "不应越过全站上限" }
    });
    assert.equal(globalTogetherLimit.response.status, 409);
  } finally {
    if (storage) storage.close();
    await stopChild(gateway.child);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("shared wishes persist and enforce owner/admin permissions", async () => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "taoyao-gateway-test-"));
  const usersFile = path.join(temporaryDirectory, "users.json");
  const wishesFile = path.join(temporaryDirectory, "wishes.json");
  const wishesDatabase = path.join(temporaryDirectory, "wishes.sqlite");
  const legacyWish = {
    id: "11111111-1111-4111-8111-111111111111",
    text: "从旧文件迁来的愿望",
    owner: "Alice",
    createdAt: "2026-08-02T00:00:00.000Z",
    seed: 123456,
    legacyId: "legacy-existing-wish"
  };
  const normalPassword = "normal-password-kept";
  const defaultUserPassword = "default-user-password-kept";
  const alicePassword = "alice-password-kept";
  const adminPassword = "admin-password-kept";
  const normal = await passwordRecord("user666", normalPassword, "user", 7);
  const defaultUser = await passwordRecord("yk666", defaultUserPassword, "user", 9);
  const existing = await passwordRecord("Alice", alicePassword, "user", 3);
  const oldAdminCandidate = await passwordRecord("admin", adminPassword, "admin", 4);
  const originalUsers = structuredClone([normal, defaultUser, existing, oldAdminCandidate]);
  const initialUsersText = `${JSON.stringify({ version: 1, users: originalUsers }, null, 2)}\n`;
  await fs.writeFile(usersFile, initialUsersText);
  await fs.writeFile(wishesFile, `${JSON.stringify({ version: 1, wishes: [legacyWish] }, null, 2)}\n`);

  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("upstream ok");
  });
  const upstreamPort = await listen(upstream);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const environment = {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    UPSTREAM: `http://127.0.0.1:${upstreamPort}`,
    PUBLIC_ORIGIN: origin,
    SESSION_SECRET,
    USERS_FILE: usersFile,
    WISHES_DB: wishesDatabase,
    WISHES_FILE: wishesFile,
    MAX_USERS: "5",
    ADMIN_BOOTSTRAP_PASSWORD: "x",
    TRUST_PROXY: "true"
  };

  let child;
  let logs = "";
  const startGateway = async () => {
    logs = "";
    const processChild = spawn(process.execPath, [gatewayPath], { cwd: process.cwd(), env: environment, stdio: ["ignore", "pipe", "pipe"] });
    processChild.stdout.on("data", (chunk) => { logs += chunk.toString(); });
    processChild.stderr.on("data", (chunk) => { logs += chunk.toString(); });
    await waitForGateway(origin, processChild, () => logs);
    return processChild;
  };

  const request = async (pathname, { method = "GET", cookie, body, ip, headers = {} } = {}) => {
    const response = await fetch(`${origin}${pathname}`, {
      method,
      redirect: "manual",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(ip ? { "X-Forwarded-For": ip } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: origin }),
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = new Set([204, 304]).has(response.status) ? null : await response.json();
    return { response, result };
  };

  const login = async (username, password, ip) => {
    const { response, result } = await request("/api/login", { method: "POST", body: { username, password }, ip });
    assert.equal(response.status, 200, JSON.stringify(result));
    return { cookie: sessionCookie(response), user: result.user };
  };

  try {
    child = await startGateway();
    assert.equal(await fs.readFile(usersFile, "utf8"), initialUsersText, "startup must not rewrite existing account records");

    const loginPage = await fetch(`${origin}/login`, { redirect: "manual" });
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.headers.get("content-security-policy") ?? "", /img-src 'self' data:/);
    const loginBackground = await fetch(`${origin}/visuals/taoyao-login-cinematic.webp`, { redirect: "manual" });
    assert.equal(loginBackground.status, 200);
    assert.equal(await loginBackground.text(), "upstream ok");
    const otherVisual = await fetch(`${origin}/visuals/taoyao-main-cinematic.webp`, { redirect: "manual" });
    assert.equal(otherVisual.status, 303, "only the exact login background path should bypass authentication");
    assert.equal(otherVisual.headers.get("location"), "/login");
    const returnPath = "/?together_id=ABCDEFGHIJKLMNOPQRSTUVWX";
    const togetherEntry = await fetch(`${origin}${returnPath}`, { redirect: "manual" });
    assert.equal(togetherEntry.status, 303);
    const loginLocation = new URL(togetherEntry.headers.get("location"), origin);
    assert.equal(loginLocation.pathname, "/login");
    assert.equal(loginLocation.searchParams.get("return_to"), returnPath);
    const loginPageWithReturn = await fetch(`${origin}${loginLocation.pathname}${loginLocation.search}`);
    assert.equal(loginPageWithReturn.status, 200);
    assert.match(await loginPageWithReturn.text(), /const returnTo = "\/\?together_id=ABCDEFGHIJKLMNOPQRSTUVWX"/);

    const unauthenticated = await request("/api/me");
    assert.equal(unauthenticated.response.status, 401);
    const legacySession = await request("/api/me", { cookie: signedSessionCookie("admin") });
    assert.equal(legacySession.response.status, 401, "sessions without authVersion must be rejected");
    const preElevationSession = await request("/api/me", { cookie: signedSessionCookie("admin", 1) });
    assert.equal(preElevationSession.response.status, 401, "sessions with a stale authVersion must be rejected");

    let lockedResponse;
    for (let index = 0; index < 9; index += 1) {
      lockedResponse = await request("/api/login", {
        method: "POST",
        body: { username: "admin", password: "incorrect" },
        ip: "198.51.100.10"
      });
    }
    assert.equal(lockedResponse.response.status, 429);
    const removedDefaultPassword = await request("/api/login", {
      method: "POST",
      body: { username: "admin", password: "retired-public-value" },
      ip: "198.51.100.12"
    });
    assert.equal(removedDefaultPassword.response.status, 401, "an existing administrator's custom password must not be reset on startup");
    const adminSession = await login("admin", adminPassword, "198.51.100.11");
    assert.deepEqual(adminSession.user, { username: "admin", role: "admin" });
    const normalSession = await login("user666", normalPassword);
    assert.deepEqual(normalSession.user, { username: "user666", role: "user" });
    const defaultSession = await login("yk666", defaultUserPassword);
    assert.deepEqual(defaultSession.user, { username: "yk666", role: "user" });
    const aliceSession = await login("alice", alicePassword);
    assert.deepEqual(aliceSession.user, { username: "Alice", role: "user" });
    const returnLogin = await request("/api/login", {
      method: "POST",
      body: { username: "user666", password: normalPassword, returnTo: returnPath },
      ip: "198.51.100.31"
    });
    assert.equal(returnLogin.response.status, 200);
    assert.equal(returnLogin.result.redirect, returnPath);
    const externalReturnLogin = await request("/api/login", {
      method: "POST",
      body: { username: "user666", password: normalPassword, returnTo: "https://example.invalid/escape" },
      ip: "198.51.100.32"
    });
    assert.equal(externalReturnLogin.response.status, 200);
    assert.equal(externalReturnLogin.result.redirect, "/");

    const me = await request("/api/me", { cookie: adminSession.cookie });
    assert.equal(me.response.status, 200);
    assert.deepEqual(me.result, { user: { username: "admin", role: "admin" } });

    const shortRegistration = await request("/api/register", {
      method: "POST",
      body: { username: "shortpass", password: "abc" }
    });
    assert.equal(shortRegistration.response.status, 400);
    const registration = await request("/api/register", {
      method: "POST",
      body: { username: "newuser", password: "abcdef" }
    });
    assert.equal(registration.response.status, 201);
    assert.deepEqual(registration.result.user, { username: "newuser", role: "user" });
    const fullRegistration = await request("/api/register", {
      method: "POST",
      body: { username: "oneuser", password: "abcdef" }
    });
    assert.equal(fullRegistration.response.status, 409);
    assert.match(fullRegistration.result.error, /安全上限/);

    await assert.rejects(fs.access(wishesFile), { code: "ENOENT" });
    await fs.access(`${wishesFile}.migrated.bak`);
    const sqliteHeader = await fs.readFile(wishesDatabase);
    assert.equal(sqliteHeader.subarray(0, 16).toString("binary"), "SQLite format 3\0");

    const initialCanopy = await request("/api/wishes/canopy", { cookie: normalSession.cookie });
    assert.equal(initialCanopy.response.status, 200);
    assert.equal(initialCanopy.result.total, 1);
    assert.equal(initialCanopy.result.shown, 1);
    assert.deepEqual(Object.keys(initialCanopy.result.blossoms[0]).sort(), ["id", "kind", "seed"]);
    assert.equal(initialCanopy.result.blossoms[0].kind, "blossom");
    assert.match(initialCanopy.response.headers.get("cache-control"), /private/);
    assert.match(initialCanopy.response.headers.get("vary") ?? "", /\bCookie\b/i);
    const canopyEtag = initialCanopy.response.headers.get("etag");
    assert.ok(canopyEtag);
    const cachedCanopy = await request("/api/wishes/canopy", {
      cookie: normalSession.cookie,
      headers: { "If-None-Match": canopyEtag }
    });
    assert.equal(cachedCanopy.response.status, 304);
    const initialPage = await request("/api/wishes?limit=1", { cookie: aliceSession.cookie });
    assert.equal(initialPage.response.status, 200);
    assert.equal(initialPage.result.total, 1);
    assert.equal(initialPage.result.wishes[0].text, legacyWish.text);
    assert.equal(initialPage.result.wishes[0].kind, "blossom");
    const legacyDetail = await request(`/api/wishes/${legacyWish.id}`, { cookie: normalSession.cookie });
    assert.equal(legacyDetail.response.status, 200);
    assert.equal(legacyDetail.result.wish.text, legacyWish.text);
    assert.equal(legacyDetail.result.wish.kind, "blossom");
    assert.equal(legacyDetail.result.likeCount, 0);
    assert.equal(legacyDetail.result.likedByMe, false);
    assert.deepEqual(legacyDetail.result.comments, []);

    const legacyId = "wish-1723456789012-abcdef";
    const firstCreate = await request("/api/wishes", {
      method: "POST",
      cookie: normalSession.cookie,
      body: {
        text: "愿所念皆如愿",
        legacyId,
        owner: "admin",
        role: "admin",
        seed: 0,
        createdAt: "2000-01-01T00:00:00.000Z"
      }
    });
    assert.equal(firstCreate.response.status, 201);
    assert.equal(firstCreate.result.wish.owner, "user666");
    assert.equal(firstCreate.result.wish.text, "愿所念皆如愿");
    assert.notEqual(firstCreate.result.wish.createdAt, "2000-01-01T00:00:00.000Z");
    assert.ok(Number.isSafeInteger(firstCreate.result.wish.seed));
    const invalidatedCanopy = await request("/api/wishes/canopy", {
      cookie: normalSession.cookie,
      headers: { "If-None-Match": canopyEtag }
    });
    assert.equal(invalidatedCanopy.response.status, 200);
    assert.equal(invalidatedCanopy.result.total, 2);
    assert.notEqual(invalidatedCanopy.response.headers.get("etag"), canopyEtag);

    const duplicateImport = await request("/api/wishes", {
      method: "POST",
      cookie: normalSession.cookie,
      body: { text: "不应覆盖原文", legacyId }
    });
    assert.equal(duplicateImport.response.status, 200);
    assert.equal(duplicateImport.result.wish.id, firstCreate.result.wish.id);
    assert.equal(duplicateImport.result.wish.text, "愿所念皆如愿");
    for (let index = 0; index < 150; index += 1) {
      const repeatedMigration = await request("/api/wishes", {
        method: "POST",
        cookie: normalSession.cookie,
        body: { text: "不应重复", legacyId }
      });
      assert.equal(repeatedMigration.response.status, 200, "legacy migration must allow a complete 120-item local import");
    }

    const sharedList = await request("/api/wishes", { cookie: aliceSession.cookie });
    assert.equal(sharedList.response.status, 200);
    assert.equal(sharedList.result.total, 2);
    assert.equal(sharedList.result.wishes[0].owner, "user666");

    const aliceCreate = await request("/api/wishes", {
      method: "POST",
      cookie: aliceSession.cookie,
      body: { text: "Alice 的愿望" }
    });
    assert.equal(aliceCreate.response.status, 201);

    const forbiddenDelete = await request(`/api/wishes/${firstCreate.result.wish.id}`, {
      method: "DELETE",
      cookie: aliceSession.cookie,
      body: {}
    });
    assert.equal(forbiddenDelete.response.status, 403);

    const ownDelete = await request(`/api/wishes/${aliceCreate.result.wish.id}`, {
      method: "DELETE",
      cookie: aliceSession.cookie,
      body: {}
    });
    assert.equal(ownDelete.response.status, 204);

    const adminDelete = await request(`/api/wishes/${firstCreate.result.wish.id}`, {
      method: "DELETE",
      cookie: adminSession.cookie,
      body: {}
    });
    assert.equal(adminDelete.response.status, 204);

    for (const kind of ["red-knot", "lantern"]) {
      const wishText = kind === "red-knot" ? "红绳归宿心愿" : "仙灯归宿心愿";
      const shapedWish = await request("/api/wishes", {
        method: "POST",
        cookie: aliceSession.cookie,
        body: { text: wishText, kind }
      });
      assert.equal(shapedWish.response.status, 201);
      assert.equal(shapedWish.result.wish.kind, kind);
      const shapedDetail = await request(`/api/wishes/${shapedWish.result.wish.id}`, {
        cookie: aliceSession.cookie
      });
      assert.equal(shapedDetail.result.wish.kind, kind);
      const shapedList = await request(
        `/api/wishes?kind=${encodeURIComponent(kind)}&q=${encodeURIComponent("归宿心愿")}`,
        { cookie: aliceSession.cookie }
      );
      assert.equal(shapedList.response.status, 200);
      assert.equal(shapedList.result.total, 1);
      assert.deepEqual(shapedList.result.wishes.map((wish) => wish.id), [shapedWish.result.wish.id]);
      assert.ok(shapedList.result.wishes.every((wish) => wish.kind === kind));
      const shapedDelete = await request(`/api/wishes/${shapedWish.result.wish.id}`, {
        method: "DELETE",
        cookie: aliceSession.cookie,
        body: {}
      });
      assert.equal(shapedDelete.response.status, 204);
    }

    const persistedCreate = await request("/api/wishes", {
      method: "POST",
      cookie: normalSession.cookie,
      body: { text: "跨重启%_仍然存在", kind: "golden" }
    });
    assert.equal(persistedCreate.response.status, 201);
    assert.equal(persistedCreate.result.wish.kind, "golden");
    const flowerFirstPage = await request("/api/wishes?kind=blossom&kind=golden&limit=1", {
      cookie: normalSession.cookie
    });
    assert.equal(flowerFirstPage.response.status, 200);
    assert.equal(flowerFirstPage.result.total, 2);
    assert.equal(flowerFirstPage.result.wishes.length, 1);
    assert.ok(flowerFirstPage.result.nextCursor);
    assert.ok(new Set(["blossom", "golden"]).has(flowerFirstPage.result.wishes[0].kind));
    const flowerSecondPage = await request(
      `/api/wishes?kind=blossom&kind=golden&limit=1&cursor=${encodeURIComponent(flowerFirstPage.result.nextCursor)}`,
      { cookie: normalSession.cookie }
    );
    assert.equal(flowerSecondPage.response.status, 200);
    assert.equal(flowerSecondPage.result.total, 2);
    assert.equal(flowerSecondPage.result.wishes.length, 1);
    assert.notEqual(flowerSecondPage.result.wishes[0].id, flowerFirstPage.result.wishes[0].id);
    assert.equal(flowerSecondPage.result.nextCursor, null);
    assert.deepEqual(
      new Set([flowerFirstPage.result.wishes[0].kind, flowerSecondPage.result.wishes[0].kind]),
      new Set(["blossom", "golden"])
    );
    const deduplicatedFlowerList = await request(
      "/api/wishes?kind=blossom&kind=blossom&kind=golden",
      { cookie: normalSession.cookie }
    );
    assert.equal(deduplicatedFlowerList.response.status, 200);
    assert.equal(deduplicatedFlowerList.result.total, 2);
    const invalidKindFilter = await request("/api/wishes?kind=unknown", { cookie: normalSession.cookie });
    assert.equal(invalidKindFilter.response.status, 400);
    const tooManyKindFilters = await request(
      "/api/wishes?kind=blossom&kind=golden&kind=red-knot&kind=lantern&kind=blossom",
      { cookie: normalSession.cookie }
    );
    assert.equal(tooManyKindFilters.response.status, 400);
    const invalidKind = await request("/api/wishes", {
      method: "POST",
      cookie: normalSession.cookie,
      body: { text: "形态不应被接受", kind: "unknown" }
    });
    assert.equal(invalidKind.response.status, 400);

    const storageBeforeRestart = new DatabaseSync(wishesDatabase, { readOnly: true });
    const wishColumns = storageBeforeRestart.prepare("PRAGMA table_info(wishes)").all().map((column) => column.name);
    assert.deepEqual(wishColumns, ["id", "text", "owner", "owner_key", "created_at", "seed", "legacy_id"]);
    const persistedWishRow = storageBeforeRestart.prepare(`
      SELECT id, text, owner, owner_key, created_at, seed, legacy_id
      FROM wishes WHERE id = ?
    `).get(persistedCreate.result.wish.id);
    const legacyWishRow = storageBeforeRestart.prepare(`
      SELECT id, text, owner, owner_key, created_at, seed, legacy_id
      FROM wishes WHERE id = ?
    `).get(legacyWish.id);
    storageBeforeRestart.close();

    const initialPersistedDetail = await request(`/api/wishes/${persistedCreate.result.wish.id}`, {
      cookie: aliceSession.cookie
    });
    assert.equal(initialPersistedDetail.response.status, 200);
    assert.equal(initialPersistedDetail.result.wish.kind, "golden");
    assert.equal(initialPersistedDetail.result.likeCount, 0);
    assert.equal(initialPersistedDetail.result.likedByMe, false);
    assert.deepEqual(initialPersistedDetail.result.comments, []);

    const firstLike = await request(`/api/wishes/${persistedCreate.result.wish.id}/likes`, {
      method: "POST",
      cookie: aliceSession.cookie,
      body: {}
    });
    assert.equal(firstLike.response.status, 200);
    assert.deepEqual(firstLike.result, { likeCount: 1, liked: true });
    const duplicateLike = await request(`/api/wishes/${persistedCreate.result.wish.id}/likes`, {
      method: "POST",
      cookie: aliceSession.cookie,
      body: {}
    });
    assert.equal(duplicateLike.response.status, 200);
    assert.deepEqual(duplicateLike.result, { likeCount: 1, liked: true });

    const tooLongComment = await request(`/api/wishes/${persistedCreate.result.wish.id}/comments`, {
      method: "POST",
      cookie: aliceSession.cookie,
      body: { text: "春".repeat(151) }
    });
    assert.equal(tooLongComment.response.status, 400);
    const removableComment = await request(`/api/wishes/${persistedCreate.result.wish.id}/comments`, {
      method: "POST",
      cookie: aliceSession.cookie,
      body: { text: "风".repeat(150) }
    });
    assert.equal(removableComment.response.status, 201);
    assert.equal(removableComment.result.comment.text.length, 150);

    const ownerEchoes = await request("/api/echoes", { cookie: normalSession.cookie });
    assert.equal(ownerEchoes.response.status, 200);
    assert.equal(ownerEchoes.result.unread, 2);
    assert.deepEqual(ownerEchoes.result.echoes.map((echo) => echo.type).sort(), ["comment", "like"]);
    assert.ok(ownerEchoes.result.echoes.every((echo) => echo.wishId === persistedCreate.result.wish.id));
    const actorEchoes = await request("/api/echoes", { cookie: aliceSession.cookie });
    assert.equal(actorEchoes.response.status, 200);
    assert.deepEqual(actorEchoes.result, { echoes: [], unread: 0 });
    const unrelatedEchoes = await request("/api/echoes", { cookie: defaultSession.cookie });
    assert.equal(unrelatedEchoes.response.status, 200);
    assert.deepEqual(unrelatedEchoes.result, { echoes: [], unread: 0 });

    const forbiddenCommentDelete = await request(
      `/api/wishes/${persistedCreate.result.wish.id}/comments/${removableComment.result.comment.id}`,
      { method: "DELETE", cookie: defaultSession.cookie, body: {} }
    );
    assert.equal(forbiddenCommentDelete.response.status, 403);
    const adminCommentDelete = await request(
      `/api/wishes/${persistedCreate.result.wish.id}/comments/${removableComment.result.comment.id}`,
      { method: "DELETE", cookie: adminSession.cookie, body: {} }
    );
    assert.equal(adminCommentDelete.response.status, 204);

    const persistedComment = await request(`/api/wishes/${persistedCreate.result.wish.id}/comments`, {
      method: "POST",
      cookie: aliceSession.cookie,
      body: { text: "愿这缕回响跨重启仍在" }
    });
    assert.equal(persistedComment.response.status, 201);
    const socialDetail = await request(`/api/wishes/${persistedCreate.result.wish.id}`, {
      cookie: aliceSession.cookie
    });
    assert.equal(socialDetail.response.status, 200);
    assert.equal(socialDetail.result.likeCount, 1);
    assert.equal(socialDetail.result.likedByMe, true);
    assert.deepEqual(socialDetail.result.comments, [persistedComment.result.comment]);
    const echoesAfterReplacement = await request("/api/echoes", { cookie: normalSession.cookie });
    assert.equal(echoesAfterReplacement.result.unread, 2);
    assert.deepEqual(echoesAfterReplacement.result.echoes.map((echo) => echo.type).sort(), ["comment", "like"]);
    const markRead = await request("/api/echoes/read", {
      method: "POST",
      cookie: normalSession.cookie,
      body: {}
    });
    assert.equal(markRead.response.status, 200);
    assert.deepEqual(markRead.result, { ok: true, unread: 0 });
    const readEchoes = await request("/api/echoes", { cookie: normalSession.cookie });
    assert.equal(readEchoes.result.unread, 0);

    const togetherCreate = await request("/api/together", {
      method: "POST",
      cookie: normalSession.cookie,
      body: { nicknameA: "桃桃", nicknameB: "夭夭", vow: "愿与春风同心同行" }
    });
    assert.equal(togetherCreate.response.status, 201);
    assert.match(togetherCreate.result.together.id, /^[A-Za-z0-9_-]{24}$/);
    assert.deepEqual(
      {
        nicknameA: togetherCreate.result.together.nicknameA,
        nicknameB: togetherCreate.result.together.nicknameB,
        vow: togetherCreate.result.together.vow
      },
      { nicknameA: "桃桃", nicknameB: "夭夭", vow: "愿与春风同心同行" }
    );
    const togetherDetail = await request(`/api/together/${togetherCreate.result.together.id}`, {
      cookie: aliceSession.cookie
    });
    assert.equal(togetherDetail.response.status, 200);
    assert.deepEqual(togetherDetail.result.together, togetherCreate.result.together);

    const migratedUsers = JSON.parse(await fs.readFile(usersFile, "utf8"));
    for (const originalUser of originalUsers) {
      assert.deepEqual(
        migratedUsers.users.find((user) => user.usernameKey === originalUser.usernameKey),
        originalUser,
        `startup and registration must preserve the complete ${originalUser.usernameKey} account record`
      );
    }

    const firstPage = await request("/api/wishes?limit=1", { cookie: normalSession.cookie });
    assert.equal(firstPage.response.status, 200);
    assert.equal(firstPage.result.total, 2);
    assert.equal(firstPage.result.wishes.length, 1);
    assert.ok(firstPage.result.nextCursor);
    const secondPage = await request(`/api/wishes?limit=1&cursor=${encodeURIComponent(firstPage.result.nextCursor)}`, { cookie: normalSession.cookie });
    assert.equal(secondPage.response.status, 200);
    assert.equal(secondPage.result.total, 2);
    assert.notEqual(secondPage.result.wishes[0].id, firstPage.result.wishes[0].id);
    assert.equal(secondPage.result.nextCursor, null);

    const search = await request(`/api/wishes?q=${encodeURIComponent("跨重启")}`, { cookie: normalSession.cookie });
    assert.equal(search.response.status, 200);
    assert.equal(search.result.total, 1);
    assert.equal(search.result.wishes[0].id, persistedCreate.result.wish.id);
    const goldenSearch = await request(
      `/api/wishes?q=${encodeURIComponent("跨重启")}&kind=golden`,
      { cookie: normalSession.cookie }
    );
    assert.equal(goldenSearch.response.status, 200);
    assert.equal(goldenSearch.result.total, 1);
    assert.equal(goldenSearch.result.wishes[0].id, persistedCreate.result.wish.id);
    const mismatchedKindSearch = await request(
      `/api/wishes?q=${encodeURIComponent("跨重启")}&kind=blossom`,
      { cookie: normalSession.cookie }
    );
    assert.equal(mismatchedKindSearch.response.status, 200);
    assert.equal(mismatchedKindSearch.result.total, 0);
    assert.deepEqual(mismatchedKindSearch.result.wishes, []);
    const literalFtsSearch = await request(`/api/wishes?q=${encodeURIComponent("%_仍")}`, { cookie: normalSession.cookie });
    assert.equal(literalFtsSearch.response.status, 200);
    assert.equal(literalFtsSearch.result.total, 1, "FTS syntax characters must be treated as a bound literal");
    const tooShortSearch = await request(`/api/wishes?q=${encodeURIComponent("愿望")}`, { cookie: normalSession.cookie });
    assert.equal(tooShortSearch.response.status, 400);

    const persistedDetail = await request(`/api/wishes/${persistedCreate.result.wish.id}`, { cookie: aliceSession.cookie });
    assert.equal(persistedDetail.response.status, 200);
    assert.equal(persistedDetail.result.wish.text, "跨重启%_仍然存在");
    const finalCanopy = await request("/api/wishes/canopy", { cookie: aliceSession.cookie });
    assert.equal(finalCanopy.response.status, 200);
    assert.equal(finalCanopy.result.total, 2);
    assert.equal(finalCanopy.result.shown, 2);
    for (let index = 0; index < 13; index += 1) {
      const independentCanopyRequest = await request("/api/wishes/canopy", {
        cookie: normalSession.cookie,
        ip: `203.0.113.${index + 1}`
      });
      assert.equal(independentCanopyRequest.response.status, 200, "normal visitors must not exhaust a tiny global bucket");
    }
    const anotherNormalVisitor = await request("/api/wishes/canopy", {
      cookie: normalSession.cookie,
      ip: "203.0.113.250"
    });
    assert.equal(anotherNormalVisitor.response.status, 200);
    for (let index = 0; index < 30; index += 1) {
      const sameIpRequest = await request("/api/wishes/canopy", {
        cookie: normalSession.cookie,
        ip: "203.0.113.251"
      });
      assert.equal(sameIpRequest.response.status, 200);
    }
    const sameIpLimited = await request("/api/wishes/canopy", {
      cookie: normalSession.cookie,
      ip: "203.0.113.251"
    });
    assert.equal(sameIpLimited.response.status, 429);

    const bulkLegacyIds = Array.from({ length: 205 }, (_, index) => `bulk-legacy-${String(index).padStart(3, "0")}`);
    let firstPassCreated = 0;
    let firstPassLimited = 0;
    for (const bulkLegacyId of bulkLegacyIds) {
      const bulkResult = await request("/api/wishes", {
        method: "POST",
        cookie: normalSession.cookie,
        body: { text: `批量迁移 ${bulkLegacyId}`, legacyId: bulkLegacyId }
      });
      if (bulkResult.response.status === 201) firstPassCreated += 1;
      else if (bulkResult.response.status === 429) firstPassLimited += 1;
      else assert.fail(`unexpected bulk migration status ${bulkResult.response.status}`);
    }
    assert.equal(firstPassCreated, 199);
    assert.equal(firstPassLimited, 6);

    if (process.platform !== "win32") {
      assert.equal((await fs.stat(usersFile)).mode & 0o777, 0o600);
      assert.equal((await fs.stat(wishesDatabase)).mode & 0o777, 0o600);
      assert.equal((await fs.stat(`${wishesFile}.migrated.bak`)).mode & 0o777, 0o600);
    }

    await stopChild(child);
    child = await startGateway();
    const defaultSessionAfterRestart = await request("/api/me", { cookie: defaultSession.cookie });
    assert.equal(defaultSessionAfterRestart.response.status, 200, "an existing ordinary account must remain valid across restarts");
    assert.deepEqual(defaultSessionAfterRestart.result, { user: { username: "yk666", role: "user" } });
    const adminSessionAfterRestart = await request("/api/me", { cookie: adminSession.cookie });
    assert.equal(adminSessionAfterRestart.response.status, 200, "an administrator's custom password and auth version must persist across restarts");
    assert.deepEqual(adminSessionAfterRestart.result, { user: { username: "admin", role: "admin" } });
    let retryCreated = 0;
    for (const bulkLegacyId of bulkLegacyIds) {
      const retryResult = await request("/api/wishes", {
        method: "POST",
        cookie: normalSession.cookie,
        body: { text: `批量迁移 ${bulkLegacyId}`, legacyId: bulkLegacyId }
      });
      assert.ok(new Set([200, 201]).has(retryResult.response.status), "idempotent retries must not consume the fresh migration quota");
      if (retryResult.response.status === 201) retryCreated += 1;
    }
    assert.equal(retryCreated, 6);
    const persistedList = await request("/api/wishes", { cookie: normalSession.cookie });
    assert.equal(persistedList.response.status, 200);
    assert.equal(persistedList.result.total, 207);
    const persistedAfterRestart = await request(`/api/wishes/${persistedCreate.result.wish.id}`, { cookie: normalSession.cookie });
    assert.equal(persistedAfterRestart.response.status, 200);
    assert.equal(persistedAfterRestart.result.wish.text, "跨重启%_仍然存在");
    assert.equal(persistedAfterRestart.result.wish.kind, "golden");
    assert.equal(persistedAfterRestart.result.likeCount, 1);
    assert.equal(persistedAfterRestart.result.likedByMe, false);
    assert.deepEqual(persistedAfterRestart.result.comments, [persistedComment.result.comment]);
    const echoesAfterRestart = await request("/api/echoes", { cookie: normalSession.cookie });
    assert.equal(echoesAfterRestart.response.status, 200);
    assert.equal(echoesAfterRestart.result.unread, 0);
    assert.deepEqual(echoesAfterRestart.result.echoes.map((echo) => echo.type).sort(), ["comment", "like"]);
    const togetherAfterRestart = await request(`/api/together/${togetherCreate.result.together.id}`, {
      cookie: normalSession.cookie
    });
    assert.equal(togetherAfterRestart.response.status, 200);
    assert.deepEqual(togetherAfterRestart.result.together, togetherCreate.result.together);

    const storageAfterRestart = new DatabaseSync(wishesDatabase, { readOnly: true });
    const wishColumnsAfterRestart = storageAfterRestart.prepare("PRAGMA table_info(wishes)").all().map((column) => column.name);
    const persistedWishRowAfterRestart = storageAfterRestart.prepare(`
      SELECT id, text, owner, owner_key, created_at, seed, legacy_id
      FROM wishes WHERE id = ?
    `).get(persistedCreate.result.wish.id);
    const legacyWishRowAfterRestart = storageAfterRestart.prepare(`
      SELECT id, text, owner, owner_key, created_at, seed, legacy_id
      FROM wishes WHERE id = ?
    `).get(legacyWish.id);
    storageAfterRestart.close();
    assert.deepEqual(wishColumnsAfterRestart, wishColumns);
    assert.deepEqual(persistedWishRowAfterRestart, persistedWishRow);
    assert.deepEqual(legacyWishRowAfterRestart, legacyWishRow);
  } finally {
    if (child) await stopChild(child);
    await new Promise((resolve) => upstream.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
});
