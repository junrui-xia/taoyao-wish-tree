import http from "node:http";
import https from "node:https";
import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { renderLoginPage } from "./login-page.mjs";

const scryptAsync = promisify(scryptCallback);
const SERVER_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));

function readInteger(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} 必须是整数`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} 必须在 ${minimum}—${maximum} 之间`);
  }
  return value;
}

function readBoolean(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (["1", "true", "yes", "on"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(raw.toLowerCase())) return false;
  throw new Error(`${name} 必须是 true/false 或 1/0`);
}

function parseUpstream(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("UPSTREAM 不是有效 URL");
  }
  if (!new Set(["http:", "https:"]).has(url.protocol)) {
    throw new Error("UPSTREAM 只支持 http 或 https");
  }
  if (url.username || url.password || url.hash || url.search) {
    throw new Error("UPSTREAM 不可包含账号、密码、查询参数或锚点");
  }
  return url;
}

function normalizeOrigin(raw, name) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} 中包含无效来源：${raw}`);
  }
  if (!new Set(["http:", "https:"]).has(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} 必须是纯 http(s) 来源，例如 https://example.com`);
  }
  return url.origin.toLowerCase();
}

function normalizeHost(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 255 || /[\s,/@\\]/.test(raw)) return null;
  try {
    const parsed = new URL(`http://${raw}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

const PORT = readInteger("PORT", 8080, 1, 65535);
const LISTEN_HOST = process.env.HOST?.trim() || "0.0.0.0";
const UPSTREAM = parseUpstream(process.env.UPSTREAM?.trim() || "http://127.0.0.1:8081");
const USERS_FILE = path.resolve(process.env.USERS_FILE?.trim() || path.join(SERVER_DIRECTORY, "data", "users.json"));
const SESSION_TTL_SECONDS = readInteger("SESSION_TTL_SECONDS", 7 * 24 * 60 * 60, 300, 90 * 24 * 60 * 60);
const TRUST_PROXY = readBoolean("TRUST_PROXY", false);
const SESSION_COOKIE = "taoyao_session";
const MAX_BODY_BYTES = 16 * 1024;

const sessionSecretText = process.env.SESSION_SECRET;
if (!sessionSecretText) {
  throw new Error("缺少必填环境变量 SESSION_SECRET；请使用至少 32 字节的随机值");
}
const SESSION_SECRET = Buffer.from(sessionSecretText, "utf8");
if (SESSION_SECRET.byteLength < 32) {
  throw new Error("SESSION_SECRET 至少需要 32 字节，不能使用短口令");
}

const publicOrigin = process.env.PUBLIC_ORIGIN?.trim()
  ? normalizeOrigin(process.env.PUBLIC_ORIGIN.trim(), "PUBLIC_ORIGIN")
  : null;
const configuredOrigins = (process.env.TRUSTED_ORIGINS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => normalizeOrigin(value, "TRUSTED_ORIGINS"));
const TRUSTED_ORIGINS = new Set(configuredOrigins);
if (publicOrigin) TRUSTED_ORIGINS.add(publicOrigin);

const configuredHosts = (process.env.ALLOWED_HOSTS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => {
    const normalized = normalizeHost(value);
    if (!normalized) throw new Error(`ALLOWED_HOSTS 中包含无效 Host：${value}`);
    return normalized;
  });
const ALLOWED_HOSTS = new Set(configuredHosts);
if (publicOrigin) ALLOWED_HOSTS.add(new URL(publicOrigin).host.toLowerCase());

const COOKIE_SECURE = readBoolean("COOKIE_SECURE", publicOrigin?.startsWith("https://") || false);

const SCRYPT_OPTIONS = Object.freeze({ N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const HASH_BYTES = 64;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;

let usersState;
let dummyPasswordRecord;
let mutationTail = Promise.resolve();

function normalizeUsername(username) {
  return username.trim().toLowerCase();
}

function validateCredentials(username, password) {
  if (typeof username !== "string" || typeof password !== "string") {
    return "账号和密码不能为空";
  }
  const trimmed = username.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    return "账号需为 3—24 位字母、数字、横线或下划线";
  }
  if (password.length < 6 || password.length > 128) {
    return "密码长度需为 6—128 位";
  }
  return null;
}

async function derivePassword(password, salt) {
  return scryptAsync(password, salt, HASH_BYTES, SCRYPT_OPTIONS);
}

async function createPasswordRecord(username, password) {
  const salt = randomBytes(24);
  const passwordHash = await derivePassword(password, salt);
  return {
    username: username.trim(),
    usernameKey: normalizeUsername(username),
    password: {
      algorithm: "scrypt",
      salt: salt.toString("base64"),
      hash: passwordHash.toString("base64"),
      keyLength: HASH_BYTES,
      N: SCRYPT_OPTIONS.N,
      r: SCRYPT_OPTIONS.r,
      p: SCRYPT_OPTIONS.p
    },
    createdAt: new Date().toISOString()
  };
}

function validateStoredState(value) {
  if (!value || typeof value !== "object" || value.version !== 1 || !Array.isArray(value.users)) {
    throw new Error("账号文件格式无效");
  }
  const names = new Set();
  for (const user of value.users) {
    if (!user || typeof user !== "object" || typeof user.username !== "string" || !USERNAME_PATTERN.test(user.username)) {
      throw new Error("账号文件中存在无效用户名");
    }
    const key = normalizeUsername(user.username);
    if (user.usernameKey !== key || names.has(key)) throw new Error("账号文件中存在重复或未规范化的用户名");
    names.add(key);
    const password = user.password;
    if (
      !password ||
      password.algorithm !== "scrypt" ||
      password.keyLength !== HASH_BYTES ||
      password.N !== SCRYPT_OPTIONS.N ||
      password.r !== SCRYPT_OPTIONS.r ||
      password.p !== SCRYPT_OPTIONS.p ||
      typeof password.salt !== "string" ||
      typeof password.hash !== "string"
    ) {
      throw new Error(`账号 ${user.username} 的密码记录无效`);
    }
    let salt;
    let hash;
    try {
      salt = Buffer.from(password.salt, "base64");
      hash = Buffer.from(password.hash, "base64");
    } catch {
      throw new Error(`账号 ${user.username} 的密码记录无法解码`);
    }
    if (salt.byteLength < 16 || hash.byteLength !== HASH_BYTES) throw new Error(`账号 ${user.username} 的密码记录长度无效`);
  }
  return value;
}

async function atomicWriteUsers(nextState) {
  const directory = path.dirname(USERS_FILE);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(USERS_FILE)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(nextState, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.rename(temporary, USERS_FILE);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function serializeMutation(operation) {
  const result = mutationTail.then(operation, operation);
  mutationTail = result.catch(() => {});
  return result;
}

async function initializeUsers() {
  try {
    const serialized = await fs.readFile(USERS_FILE, "utf8");
    usersState = validateStoredState(JSON.parse(serialized));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    const seedUser = await createPasswordRecord("user666", "user666");
    const initialState = { version: 1, users: [seedUser] };
    await atomicWriteUsers(initialState);
    usersState = initialState;
    console.info(`已创建账号文件并初始化内置账号：${USERS_FILE}`);
  }

  const dummySalt = randomBytes(24);
  dummyPasswordRecord = {
    salt: dummySalt,
    hash: await derivePassword(randomBytes(32).toString("base64url"), dummySalt)
  };
}

async function addUser(username, password) {
  const passwordRecord = await createPasswordRecord(username, password);
  return serializeMutation(async () => {
    const key = passwordRecord.usernameKey;
    if (usersState.users.some((user) => user.usernameKey === key)) return null;
    const nextState = { ...usersState, users: [...usersState.users, passwordRecord] };
    await atomicWriteUsers(nextState);
    usersState = nextState;
    return passwordRecord;
  });
}

async function verifyUser(username, password, syntacticallyValid) {
  const key = typeof username === "string" ? normalizeUsername(username) : "";
  const user = usersState.users.find((candidate) => candidate.usernameKey === key);
  let expected;
  let salt;
  if (user) {
    expected = Buffer.from(user.password.hash, "base64");
    salt = Buffer.from(user.password.salt, "base64");
  } else {
    expected = dummyPasswordRecord.hash;
    salt = dummyPasswordRecord.salt;
  }
  const candidate = await derivePassword(
    syntacticallyValid && typeof password === "string" ? password : "invalid-login-attempt",
    salt
  );
  return syntacticallyValid && Boolean(user) && candidate.byteLength === expected.byteLength && timingSafeEqual(candidate, expected)
    ? user
    : null;
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signSession(usernameKey) {
  const now = Math.floor(Date.now() / 1000);
  const payload = base64urlJson({ sub: usernameKey, iat: now, exp: now + SESSION_TTL_SECONDS });
  const unsigned = `v1.${payload}`;
  const signature = createHmac("sha256", SESSION_SECRET).update(unsigned).digest("base64url");
  return `${unsigned}.${signature}`;
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (typeof header !== "string" || header.length > 8192) return null;
  for (const item of header.split(";")) {
    const separator = item.indexOf("=");
    if (separator === -1) continue;
    if (item.slice(0, separator).trim() === name) return item.slice(separator + 1).trim();
  }
  return null;
}

function verifySession(req) {
  const cookie = readCookie(req, SESSION_COOKIE);
  if (!cookie) return null;
  const parts = cookie.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) {
    return null;
  }
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = createHmac("sha256", SESSION_SECRET).update(unsigned).digest();
  const provided = Buffer.from(parts[2], "base64url");
  if (provided.byteLength !== expected.byteLength || !timingSafeEqual(provided, expected)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (
    !payload ||
    typeof payload.sub !== "string" ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp) ||
    payload.iat > now + 60 ||
    payload.exp <= now ||
    payload.exp - payload.iat !== SESSION_TTL_SECONDS
  ) {
    return null;
  }
  return usersState.users.find((user) => user.usernameKey === payload.sub) || null;
}

function effectiveProtocol(req) {
  if (TRUST_PROXY) {
    const forwarded = req.headers["x-forwarded-proto"];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
    if (first && ["http", "https"].includes(first.trim().toLowerCase())) return first.trim().toLowerCase();
  }
  return req.socket.encrypted ? "https" : "http";
}

function makeSessionCookie(req, value, maxAge = SESSION_TTL_SECONDS) {
  const attributes = [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`
  ];
  if (COOKIE_SECURE || effectiveProtocol(req) === "https") attributes.push("Secure");
  return attributes.join("; ");
}

function clearSessionCookie(req) {
  return `${makeSessionCookie(req, "", 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

function directPeerIp(req) {
  const direct = req.socket.remoteAddress || "unknown";
  return direct.startsWith("::ffff:") ? direct.slice(7) : direct;
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
    const candidate = first?.trim();
    if (candidate && isIP(candidate)) return candidate;
  }
  return directPeerIp(req);
}

const rateBuckets = new Map();

function consumeRateLimit(key, maximum, windowMs) {
  const now = Date.now();
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return 0;
  }
  if (existing.count >= maximum) return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
  existing.count += 1;
  return 0;
}

const rateCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, value] of rateBuckets) {
    if (value.resetAt <= now) rateBuckets.delete(key);
  }
}, 10 * 60 * 1000);
rateCleanup.unref();

function applyCommonSecurityHeaders(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (COOKIE_SECURE || effectiveProtocol(req) === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function sendJson(req, res, status, body, extraHeaders = {}) {
  if (res.headersSent) return;
  applyCommonSecurityHeaders(req, res);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  if (req.method === "HEAD") res.end();
  else res.end(JSON.stringify(body));
}

function sendText(req, res, status, text) {
  if (res.headersSent) return;
  applyCommonSecurityHeaders(req, res);
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });
  if (req.method === "HEAD") res.end();
  else res.end(text);
}

function redirect(req, res, location, clearCookie = false) {
  applyCommonSecurityHeaders(req, res);
  const headers = { Location: location, "Cache-Control": "no-store" };
  if (clearCookie) headers["Set-Cookie"] = clearSessionCookie(req);
  res.writeHead(303, headers);
  res.end();
}

function requestHost(req) {
  const host = normalizeHost(req.headers.host);
  if (!host) return null;
  if (ALLOWED_HOSTS.size > 0 && !ALLOWED_HOSTS.has(host)) return null;
  return host;
}

function hasTrustedOrigin(req, host) {
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") return false;
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  if (Array.isArray(originHeader) || originHeader === "null") return false;
  let origin;
  try {
    origin = normalizeOrigin(originHeader, "Origin");
  } catch {
    return false;
  }
  if (TRUSTED_ORIGINS.size > 0) return TRUSTED_ORIGINS.has(origin);
  return new URL(origin).host.toLowerCase() === host && new URL(origin).protocol.slice(0, -1) === effectiveProtocol(req);
}

async function readJsonBody(req) {
  const contentType = String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    const error = new Error("仅接受 application/json");
    error.statusCode = 415;
    throw error;
  }
  const declaredLength = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    const error = new Error("请求内容过大");
    error.statusCode = 413;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("请求内容过大");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    const error = new Error("请求内容不是有效 JSON");
    error.statusCode = 400;
    throw error;
  }
}

function rejectMethod(req, res, allowed) {
  sendJson(req, res, 405, { error: "请求方式不支持" }, { Allow: allowed.join(", ") });
}

async function handleLogin(req, res, host) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const ip = clientIp(req);
  const ipRetry = consumeRateLimit(`login:ip:${ip}`, 12, 10 * 60 * 1000);
  if (ipRetry) return sendJson(req, res, 429, { error: "登录尝试过于频繁，请稍后再试" }, { "Retry-After": String(ipRetry) });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = body.password;
  const credentialError = validateCredentials(username, password);
  const userRetry = consumeRateLimit(`login:user:${normalizeUsername(username).slice(0, 64)}`, 8, 10 * 60 * 1000);
  if (userRetry) return sendJson(req, res, 429, { error: "登录尝试过于频繁，请稍后再试" }, { "Retry-After": String(userRetry) });

  const user = await verifyUser(username, password, !credentialError);
  if (!user) {
    await new Promise((resolve) => setTimeout(resolve, 180 + randomBytes(1)[0]));
    return sendJson(req, res, 401, { error: "账号或密码不正确" });
  }
  const cookie = makeSessionCookie(req, signSession(user.usernameKey));
  return sendJson(req, res, 200, { ok: true, redirect: "/" }, { "Set-Cookie": cookie });
}

async function handleRegister(req, res, host) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const ip = clientIp(req);
  const retry = consumeRateLimit(`register:ip:${ip}`, 5, 60 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "创建账号过于频繁，请稍后再试" }, { "Retry-After": String(retry) });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = body.password;
  const credentialError = validateCredentials(username, password);
  if (credentialError) return sendJson(req, res, 400, { error: credentialError });

  const user = await addUser(username, password);
  if (!user) return sendJson(req, res, 409, { error: "这个账号已经存在，请换一个名字" });
  const cookie = makeSessionCookie(req, signSession(user.usernameKey));
  return sendJson(req, res, 201, { ok: true, redirect: "/" }, { "Set-Cookie": cookie });
}

function stripGatewayCookie(header) {
  if (typeof header !== "string") return undefined;
  const kept = header.split(";").filter((part) => part.trim().split("=", 1)[0] !== SESSION_COOKIE);
  return kept.length > 0 ? kept.join(";") : undefined;
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const UNTRUSTED_FORWARDING_HEADERS = new Set([
  "forwarded",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-prefix",
  "x-forwarded-proto"
]);

function sanitizedRequestHeaders(req, host) {
  const headers = { ...req.headers };
  const connectionTokens = String(headers.connection || "").split(",").map((value) => value.trim().toLowerCase());
  for (const name of [...HOP_BY_HOP_HEADERS, ...connectionTokens]) delete headers[name];
  for (const name of UNTRUSTED_FORWARDING_HEADERS) delete headers[name];
  const cookie = stripGatewayCookie(headers.cookie);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;

  const remote = directPeerIp(req);
  const priorForwardedFor = TRUST_PROXY && typeof req.headers["x-forwarded-for"] === "string"
    ? req.headers["x-forwarded-for"]
    : "";
  headers["x-forwarded-for"] = priorForwardedFor ? `${priorForwardedFor}, ${remote}` : remote;
  headers["x-forwarded-proto"] = effectiveProtocol(req);
  headers["x-forwarded-host"] = host;
  headers.host = host;
  return headers;
}

function copyProxyHeaders(proxyRes, res) {
  const connectionTokens = String(proxyRes.headers.connection || "").split(",").map((value) => value.trim().toLowerCase());
  for (const [name, value] of Object.entries(proxyRes.headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP_HEADERS.has(lower) || connectionTokens.includes(lower) || lower === "server" || lower === "x-powered-by") continue;
    res.setHeader(name, value);
  }
  const location = proxyRes.headers.location;
  if (typeof location === "string") {
    try {
      const parsed = new URL(location, UPSTREAM);
      if (parsed.origin === UPSTREAM.origin) res.setHeader("Location", `${parsed.pathname}${parsed.search}${parsed.hash}`);
    } catch {
      // Invalid upstream Location headers are left untouched for compatibility.
    }
  }
}

function upstreamTarget(requestUrl) {
  const incoming = new URL(requestUrl, "http://gateway.invalid");
  const target = new URL(UPSTREAM);
  const base = UPSTREAM.pathname.endsWith("/") ? UPSTREAM.pathname.slice(0, -1) : UPSTREAM.pathname;
  target.pathname = `${base === "/" ? "" : base}${incoming.pathname}` || "/";
  target.search = incoming.search;
  return target;
}

function proxyRequest(req, res, parsedUrl, host) {
  const target = upstreamTarget(`${parsedUrl.pathname}${parsedUrl.search}`);
  const transport = target.protocol === "https:" ? https : http;
  const proxyReq = transport.request(target, {
    method: req.method,
    headers: sanitizedRequestHeaders(req, host)
  });

  let receivedResponse = false;
  proxyReq.on("response", (proxyRes) => {
    receivedResponse = true;
    copyProxyHeaders(proxyRes, res);
    applyCommonSecurityHeaders(req, res);
    res.writeHead(proxyRes.statusCode || 502, proxyRes.statusMessage);
    proxyRes.pipe(res);
    proxyRes.on("aborted", () => res.destroy());
    proxyRes.on("error", () => res.destroy());
  });
  proxyReq.on("error", (error) => {
    if (res.headersSent || receivedResponse) {
      res.destroy(error);
      return;
    }
    console.error(`上游连接失败：${error.code || error.message}`);
    sendJson(req, res, 502, { error: "愿境暂时无法抵达，请稍后再试" });
  });
  req.on("aborted", () => proxyReq.destroy());
  res.on("close", () => {
    if (!res.writableEnded) proxyReq.destroy();
  });
  req.pipe(proxyReq);
}

const EXEMPT_PATHS = new Set(["/login", "/api/login", "/api/register", "/healthz"]);

async function route(req, res) {
  applyCommonSecurityHeaders(req, res);
  const host = requestHost(req);
  if (!host) return sendText(req, res, 400, "请求 Host 无效");
  if (typeof req.url !== "string" || !req.url.startsWith("/") || req.url.startsWith("//")) {
    return sendText(req, res, 400, "请求地址无效");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, "http://gateway.invalid");
  } catch {
    return sendText(req, res, 400, "请求地址无效");
  }
  const pathname = parsedUrl.pathname;
  const presentedCookie = readCookie(req, SESSION_COOKIE);
  const user = verifySession(req);

  if (!user && !EXEMPT_PATHS.has(pathname)) return redirect(req, res, "/login", Boolean(presentedCookie));

  if (pathname === "/healthz") {
    if (!new Set(["GET", "HEAD"]).has(req.method)) return rejectMethod(req, res, ["GET", "HEAD"]);
    return sendJson(req, res, 200, { status: "ok" });
  }

  if (pathname === "/login") {
    if (!new Set(["GET", "HEAD"]).has(req.method)) return rejectMethod(req, res, ["GET", "HEAD"]);
    if (user) return redirect(req, res, "/");
    const nonce = randomBytes(18).toString("base64url");
    res.setHeader("Content-Security-Policy", `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      ...(presentedCookie ? { "Set-Cookie": clearSessionCookie(req) } : {})
    });
    if (req.method === "HEAD") return res.end();
    return res.end(renderLoginPage(nonce));
  }

  if (pathname === "/api/login") return handleLogin(req, res, host);
  if (pathname === "/api/register") return handleRegister(req, res, host);

  if (pathname === "/api/logout") {
    if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
    if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
    applyCommonSecurityHeaders(req, res);
    res.writeHead(303, {
      Location: "/login",
      "Cache-Control": "no-store",
      "Set-Cookie": clearSessionCookie(req)
    });
    return res.end();
  }

  return proxyRequest(req, res, parsedUrl, host);
}

async function main() {
  await initializeUsers();
  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      console.error("请求处理异常：", error);
      sendJson(req, res, 500, { error: "服务器暂时无法处理请求" });
    });
  });
  server.requestTimeout = 5 * 60 * 1000;
  server.headersTimeout = 66 * 1000;
  server.keepAliveTimeout = 65 * 1000;
  server.maxHeadersCount = 100;
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  server.listen(PORT, LISTEN_HOST, () => {
    console.info(`桃夭愿境登录网关已监听 http://${LISTEN_HOST}:${PORT}，上游 ${UPSTREAM.origin}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("登录网关启动失败：", error);
  process.exitCode = 1;
});
