import http from "node:http";
import https from "node:https";
import { createHmac, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
const WISHES_DB = path.resolve(process.env.WISHES_DB?.trim() || path.join(path.dirname(USERS_FILE), "wishes.sqlite"));
const LEGACY_WISHES_FILE = path.resolve(process.env.WISHES_FILE?.trim() || path.join(path.dirname(USERS_FILE), "wishes.json"));
if (WISHES_DB === LEGACY_WISHES_FILE) throw new Error("WISHES_DB 不可与旧 WISHES_FILE 使用同一路径");
const MAX_WISHES = readInteger("MAX_WISHES", 1_000_000, 20_000, 5_000_000);
const MAX_USERS = readInteger("MAX_USERS", 10_000, 2, 100_000);
const CANOPY_LIMIT = 20_000;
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
const WISH_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LEGACY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_WISH_TEXT_LENGTH = 120;

let usersState;
let usersByKey;
let wishesDb;
let canopyCache;
let dummyPasswordRecord;
let mutationTail = Promise.resolve();

function normalizeUsername(username) {
  return username.trim().toLowerCase();
}

function hasControlCharacters(value, allowTextWhitespace = false) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x7f) return true;
    if (code > 0x1f) continue;
    if (allowTextWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    return true;
  }
  return false;
}

function validateCredentials(username, password, minimumPasswordLength = 6) {
  if (typeof username !== "string" || typeof password !== "string") {
    return "账号和密码不能为空";
  }
  const trimmed = username.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    return "账号需为 3—24 位字母、数字、横线或下划线";
  }
  if (password.length < minimumPasswordLength || password.length > 128) {
    return `密码长度需为 ${minimumPasswordLength}—128 位`;
  }
  return null;
}

async function derivePassword(password, salt) {
  return scryptAsync(password, salt, HASH_BYTES, SCRYPT_OPTIONS);
}

async function createPasswordRecord(username, password, role = "user") {
  const salt = randomBytes(24);
  const passwordHash = await derivePassword(password, salt);
  return {
    username: username.trim(),
    usernameKey: normalizeUsername(username),
    role,
    authVersion: 1,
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
    if (user.role === undefined) user.role = "user";
    if (!new Set(["user", "admin"]).has(user.role)) throw new Error(`账号 ${user.username} 的角色无效`);
    if (user.authVersion === undefined) user.authVersion = 1;
    if (!Number.isSafeInteger(user.authVersion) || user.authVersion < 1) throw new Error(`账号 ${user.username} 的会话版本无效`);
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

function validateStoredWishes(value) {
  if (!value || typeof value !== "object" || value.version !== 1 || !Array.isArray(value.wishes)) {
    throw new Error("愿望文件格式无效");
  }
  if (value.wishes.length > MAX_WISHES) throw new Error(`愿望文件超过容量上限 ${MAX_WISHES}`);

  const ids = new Set();
  const legacyKeys = new Set();
  for (const wish of value.wishes) {
    if (!wish || typeof wish !== "object" || !WISH_ID_PATTERN.test(wish.id)) throw new Error("愿望文件中存在无效 ID");
    if (ids.has(wish.id)) throw new Error("愿望文件中存在重复 ID");
    ids.add(wish.id);
    if (typeof wish.text !== "string" || wish.text !== wish.text.trim() || wish.text.length < 1 || wish.text.length > MAX_WISH_TEXT_LENGTH) {
      throw new Error(`愿望 ${wish.id} 的正文无效`);
    }
    if (hasControlCharacters(wish.text, true)) {
      throw new Error(`愿望 ${wish.id} 含有无效控制字符`);
    }
    if (typeof wish.owner !== "string" || !USERNAME_PATTERN.test(wish.owner)) throw new Error(`愿望 ${wish.id} 的归属无效`);
    if (typeof wish.createdAt !== "string" || Number.isNaN(Date.parse(wish.createdAt))) throw new Error(`愿望 ${wish.id} 的时间无效`);
    if (!Number.isSafeInteger(wish.seed) || wish.seed < 0 || wish.seed > 0xffffffff) throw new Error(`愿望 ${wish.id} 的布局种子无效`);
    if (wish.legacyId !== undefined) {
      if (typeof wish.legacyId !== "string" || !LEGACY_ID_PATTERN.test(wish.legacyId)) throw new Error(`愿望 ${wish.id} 的迁移 ID 无效`);
      const legacyKey = `${normalizeUsername(wish.owner)}\0${wish.legacyId}`;
      if (legacyKeys.has(legacyKey)) throw new Error("愿望文件中存在重复迁移 ID");
      legacyKeys.add(legacyKey);
    }
  }
  value.wishes.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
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
  let needsWrite = false;
  try {
    const serialized = await fs.readFile(USERS_FILE, "utf8");
    const parsed = JSON.parse(serialized);
    needsWrite = parsed.users?.some((user) => user?.role === undefined || user?.authVersion === undefined) || false;
    usersState = validateStoredState(parsed);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    usersState = { version: 1, users: [] };
    needsWrite = true;
  }

  let normalUser = usersState.users.find((user) => user.usernameKey === "user666");
  if (!normalUser) {
    normalUser = await createPasswordRecord("user666", "user666", "user");
    usersState.users.push(normalUser);
    needsWrite = true;
  } else if (normalUser.role !== "user") {
    if (normalUser.authVersion >= Number.MAX_SAFE_INTEGER) throw new Error("账号 user666 的会话版本已达到安全上限");
    normalUser.role = "user";
    normalUser.authVersion += 1;
    needsWrite = true;
  }

  const adminIndex = usersState.users.findIndex((user) => user.usernameKey === "admin");
  const adminRecord = await createPasswordRecord("admin", "admin", "admin");
  if (adminIndex === -1) {
    usersState.users.push(adminRecord);
    needsWrite = true;
  } else {
    const existingAdmin = usersState.users[adminIndex];
    const existingHash = Buffer.from(existingAdmin.password.hash, "base64");
    const candidateHash = await derivePassword("admin", Buffer.from(existingAdmin.password.salt, "base64"));
    const passwordMatches = existingHash.byteLength === candidateHash.byteLength && timingSafeEqual(existingHash, candidateHash);
    if (!passwordMatches || existingAdmin.role !== "admin") {
      if (existingAdmin.authVersion >= Number.MAX_SAFE_INTEGER) throw new Error("管理员账号的会话版本已达到安全上限");
      usersState.users[adminIndex] = {
        ...adminRecord,
        createdAt: existingAdmin.createdAt || adminRecord.createdAt,
        authVersion: existingAdmin.authVersion + 1
      };
      needsWrite = true;
    }
  }

  if (needsWrite) {
    usersState = validateStoredState(usersState);
    await atomicWriteUsers(usersState);
    console.info(`账号文件已完成内置账号与角色迁移：${USERS_FILE}`);
  } else {
    await fs.chmod(USERS_FILE, 0o600).catch(() => {});
  }
  usersByKey = new Map(usersState.users.map((user) => [user.usernameKey, user]));

  const dummySalt = randomBytes(24);
  dummyPasswordRecord = {
    salt: dummySalt,
    hash: await derivePassword(randomBytes(32).toString("base64url"), dummySalt)
  };
}

function runWishTransaction(operation) {
  wishesDb.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    wishesDb.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      wishesDb.exec("ROLLBACK");
    } catch {
      // Preserve the original transaction error.
    }
    throw error;
  }
}

async function secureWishDatabaseFiles() {
  await Promise.all(
    [WISHES_DB, `${WISHES_DB}-wal`, `${WISHES_DB}-shm`].map((file) =>
      fs.chmod(file, 0o600).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      })
    )
  );
}

async function backupLegacyWishFile() {
  let target = `${LEGACY_WISHES_FILE}.migrated.bak`;
  try {
    await fs.access(target);
    target = `${LEGACY_WISHES_FILE}.migrated-${Date.now()}.bak`;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  await fs.rename(LEGACY_WISHES_FILE, target);
  await fs.chmod(target, 0o600).catch(() => {});
  return target;
}

async function migrateLegacyWishes() {
  const migrationKey = "legacy_wishes_json_v1";
  const migrated = wishesDb.prepare("SELECT value FROM gateway_meta WHERE key = ?").get(migrationKey);
  if (migrated) return;

  let serialized;
  try {
    serialized = await fs.readFile(LEGACY_WISHES_FILE, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  const legacyState = validateStoredWishes(JSON.parse(serialized));
  const insert = wishesDb.prepare(`
    INSERT OR IGNORE INTO wishes (id, text, owner, owner_key, created_at, seed, legacy_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const imported = runWishTransaction(() => {
    let changes = 0;
    for (const wish of legacyState.wishes) {
      changes += Number(insert.run(
        wish.id,
        wish.text,
        wish.owner,
        normalizeUsername(wish.owner),
        wish.createdAt,
        wish.seed,
        wish.legacyId ?? null
      ).changes);
    }
    const total = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM wishes").get().total);
    if (total > MAX_WISHES) throw new Error(`旧愿望导入后超过容量上限 ${MAX_WISHES}`);
    wishesDb.prepare("INSERT INTO gateway_meta (key, value) VALUES (?, ?)").run(migrationKey, JSON.stringify({ imported: changes, at: new Date().toISOString() }));
    return changes;
  });

  let backup;
  try {
    backup = await backupLegacyWishFile();
  } catch (error) {
    console.warn(`旧愿望已导入，但备份重命名失败，原文件仍保留：${error.message}`);
  }
  console.info(`已从旧 JSON 导入 ${imported} 条共享愿望${backup ? `，备份：${backup}` : ""}`);
}

async function initializeWishes() {
  await fs.mkdir(path.dirname(WISHES_DB), { recursive: true, mode: 0o700 });
  wishesDb = new DatabaseSync(WISHES_DB);
  wishesDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS wishes (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      owner TEXT NOT NULL,
      owner_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      seed INTEGER NOT NULL,
      legacy_id TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS wishes_owner_legacy_unique
      ON wishes(owner_key, legacy_id) WHERE legacy_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS wishes_created_id_index ON wishes(created_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS gateway_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
    CREATE VIRTUAL TABLE IF NOT EXISTS wishes_fts USING fts5(
      text,
      owner,
      content='wishes',
      content_rowid='rowid',
      tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS wishes_fts_insert AFTER INSERT ON wishes BEGIN
      INSERT INTO wishes_fts(rowid, text, owner) VALUES (new.rowid, new.text, new.owner);
    END;
    CREATE TRIGGER IF NOT EXISTS wishes_fts_delete AFTER DELETE ON wishes BEGIN
      INSERT INTO wishes_fts(wishes_fts, rowid, text, owner) VALUES ('delete', old.rowid, old.text, old.owner);
    END;
    CREATE TRIGGER IF NOT EXISTS wishes_fts_update AFTER UPDATE ON wishes BEGIN
      INSERT INTO wishes_fts(wishes_fts, rowid, text, owner) VALUES ('delete', old.rowid, old.text, old.owner);
      INSERT INTO wishes_fts(rowid, text, owner) VALUES (new.rowid, new.text, new.owner);
    END;
  `);
  const ftsVersion = wishesDb.prepare("SELECT value FROM gateway_meta WHERE key = ?").get("wishes_fts_v1");
  if (!ftsVersion) {
    runWishTransaction(() => {
      wishesDb.exec("INSERT INTO wishes_fts(wishes_fts) VALUES ('rebuild')");
      wishesDb.prepare("INSERT INTO gateway_meta (key, value) VALUES (?, ?)").run("wishes_fts_v1", new Date().toISOString());
    });
  }
  await secureWishDatabaseFiles();
  await migrateLegacyWishes();
  wishesDb.exec("PRAGMA optimize=0x10002");
}

async function addUser(username, password) {
  const key = normalizeUsername(username);
  if (usersByKey.has(key)) return { duplicate: true };
  if (usersState.users.length >= MAX_USERS) return { full: true };
  const passwordRecord = await createPasswordRecord(username, password, "user");
  return serializeMutation(async () => {
    const key = passwordRecord.usernameKey;
    if (usersByKey.has(key)) return { duplicate: true };
    if (usersState.users.length >= MAX_USERS) return { full: true };
    const nextState = { ...usersState, users: [...usersState.users, passwordRecord] };
    await atomicWriteUsers(nextState);
    usersState = nextState;
    usersByKey.set(key, passwordRecord);
    return { user: passwordRecord };
  });
}

function publicUser(user) {
  return { username: user.username, role: user.role };
}

function publicWish(wish) {
  return {
    id: wish.id,
    text: wish.text,
    owner: wish.owner,
    createdAt: wish.createdAt ?? wish.created_at,
    seed: Number(wish.seed)
  };
}

function publicCanopyWish(wish) {
  return {
    id: wish.id,
    seed: Number(wish.seed)
  };
}

function invalidateCanopyCache() {
  canopyCache = null;
}

function findLegacyWish(user, legacyId) {
  return wishesDb.prepare(`
    SELECT id, text, owner, created_at AS createdAt, seed
    FROM wishes WHERE owner_key = ? AND legacy_id = ?
  `).get(user.usernameKey, legacyId);
}

function validateWishInput(body) {
  if (typeof body.text !== "string") return { error: "愿望内容不能为空" };
  const text = body.text.trim();
  if (text.length < 1 || text.length > MAX_WISH_TEXT_LENGTH) return { error: `愿望内容需为 1—${MAX_WISH_TEXT_LENGTH} 字` };
  if (hasControlCharacters(text, true)) return { error: "愿望内容包含无效字符" };

  let legacyId;
  if (Object.hasOwn(body, "legacyId")) {
    if (typeof body.legacyId !== "string" || !LEGACY_ID_PATTERN.test(body.legacyId)) {
      return { error: "本地愿望迁移标识格式无效" };
    }
    legacyId = body.legacyId;
  }
  return { text, legacyId };
}

async function createWish(user, input) {
  return serializeMutation(() => {
    if (input.legacyId !== undefined) {
      const existing = findLegacyWish(user, input.legacyId);
      if (existing) return { wish: existing, created: false };
    }
    const total = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM wishes").get().total);
    if (total >= MAX_WISHES) return { full: true };

    const wish = {
      id: randomUUID(),
      text: input.text,
      owner: user.username,
      createdAt: new Date().toISOString(),
      seed: randomBytes(4).readUInt32BE(0),
      ...(input.legacyId === undefined ? {} : { legacyId: input.legacyId })
    };
    wishesDb.prepare(`
      INSERT INTO wishes (id, text, owner, owner_key, created_at, seed, legacy_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(wish.id, wish.text, wish.owner, user.usernameKey, wish.createdAt, wish.seed, input.legacyId ?? null);
    invalidateCanopyCache();
    return { wish, created: true };
  });
}

async function deleteWish(user, id) {
  return serializeMutation(() => {
    const wish = wishesDb.prepare("SELECT owner_key FROM wishes WHERE id = ?").get(id);
    if (!wish) return { missing: true };
    if (user.role !== "admin" && wish.owner_key !== user.usernameKey) return { forbidden: true };
    wishesDb.prepare("DELETE FROM wishes WHERE id = ?").run(id);
    invalidateCanopyCache();
    return { deleted: true };
  });
}

async function verifyUser(username, password, syntacticallyValid) {
  const key = typeof username === "string" ? normalizeUsername(username) : "";
  const user = usersByKey.get(key);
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

function signSession(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = base64urlJson({
    sub: user.usernameKey,
    ver: user.authVersion,
    iat: now,
    exp: now + SESSION_TTL_SECONDS
  });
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
    !Number.isSafeInteger(payload.ver) ||
    payload.ver < 1 ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp) ||
    payload.iat > now + 60 ||
    payload.exp <= now ||
    payload.exp - payload.iat !== SESSION_TTL_SECONDS
  ) {
    return null;
  }
  const user = usersByKey.get(payload.sub);
  return user && user.authVersion === payload.ver ? user : null;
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

function sendSerializedJson(req, res, status, serialized, extraHeaders = {}) {
  if (res.headersSent) return;
  applyCommonSecurityHeaders(req, res);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(serialized)),
    ...extraHeaders
  });
  if (req.method === "HEAD") res.end();
  else res.end(serialized);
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
  const credentialError = validateCredentials(username, password, 3);
  const userRetry = consumeRateLimit(`login:user-ip:${normalizeUsername(username).slice(0, 64)}:${ip}`, 8, 10 * 60 * 1000);
  if (userRetry) return sendJson(req, res, 429, { error: "登录尝试过于频繁，请稍后再试" }, { "Retry-After": String(userRetry) });

  const user = await verifyUser(username, password, !credentialError);
  if (!user) {
    await new Promise((resolve) => setTimeout(resolve, 180 + randomBytes(1)[0]));
    return sendJson(req, res, 401, { error: "账号或密码不正确" });
  }
  const cookie = makeSessionCookie(req, signSession(user));
  return sendJson(req, res, 200, { ok: true, redirect: "/", user: publicUser(user) }, { "Set-Cookie": cookie });
}

async function handleRegister(req, res, host) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const ip = clientIp(req);
  const retry = consumeRateLimit(`register:ip:${ip}`, 5, 60 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "创建账号过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const globalRetry = consumeRateLimit("register:global", 100, 60 * 60 * 1000);
  if (globalRetry) return sendJson(req, res, 429, { error: "当前创建账号人数较多，请稍后再试" }, { "Retry-After": String(globalRetry) });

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

  const result = await addUser(username, password);
  if (result.duplicate) return sendJson(req, res, 409, { error: "这个账号已经存在，请换一个名字" });
  if (result.full) return sendJson(req, res, 409, { error: `账号数量已达到 ${MAX_USERS} 个的安全上限` });
  const cookie = makeSessionCookie(req, signSession(result.user));
  return sendJson(req, res, 201, { ok: true, redirect: "/", user: publicUser(result.user) }, { "Set-Cookie": cookie });
}

function handleMe(req, res, user) {
  if (req.method !== "GET") return rejectMethod(req, res, ["GET"]);
  return sendJson(req, res, 200, { user: publicUser(user) });
}

function parseWishCursor(raw) {
  if (raw.length < 1 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let cursor;
  try {
    cursor = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (
    !cursor ||
    typeof cursor !== "object" ||
    Array.isArray(cursor) ||
    Object.keys(cursor).length !== 2 ||
    typeof cursor.createdAt !== "string" ||
    cursor.createdAt.length > 40 ||
    Number.isNaN(Date.parse(cursor.createdAt)) ||
    typeof cursor.id !== "string" ||
    !WISH_ID_PATTERN.test(cursor.id)
  ) {
    return null;
  }
  return cursor;
}

function encodeWishCursor(wish) {
  return base64urlJson({ createdAt: wish.createdAt, id: wish.id });
}

function ftsLiteral(value) {
  return `"${value.replace(/"/g, '""')}"`;
}

function parseWishListQuery(parsedUrl) {
  const allowed = new Set(["limit", "cursor", "q"]);
  for (const key of parsedUrl.searchParams.keys()) {
    if (!allowed.has(key) || parsedUrl.searchParams.getAll(key).length !== 1) return { error: "愿望查询参数无效" };
  }

  const rawLimit = parsedUrl.searchParams.get("limit");
  if (rawLimit !== null && !/^[1-9]\d{0,2}$/.test(rawLimit)) return { error: "limit 必须是 1—100 的整数" };
  const limit = rawLimit === null ? 50 : Number(rawLimit);
  if (limit < 1 || limit > 100) return { error: "limit 必须是 1—100 的整数" };

  const rawQuery = parsedUrl.searchParams.get("q");
  const query = rawQuery?.trim() || "";
  if ((query && query.length < 3) || query.length > 40 || hasControlCharacters(query)) {
    return { error: "搜索内容需为 3—40 字且不能包含控制字符" };
  }

  const rawCursor = parsedUrl.searchParams.get("cursor");
  const cursor = rawCursor === null ? null : parseWishCursor(rawCursor);
  if (rawCursor !== null && !cursor) return { error: "分页游标无效或已经损坏" };
  return { limit, query, cursor };
}

function queryWishPage(input) {
  const filterParts = [];
  const filterValues = [];
  const fromClause = input.query
    ? " FROM wishes AS wishes JOIN wishes_fts ON wishes_fts.rowid = wishes.rowid"
    : " FROM wishes AS wishes";
  if (input.query) {
    filterParts.push("wishes_fts MATCH ?");
    filterValues.push(ftsLiteral(input.query));
  }
  const totalWhere = filterParts.length ? ` WHERE ${filterParts.join(" AND ")}` : "";
  const total = Number(wishesDb.prepare(`SELECT COUNT(*) AS total${fromClause}${totalWhere}`).get(...filterValues).total);

  const pageParts = [...filterParts];
  const pageValues = [...filterValues];
  if (input.cursor) {
    pageParts.push("(wishes.created_at < ? OR (wishes.created_at = ? AND wishes.id < ?))");
    pageValues.push(input.cursor.createdAt, input.cursor.createdAt, input.cursor.id);
  }
  const pageWhere = pageParts.length ? ` WHERE ${pageParts.join(" AND ")}` : "";
  const rows = wishesDb.prepare(`
    SELECT wishes.id, wishes.text, wishes.owner, wishes.created_at AS createdAt, wishes.seed
    ${fromClause}${pageWhere}
    ORDER BY wishes.created_at DESC, wishes.id DESC
    LIMIT ?
  `).all(...pageValues, input.limit + 1).map(publicWish);
  const hasMore = rows.length > input.limit;
  const wishes = hasMore ? rows.slice(0, input.limit) : rows;
  return {
    wishes,
    total,
    nextCursor: hasMore ? encodeWishCursor(wishes[wishes.length - 1]) : null
  };
}

function currentCanopy() {
  if (canopyCache) return canopyCache;
  const total = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM wishes").get().total);
  const blossoms = wishesDb.prepare(`
    SELECT id, seed FROM wishes ORDER BY created_at DESC, id DESC LIMIT ?
  `).all(CANOPY_LIMIT).map(publicCanopyWish);
  const serialized = JSON.stringify({ blossoms, total, shown: blossoms.length });
  const fingerprint = createHmac("sha256", SESSION_SECRET).update(serialized).digest("base64url").slice(0, 32);
  canopyCache = { serialized, etag: `"canopy-${fingerprint}"` };
  return canopyCache;
}

function handleCanopy(req, res) {
  if (req.method !== "GET") return rejectMethod(req, res, ["GET"]);
  const retry = consumeRateLimit(`wishes:canopy:ip:${clientIp(req)}`, 30, 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "刷新桃树过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const globalRetry = consumeRateLimit("wishes:canopy:global", 300, 60 * 1000);
  if (globalRetry) return sendJson(req, res, 429, { error: "当前查看桃树的人较多，请稍后再试" }, { "Retry-After": String(globalRetry) });
  const canopy = currentCanopy();
  const cacheHeaders = {
    "Cache-Control": "private, max-age=5, stale-while-revalidate=15",
    ETag: canopy.etag,
    Vary: "Cookie"
  };
  if (req.headers["if-none-match"] === canopy.etag) {
    applyCommonSecurityHeaders(req, res);
    res.writeHead(304, cacheHeaders);
    return res.end();
  }
  return sendSerializedJson(req, res, 200, canopy.serialized, cacheHeaders);
}

async function handleWishes(req, res, host, user, parsedUrl) {
  if (req.method === "GET") {
    const input = parseWishListQuery(parsedUrl);
    if (input.error) return sendJson(req, res, 400, { error: input.error });
    const ip = clientIp(req);
    const rateKey = input.query
      ? `wishes:search:user-ip:${user.usernameKey}:${ip}`
      : `wishes:get:${user.usernameKey}:${ip}:list`;
    const retry = consumeRateLimit(rateKey, input.query ? 10 : 120, 60 * 1000);
    if (retry) return sendJson(req, res, 429, { error: "刷新愿望过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
    if (input.query) {
      const globalRetry = consumeRateLimit("wishes:search:global", 120, 60 * 1000);
      if (globalRetry) return sendJson(req, res, 429, { error: "当前搜索人数较多，请稍后再试" }, { "Retry-After": String(globalRetry) });
    }
    return sendJson(req, res, 200, queryWishPage(input));
  }
  if (req.method !== "POST") return rejectMethod(req, res, ["GET", "POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const input = validateWishInput(body);
  if (input.error) return sendJson(req, res, 400, { error: input.error });
  const migration = input.legacyId !== undefined;
  if (migration) {
    const existing = findLegacyWish(user, input.legacyId);
    if (existing) return sendJson(req, res, 200, { wish: publicWish(existing) });
  }
  const retry = consumeRateLimit(
    `wishes:${migration ? "migrate" : "create"}:${user.usernameKey}:${clientIp(req)}`,
    migration ? 200 : 30,
    10 * 60 * 1000
  );
  if (retry) return sendJson(req, res, 429, { error: migration ? "本地愿望迁移过于频繁，请稍后再试" : "许愿过于频繁，请稍后再试" }, { "Retry-After": String(retry) });

  const result = await createWish(user, input);
  if (result.full) return sendJson(req, res, 409, { error: `桃树已达到 ${MAX_WISHES} 条愿望的安全容量上限` });
  return sendJson(req, res, result.created ? 201 : 200, { wish: publicWish(result.wish) });
}

async function handleWishById(req, res, host, user, id) {
  if (req.method === "GET") {
    const retry = consumeRateLimit(`wishes:detail:${user.usernameKey}:${clientIp(req)}`, 120, 60 * 1000);
    if (retry) return sendJson(req, res, 429, { error: "查看愿望过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
    const wish = wishesDb.prepare(`
      SELECT id, text, owner, created_at AS createdAt, seed FROM wishes WHERE id = ?
    `).get(id);
    if (!wish) return sendJson(req, res, 404, { error: "愿望不存在或已经被删除" });
    return sendJson(req, res, 200, { wish: publicWish(wish) });
  }
  if (req.method !== "DELETE") return rejectMethod(req, res, ["GET", "DELETE"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`wishes:delete:${user.usernameKey}:${clientIp(req)}`, 60, 10 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "删除操作过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const result = await deleteWish(user, id);
  if (result.missing) return sendJson(req, res, 404, { error: "愿望不存在或已经被删除" });
  if (result.forbidden) return sendJson(req, res, 403, { error: "只能删除自己创建的愿望" });
  applyCommonSecurityHeaders(req, res);
  res.writeHead(204, { "Cache-Control": "no-store" });
  return res.end();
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

  if (!user && !EXEMPT_PATHS.has(pathname)) {
    if (pathname.startsWith("/api/")) {
      return sendJson(req, res, 401, { error: "登录状态已失效，请重新登录" }, presentedCookie ? { "Set-Cookie": clearSessionCookie(req) } : {});
    }
    return redirect(req, res, "/login", Boolean(presentedCookie));
  }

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
  if (pathname === "/api/me") return handleMe(req, res, user);
  if (pathname === "/api/wishes/canopy") return handleCanopy(req, res, user);
  if (pathname === "/api/wishes") return handleWishes(req, res, host, user, parsedUrl);
  const wishDeleteMatch = pathname.match(/^\/api\/wishes\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/);
  if (wishDeleteMatch) return handleWishById(req, res, host, user, wishDeleteMatch[1]);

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
  await initializeWishes();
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

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      try {
        wishesDb.exec("PRAGMA optimize");
        wishesDb.close();
      } catch (error) {
        console.error(`关闭愿望数据库失败：${error.message}`);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("登录网关启动失败：", error);
  process.exitCode = 1;
});
