import assert from "node:assert/strict";
import { createHmac, scrypt as scryptCallback } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const scryptAsync = promisify(scryptCallback);
const gatewayPath = path.resolve("server", "gateway.mjs");
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_SECRET = "integration-test-session-secret-is-over-32-bytes";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

async function passwordRecord(username, password) {
  const salt = Buffer.from(`integration-test-salt-${username.padEnd(16, "x")}`).subarray(0, 24);
  const hash = await scryptAsync(password, salt, 64, SCRYPT_OPTIONS);
  return {
    username,
    usernameKey: username.toLowerCase(),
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
  const normal = await passwordRecord("user666", "user666");
  const existing = await passwordRecord("Alice", "alice123");
  const oldAdminCandidate = await passwordRecord("admin", "old-password");
  const originalAliceHash = existing.password.hash;
  await fs.writeFile(usersFile, `${JSON.stringify({ version: 1, users: [normal, existing, oldAdminCandidate] }, null, 2)}\n`);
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
    MAX_USERS: "4",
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

    const unauthenticated = await request("/api/me");
    assert.equal(unauthenticated.response.status, 401);
    const legacySession = await request("/api/me", { cookie: signedSessionCookie("admin") });
    assert.equal(legacySession.response.status, 401, "sessions without authVersion must be rejected");
    const preElevationSession = await request("/api/me", { cookie: signedSessionCookie("admin", 1) });
    assert.equal(preElevationSession.response.status, 401, "role/password elevation must invalidate the prior authVersion");

    let lockedResponse;
    for (let index = 0; index < 9; index += 1) {
      lockedResponse = await request("/api/login", {
        method: "POST",
        body: { username: "admin", password: "incorrect" },
        ip: "198.51.100.10"
      });
    }
    assert.equal(lockedResponse.response.status, 429);
    const adminSession = await login("admin", "admin", "198.51.100.11");
    assert.deepEqual(adminSession.user, { username: "admin", role: "admin" });
    const normalSession = await login("user666", "user666");
    assert.deepEqual(normalSession.user, { username: "user666", role: "user" });
    const aliceSession = await login("alice", "alice123");
    assert.deepEqual(aliceSession.user, { username: "Alice", role: "user" });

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
    assert.deepEqual(Object.keys(initialCanopy.result.blossoms[0]).sort(), ["id", "seed"]);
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
    const legacyDetail = await request(`/api/wishes/${legacyWish.id}`, { cookie: normalSession.cookie });
    assert.equal(legacyDetail.response.status, 200);
    assert.equal(legacyDetail.result.wish.text, legacyWish.text);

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

    const persistedCreate = await request("/api/wishes", {
      method: "POST",
      cookie: normalSession.cookie,
      body: { text: "跨重启%_仍然存在" }
    });
    assert.equal(persistedCreate.response.status, 201);

    const migratedUsers = JSON.parse(await fs.readFile(usersFile, "utf8"));
    assert.equal(migratedUsers.users.find((user) => user.usernameKey === "alice").password.hash, originalAliceHash);
    assert.equal(migratedUsers.users.find((user) => user.usernameKey === "alice").role, "user");
    assert.equal(migratedUsers.users.find((user) => user.usernameKey === "admin").role, "admin");
    assert.equal(migratedUsers.users.find((user) => user.usernameKey === "admin").authVersion, 2);
    assert.equal(migratedUsers.users.find((user) => user.usernameKey === "alice").authVersion, 1);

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
  } finally {
    if (child) await stopChild(child);
    await new Promise((resolve) => upstream.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
});
