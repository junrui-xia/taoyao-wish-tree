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
const MAX_COMMENTS = readInteger("MAX_COMMENTS", 200_000, 1, 2_000_000);
const MAX_LIKES = readInteger("MAX_LIKES", 1_000_000, 1, 5_000_000);
const MAX_LIKES_PER_ACTOR = readInteger("MAX_LIKES_PER_ACTOR", 20_000, 1, 1_000_000);
const MAX_TOGETHER_TREES = readInteger("MAX_TOGETHER_TREES", 100_000, 1, 1_000_000);
const CANOPY_LIMIT = 20_000;
const SESSION_TTL_SECONDS = readInteger("SESSION_TTL_SECONDS", 7 * 24 * 60 * 60, 300, 90 * 24 * 60 * 60);
const TRUST_PROXY = readBoolean("TRUST_PROXY", false);
const SESSION_COOKIE = "taoyao_session";
const VISITOR_COOKIE = "taoyao_visitor";
const VISITOR_COOKIE_BYTES = 32;
const VISITOR_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const VISITOR_HASH_DOMAIN = Buffer.from("taoyao.site-visitor.v1\0", "utf8");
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
const TOGETHER_ID_PATTERN = /^[A-Za-z0-9_-]{24}$/;
const MAX_WISH_TEXT_LENGTH = 120;
const MAX_COMMENT_TEXT_LENGTH = 150;
const MAX_COMMENTS_PER_WISH = 100;
const MAX_COMMENTS_PER_AUTHOR = 500;
const MAX_NOTIFICATIONS_PER_RECIPIENT = 100;
const MAX_TOGETHER_PER_CREATOR = 20;
const MAX_TOGETHER_NICKNAME_LENGTH = 24;
const MAX_TOGETHER_VOW_LENGTH = 150;
const WISH_KINDS = new Set(["blossom", "golden", "red-knot", "lantern"]);

let usersState;
let usersByKey;
let wishesDb;
let insertSiteVisitorStatement;
let countSiteVisitorsStatement;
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
  const normalizedUsers = [];
  for (const user of value.users) {
    if (!user || typeof user !== "object" || typeof user.username !== "string" || !USERNAME_PATTERN.test(user.username)) {
      throw new Error("账号文件中存在无效用户名");
    }
    const key = normalizeUsername(user.username);
    if (user.usernameKey !== key || names.has(key)) throw new Error("账号文件中存在重复或未规范化的用户名");
    names.add(key);
    const role = user.role === undefined ? "user" : user.role;
    if (!new Set(["user", "admin"]).has(role)) throw new Error(`账号 ${user.username} 的角色无效`);
    const authVersion = user.authVersion === undefined ? 1 : user.authVersion;
    if (!Number.isSafeInteger(authVersion) || authVersion < 1) throw new Error(`账号 ${user.username} 的会话版本无效`);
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
    normalizedUsers.push(
      role === user.role && authVersion === user.authVersion
        ? user
        : { ...user, role, authVersion }
    );
  }
  return normalizedUsers.every((user, index) => user === value.users[index])
    ? value
    : { ...value, users: normalizedUsers };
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
  let usersFileExists = true;
  try {
    const serialized = await fs.readFile(USERS_FILE, "utf8");
    const parsed = JSON.parse(serialized);
    usersState = validateStoredState(parsed);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    usersState = { version: 1, users: [] };
    usersFileExists = false;
  }

  const existingAdmin = usersState.users.find((user) => user.usernameKey === "admin");
  if (existingAdmin && existingAdmin.role !== "admin") {
    throw new Error("账号 admin 已存在但不是管理员；为避免静默提权，网关已拒绝启动");
  }

  if (!existingAdmin) {
    const bootstrapPassword = process.env.ADMIN_BOOTSTRAP_PASSWORD;
    if (typeof bootstrapPassword !== "string" || bootstrapPassword.length === 0) {
      throw new Error("缺少管理员账号 admin；首次启动必须通过 ADMIN_BOOTSTRAP_PASSWORD 提供强密码");
    }
    const characterLength = [...bootstrapPassword].length;
    if (
      Buffer.byteLength(bootstrapPassword, "utf8") < 32 ||
      characterLength > 128 ||
      /\p{Cc}/u.test(bootstrapPassword)
    ) {
      throw new Error("ADMIN_BOOTSTRAP_PASSWORD 必须至少 32 个 UTF-8 字节、不超过 128 个字符、不含控制字符，且不得使用历史公开默认口令");
    }
    if (usersState.users.length >= MAX_USERS) {
      throw new Error(`账号数量已达到 ${MAX_USERS} 的安全上限，无法引导管理员`);
    }
    const adminRecord = await createPasswordRecord("admin", bootstrapPassword, "admin");
    usersState = validateStoredState({
      ...usersState,
      users: [...usersState.users, adminRecord]
    });
    await atomicWriteUsers(usersState);
    usersFileExists = true;
    console.info(`管理员账号已完成首次安全引导：${USERS_FILE}`);
  }

  if (usersFileExists) {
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
    CREATE INDEX IF NOT EXISTS wishes_owner_index ON wishes(owner_key);
    CREATE TABLE IF NOT EXISTS gateway_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS site_visitors (
      visitor_hash BLOB PRIMARY KEY,
      first_seen_at TEXT NOT NULL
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
    CREATE TABLE IF NOT EXISTS wish_decorations (
      wish_id TEXT PRIMARY KEY REFERENCES wishes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('blossom', 'golden', 'red-knot', 'lantern'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS wish_likes (
      wish_id TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
      actor_key TEXT NOT NULL,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (wish_id, actor_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS wish_comments (
      id TEXT PRIMARY KEY,
      wish_id TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      author_key TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_wish_comments_wish_created
      ON wish_comments(wish_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_wish_comments_author_created
      ON wish_comments(author_key, created_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS wish_notifications (
      id TEXT PRIMARY KEY,
      recipient_key TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('like', 'comment')),
      wish_id TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      actor_key TEXT NOT NULL,
      text TEXT NOT NULL,
      comment_id TEXT REFERENCES wish_comments(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      read_at TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_wish_notifications_like_unique
      ON wish_notifications(recipient_key, wish_id, actor_key, type)
      WHERE type = 'like';
    CREATE INDEX IF NOT EXISTS idx_wish_notifications_recipient_created
      ON wish_notifications(recipient_key, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_wish_notifications_recipient_unread
      ON wish_notifications(recipient_key, created_at DESC)
      WHERE read_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_wish_notifications_wish_id
      ON wish_notifications(wish_id);
    CREATE INDEX IF NOT EXISTS idx_wish_notifications_comment_id
      ON wish_notifications(comment_id)
      WHERE comment_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS together_trees (
      id TEXT PRIMARY KEY,
      creator_key TEXT NOT NULL,
      nickname_a TEXT NOT NULL,
      nickname_b TEXT NOT NULL,
      vow TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_together_trees_creator_created
      ON together_trees(creator_key, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_wish_likes_actor_created
      ON wish_likes(actor_key, created_at DESC, wish_id);
  `);
  insertSiteVisitorStatement = wishesDb.prepare(`
    INSERT OR IGNORE INTO site_visitors (visitor_hash, first_seen_at)
    VALUES (?, ?)
  `);
  countSiteVisitorsStatement = wishesDb.prepare("SELECT COUNT(*) AS total FROM site_visitors");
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
    seed: Number(wish.seed),
    kind: WISH_KINDS.has(wish.kind) ? wish.kind : "blossom"
  };
}

function publicCanopyWish(wish) {
  return {
    id: wish.id,
    seed: Number(wish.seed),
    kind: WISH_KINDS.has(wish.kind) ? wish.kind : "blossom"
  };
}

function invalidateCanopyCache() {
  canopyCache = null;
}

function findLegacyWish(user, legacyId) {
  return wishesDb.prepare(`
    SELECT wishes.id, wishes.text, wishes.owner, wishes.created_at AS createdAt, wishes.seed,
      COALESCE(decorations.kind, 'blossom') AS kind
    FROM wishes
    LEFT JOIN wish_decorations AS decorations ON decorations.wish_id = wishes.id
    WHERE wishes.owner_key = ? AND wishes.legacy_id = ?
  `).get(user.usernameKey, legacyId);
}

function validateWishInput(body) {
  if (typeof body.text !== "string") return { error: "愿望内容不能为空" };
  const text = body.text.trim();
  if (text.length < 1 || text.length > MAX_WISH_TEXT_LENGTH) return { error: `愿望内容需为 1—${MAX_WISH_TEXT_LENGTH} 字` };
  if (hasControlCharacters(text, true)) return { error: "愿望内容包含无效字符" };

  const kind = body.kind === undefined ? "blossom" : body.kind;
  if (typeof kind !== "string" || !WISH_KINDS.has(kind)) {
    return { error: "心愿形态无效" };
  }

  let legacyId;
  if (Object.hasOwn(body, "legacyId")) {
    if (typeof body.legacyId !== "string" || !LEGACY_ID_PATTERN.test(body.legacyId)) {
      return { error: "本地愿望迁移标识格式无效" };
    }
    legacyId = body.legacyId;
  }
  return { text, legacyId, kind };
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
      kind: input.kind,
      ...(input.legacyId === undefined ? {} : { legacyId: input.legacyId })
    };
    runWishTransaction(() => {
      wishesDb.prepare(`
        INSERT INTO wishes (id, text, owner, owner_key, created_at, seed, legacy_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(wish.id, wish.text, wish.owner, user.usernameKey, wish.createdAt, wish.seed, input.legacyId ?? null);
      wishesDb.prepare(`
        INSERT INTO wish_decorations (wish_id, kind) VALUES (?, ?)
      `).run(wish.id, wish.kind);
    });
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

function validateAdminWishDeleteInput(body) {
  if (Object.keys(body).some((key) => key !== "targetUsername" && key !== "kind")) {
    return { error: "批量删除参数无效" };
  }
  if (typeof body.targetUsername !== "string") return { error: "目标用户名不能为空" };
  const targetUsername = body.targetUsername.trim();
  if (!targetUsername) return { error: "目标用户名不能为空" };
  if (!USERNAME_PATTERN.test(targetUsername)) return { error: "目标用户名格式无效" };

  const targetUser = usersByKey.get(normalizeUsername(targetUsername));
  if (!targetUser) return { missing: true };

  let kind;
  if (Object.hasOwn(body, "kind")) {
    if (typeof body.kind !== "string" || !WISH_KINDS.has(body.kind)) {
      return { error: "心愿形态无效" };
    }
    kind = body.kind;
  }
  return { targetUsernameKey: targetUser.usernameKey, kind };
}

async function deleteWishesForOwner(targetUsernameKey, kind) {
  return serializeMutation(() => {
    const deleted = runWishTransaction(() => {
      const result = kind === undefined
        ? wishesDb.prepare("DELETE FROM wishes WHERE owner_key = ?").run(targetUsernameKey)
        : wishesDb.prepare(`
            DELETE FROM wishes
            WHERE owner_key = ?
              AND COALESCE(
                (SELECT kind FROM wish_decorations WHERE wish_decorations.wish_id = wishes.id),
                'blossom'
              ) = ?
          `).run(targetUsernameKey, kind);
      if (wishesDb.prepare("PRAGMA foreign_key_check").get()) {
        throw new Error("批量删除后外键级联校验失败");
      }
      return Number(result.changes);
    });
    if (deleted > 0) invalidateCanopyCache();
    return { deleted };
  });
}

function publicComment(comment) {
  return {
    id: comment.id,
    author: comment.author,
    text: comment.text,
    createdAt: comment.createdAt ?? comment.created_at
  };
}

function publicTogether(together) {
  return {
    id: together.id,
    nicknameA: together.nicknameA ?? together.nickname_a,
    nicknameB: together.nicknameB ?? together.nickname_b,
    vow: together.vow,
    createdAt: together.createdAt ?? together.created_at
  };
}

function pruneRecipientNotifications(recipientKey) {
  wishesDb.prepare(`
    DELETE FROM wish_notifications
    WHERE recipient_key = ? AND id IN (
      SELECT id
      FROM wish_notifications
      WHERE recipient_key = ?
      ORDER BY created_at DESC, id DESC
      LIMIT -1 OFFSET ?
    )
  `).run(recipientKey, recipientKey, MAX_NOTIFICATIONS_PER_RECIPIENT);
}

function queryWishDetail(user, id) {
  const wish = wishesDb.prepare(`
    SELECT wishes.id, wishes.text, wishes.owner, wishes.created_at AS createdAt, wishes.seed,
      COALESCE(decorations.kind, 'blossom') AS kind
    FROM wishes
    LEFT JOIN wish_decorations AS decorations ON decorations.wish_id = wishes.id
    WHERE wishes.id = ?
  `).get(id);
  if (!wish) return null;

  const likeCount = Number(wishesDb.prepare(
    "SELECT COUNT(*) AS total FROM wish_likes WHERE wish_id = ?"
  ).get(id).total);
  const likedByMe = Boolean(wishesDb.prepare(
    "SELECT 1 AS liked FROM wish_likes WHERE wish_id = ? AND actor_key = ?"
  ).get(id, user.usernameKey));
  const comments = wishesDb.prepare(`
    SELECT id, author, text, created_at AS createdAt
    FROM wish_comments
    WHERE wish_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  `).all(id).map(publicComment).reverse();
  return { wish: publicWish(wish), likeCount, likedByMe, comments };
}

async function likeWish(user, wishId) {
  return serializeMutation(() => runWishTransaction(() => {
    const wish = wishesDb.prepare(
      "SELECT owner_key FROM wishes WHERE id = ?"
    ).get(wishId);
    if (!wish) return { missing: true };

    const existing = wishesDb.prepare(
      "SELECT 1 AS liked FROM wish_likes WHERE wish_id = ? AND actor_key = ?"
    ).get(wishId, user.usernameKey);
    if (existing) {
      const likeCount = Number(wishesDb.prepare(
        "SELECT COUNT(*) AS total FROM wish_likes WHERE wish_id = ?"
      ).get(wishId).total);
      return { likeCount, liked: true };
    }
    const globalTotal = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM wish_likes").get().total);
    if (globalTotal >= MAX_LIKES) return { full: "global" };
    const actorTotal = Number(wishesDb.prepare(
      "SELECT COUNT(*) AS total FROM wish_likes WHERE actor_key = ?"
    ).get(user.usernameKey).total);
    if (actorTotal >= MAX_LIKES_PER_ACTOR) return { full: "actor" };

    const createdAt = new Date().toISOString();
    wishesDb.prepare(`
      INSERT INTO wish_likes (wish_id, actor_key, actor, created_at)
      VALUES (?, ?, ?, ?)
    `).run(wishId, user.usernameKey, user.username, createdAt);
    if (wish.owner_key !== user.usernameKey) {
      wishesDb.prepare(`
        INSERT INTO wish_notifications
          (id, recipient_key, type, wish_id, actor, actor_key, text, comment_id, created_at, read_at)
        VALUES (?, ?, 'like', ?, ?, ?, '', NULL, ?, NULL)
      `).run(randomUUID(), wish.owner_key, wishId, user.username, user.usernameKey, createdAt);
      pruneRecipientNotifications(wish.owner_key);
    }
    const likeCount = Number(wishesDb.prepare(
      "SELECT COUNT(*) AS total FROM wish_likes WHERE wish_id = ?"
    ).get(wishId).total);
    return { likeCount, liked: true };
  }));
}

function validateCommentInput(body) {
  if (!body || typeof body.text !== "string") return { error: "回响内容不能为空" };
  const text = body.text.trim();
  if (text.length < 1 || text.length > MAX_COMMENT_TEXT_LENGTH) {
    return { error: `回响内容需为 1—${MAX_COMMENT_TEXT_LENGTH} 字` };
  }
  if (hasControlCharacters(text, true)) return { error: "回响内容包含无效字符" };
  return { text };
}

async function createWishComment(user, wishId, input) {
  return serializeMutation(() => runWishTransaction(() => {
    const wish = wishesDb.prepare(
      "SELECT owner_key FROM wishes WHERE id = ?"
    ).get(wishId);
    if (!wish) return { missing: true };

    const globalTotal = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM wish_comments").get().total);
    if (globalTotal >= MAX_COMMENTS) return { full: "global" };
    const wishTotal = Number(wishesDb.prepare(
      "SELECT COUNT(*) AS total FROM wish_comments WHERE wish_id = ?"
    ).get(wishId).total);
    if (wishTotal >= MAX_COMMENTS_PER_WISH) return { full: "wish" };
    const authorTotal = Number(wishesDb.prepare(
      "SELECT COUNT(*) AS total FROM wish_comments WHERE author_key = ?"
    ).get(user.usernameKey).total);
    if (authorTotal >= MAX_COMMENTS_PER_AUTHOR) return { full: "author" };

    const comment = {
      id: randomUUID(),
      author: user.username,
      text: input.text,
      createdAt: new Date().toISOString()
    };
    wishesDb.prepare(`
      INSERT INTO wish_comments (id, wish_id, author, author_key, text, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(comment.id, wishId, comment.author, user.usernameKey, comment.text, comment.createdAt);
    if (wish.owner_key !== user.usernameKey) {
      wishesDb.prepare(`
        INSERT INTO wish_notifications
          (id, recipient_key, type, wish_id, actor, actor_key, text, comment_id, created_at, read_at)
        VALUES (?, ?, 'comment', ?, ?, ?, ?, ?, ?, NULL)
      `).run(
        randomUUID(),
        wish.owner_key,
        wishId,
        user.username,
        user.usernameKey,
        comment.text,
        comment.id,
        comment.createdAt
      );
      pruneRecipientNotifications(wish.owner_key);
    }
    return { comment: publicComment(comment) };
  }));
}

async function deleteWishComment(user, wishId, commentId) {
  return serializeMutation(() => runWishTransaction(() => {
    const comment = wishesDb.prepare(`
      SELECT author_key FROM wish_comments WHERE id = ? AND wish_id = ?
    `).get(commentId, wishId);
    if (!comment) return { missing: true };
    if (user.role !== "admin" && comment.author_key !== user.usernameKey) return { forbidden: true };
    wishesDb.prepare(
      "DELETE FROM wish_comments WHERE id = ? AND wish_id = ?"
    ).run(commentId, wishId);
    return { deleted: true };
  }));
}

function queryEchoes(user) {
  const unread = Number(wishesDb.prepare(`
    SELECT COUNT(*) AS total
    FROM wish_notifications
    WHERE recipient_key = ? AND read_at IS NULL
  `).get(user.usernameKey).total);
  const echoes = wishesDb.prepare(`
    SELECT id, type, wish_id AS wishId, actor, text, created_at AS createdAt
    FROM wish_notifications
    WHERE recipient_key = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  `).all(user.usernameKey).map((echo) => ({
    id: echo.id,
    type: echo.type,
    wishId: echo.wishId,
    actor: echo.actor,
    text: echo.text,
    createdAt: echo.createdAt
  }));
  return { echoes, unread };
}

async function markEchoesRead(user) {
  return serializeMutation(() => runWishTransaction(() => {
    wishesDb.prepare(`
      UPDATE wish_notifications SET read_at = ?
      WHERE recipient_key = ? AND read_at IS NULL
    `).run(new Date().toISOString(), user.usernameKey);
    return { ok: true, unread: 0 };
  }));
}

function validateTogetherInput(body) {
  const nicknameA = typeof body?.nicknameA === "string" ? body.nicknameA.trim() : "";
  const nicknameB = typeof body?.nicknameB === "string" ? body.nicknameB.trim() : "";
  const vow = typeof body?.vow === "string" ? body.vow.trim() : "";
  if (
    nicknameA.length < 1 ||
    nicknameA.length > MAX_TOGETHER_NICKNAME_LENGTH ||
    hasControlCharacters(nicknameA)
  ) {
    return { error: `第一位昵称需为 1—${MAX_TOGETHER_NICKNAME_LENGTH} 字` };
  }
  if (
    nicknameB.length < 1 ||
    nicknameB.length > MAX_TOGETHER_NICKNAME_LENGTH ||
    hasControlCharacters(nicknameB)
  ) {
    return { error: `第二位昵称需为 1—${MAX_TOGETHER_NICKNAME_LENGTH} 字` };
  }
  if (vow.length < 1 || vow.length > MAX_TOGETHER_VOW_LENGTH || hasControlCharacters(vow, true)) {
    return { error: `共同誓言需为 1—${MAX_TOGETHER_VOW_LENGTH} 字` };
  }
  return { nicknameA, nicknameB, vow };
}

async function createTogether(user, input) {
  return serializeMutation(() => runWishTransaction(() => {
    const globalTotal = Number(wishesDb.prepare("SELECT COUNT(*) AS total FROM together_trees").get().total);
    if (globalTotal >= MAX_TOGETHER_TREES) return { full: "global" };
    const creatorTotal = Number(wishesDb.prepare(
      "SELECT COUNT(*) AS total FROM together_trees WHERE creator_key = ?"
    ).get(user.usernameKey).total);
    if (creatorTotal >= MAX_TOGETHER_PER_CREATOR) return { full: "creator" };
    const together = {
      id: randomBytes(18).toString("base64url"),
      nicknameA: input.nicknameA,
      nicknameB: input.nicknameB,
      vow: input.vow,
      createdAt: new Date().toISOString()
    };
    wishesDb.prepare(`
      INSERT INTO together_trees
        (id, creator_key, nickname_a, nickname_b, vow, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      together.id,
      user.usernameKey,
      together.nicknameA,
      together.nicknameB,
      together.vow,
      together.createdAt
    );
    return { together: publicTogether(together) };
  }));
}

function queryTogether(id) {
  const together = wishesDb.prepare(`
    SELECT id, nickname_a AS nicknameA, nickname_b AS nicknameB, vow, created_at AS createdAt
    FROM together_trees WHERE id = ?
  `).get(id);
  return together ? publicTogether(together) : null;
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

function makeVisitorCookie(req, value) {
  const attributes = [
    `${VISITOR_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${VISITOR_COOKIE_MAX_AGE_SECONDS}`
  ];
  if (COOKIE_SECURE || effectiveProtocol(req) === "https") attributes.push("Secure");
  return attributes.join("; ");
}

function decodeVisitorCookie(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64url");
  if (decoded.byteLength !== VISITOR_COOKIE_BYTES || decoded.toString("base64url") !== value) return null;
  return decoded;
}

function visitorHash(identifier) {
  return createHmac("sha256", SESSION_SECRET)
    .update(VISITOR_HASH_DOMAIN)
    .update(identifier)
    .digest();
}

function isCountableHtmlNavigation(req, pathname) {
  if (req.method !== "GET" || (pathname !== "/" && pathname !== "/login")) return false;
  const purpose = `${req.headers.purpose || ""},${req.headers["sec-purpose"] || ""}`.toLowerCase();
  if (purpose.includes("prefetch")) return false;
  const destination = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const mode = String(req.headers["sec-fetch-mode"] || "").toLowerCase();
  const accept = String(req.headers.accept || "").toLowerCase();
  return destination === "document" || mode === "navigate" || accept.includes("text/html");
}

function recordSiteVisitor(req) {
  const presentedValue = readCookie(req, VISITOR_COOKIE);
  const presentedIdentifier = decodeVisitorCookie(presentedValue);
  const identifier = presentedIdentifier || randomBytes(VISITOR_COOKIE_BYTES);
  try {
    insertSiteVisitorStatement.run(visitorHash(identifier), new Date().toISOString());
  } catch (error) {
    console.error(`访客统计写入失败：${error.message}`);
  }
  if (presentedIdentifier) return null;
  return makeVisitorCookie(req, identifier.toString("base64url"));
}

function appendSetCookie(res, cookies) {
  const additions = Array.isArray(cookies) ? cookies : [cookies];
  const current = res.getHeader("Set-Cookie");
  const existing = current === undefined ? [] : Array.isArray(current) ? current : [String(current)];
  res.setHeader("Set-Cookie", [...existing, ...additions]);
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
  if (clearCookie) appendSetCookie(res, clearSessionCookie(req));
  res.writeHead(303, headers);
  res.end();
}

function safeReturnTo(value) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlCharacters(value)
  ) {
    return "/";
  }
  try {
    const parsed = new URL(value, "http://gateway.invalid");
    if (parsed.origin !== "http://gateway.invalid") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}` || "/";
  } catch {
    return "/";
  }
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
  return sendJson(req, res, 200, {
    ok: true,
    redirect: safeReturnTo(body.returnTo),
    user: publicUser(user)
  }, { "Set-Cookie": cookie });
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
  return sendJson(req, res, 201, {
    ok: true,
    redirect: safeReturnTo(body.returnTo),
    user: publicUser(result.user)
  }, { "Set-Cookie": cookie });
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
  const allowed = new Set(["limit", "cursor", "q", "kind"]);
  for (const key of parsedUrl.searchParams.keys()) {
    if (!allowed.has(key) || (key !== "kind" && parsedUrl.searchParams.getAll(key).length !== 1)) {
      return { error: "愿望查询参数无效" };
    }
  }

  const rawKinds = parsedUrl.searchParams.getAll("kind");
  if (rawKinds.length > WISH_KINDS.size || rawKinds.some((kind) => !WISH_KINDS.has(kind))) {
    return { error: "心愿形态筛选参数无效" };
  }
  const kinds = [...new Set(rawKinds)];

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
  return { limit, query, cursor, kinds };
}

function queryWishPage(input) {
  const filterParts = [];
  const filterValues = [];
  const fromClause = input.query
    ? ` FROM wishes AS wishes
        JOIN wishes_fts ON wishes_fts.rowid = wishes.rowid
        LEFT JOIN wish_decorations AS decorations ON decorations.wish_id = wishes.id`
    : ` FROM wishes AS wishes
        LEFT JOIN wish_decorations AS decorations ON decorations.wish_id = wishes.id`;
  if (input.query) {
    filterParts.push("wishes_fts MATCH ?");
    filterValues.push(ftsLiteral(input.query));
  }
  if (input.kinds.length) {
    filterParts.push(`COALESCE(decorations.kind, 'blossom') IN (${input.kinds.map(() => "?").join(", ")})`);
    filterValues.push(...input.kinds);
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
    SELECT wishes.id, wishes.text, wishes.owner, wishes.created_at AS createdAt, wishes.seed,
      COALESCE(decorations.kind, 'blossom') AS kind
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
    SELECT wishes.id, wishes.seed, COALESCE(decorations.kind, 'blossom') AS kind
    FROM wishes
    LEFT JOIN wish_decorations AS decorations ON decorations.wish_id = wishes.id
    ORDER BY wishes.created_at DESC, wishes.id DESC
    LIMIT ?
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
    const detail = queryWishDetail(user, id);
    if (!detail) return sendJson(req, res, 404, { error: "愿望不存在或已经被删除" });
    return sendJson(req, res, 200, detail);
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

async function handleWishLike(req, res, host, user, wishId) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`wishes:like:${user.usernameKey}:${clientIp(req)}`, 120, 10 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "赠予春风过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const globalRetry = consumeRateLimit("wishes:like:global", 3000, 10 * 60 * 1000);
  if (globalRetry) return sendJson(req, res, 429, { error: "当前赠予春风的人较多，请稍后再试" }, { "Retry-After": String(globalRetry) });

  const result = await likeWish(user, wishId);
  if (result.missing) return sendJson(req, res, 404, { error: "愿望不存在或已经被删除" });
  if (result.full === "actor") return sendJson(req, res, 409, { error: "你赠予的春风已达到安全容量上限" });
  if (result.full === "global") return sendJson(req, res, 409, { error: "全站春风记录已达到安全容量上限" });
  return sendJson(req, res, 200, result);
}

async function handleWishComments(req, res, host, user, wishId) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`wishes:comment:${user.usernameKey}:${clientIp(req)}`, 30, 10 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "寄送回响过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const globalRetry = consumeRateLimit("wishes:comment:global", 600, 10 * 60 * 1000);
  if (globalRetry) return sendJson(req, res, 429, { error: "当前寄送回响的人较多，请稍后再试" }, { "Retry-After": String(globalRetry) });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const input = validateCommentInput(body);
  if (input.error) return sendJson(req, res, 400, { error: input.error });
  const result = await createWishComment(user, wishId, input);
  if (result.missing) return sendJson(req, res, 404, { error: "愿望不存在或已经被删除" });
  if (result.full === "wish") return sendJson(req, res, 409, { error: `每个愿望最多保留 ${MAX_COMMENTS_PER_WISH} 缕回响` });
  if (result.full === "author") return sendJson(req, res, 409, { error: `你寄出的回响已达到 ${MAX_COMMENTS_PER_AUTHOR} 条安全上限` });
  if (result.full === "global") return sendJson(req, res, 409, { error: `全站回响已达到 ${MAX_COMMENTS} 条安全容量上限` });
  return sendJson(req, res, 201, result);
}

async function handleWishCommentById(req, res, host, user, wishId, commentId) {
  if (req.method !== "DELETE") return rejectMethod(req, res, ["DELETE"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`wishes:comment-delete:${user.usernameKey}:${clientIp(req)}`, 60, 10 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "删除回响过于频繁，请稍后再试" }, { "Retry-After": String(retry) });

  const result = await deleteWishComment(user, wishId, commentId);
  if (result.missing) return sendJson(req, res, 404, { error: "回响不存在或已经被删除" });
  if (result.forbidden) return sendJson(req, res, 403, { error: "只能删除自己寄出的回响" });
  applyCommonSecurityHeaders(req, res);
  res.writeHead(204, { "Cache-Control": "no-store" });
  return res.end();
}

function handleEchoes(req, res, user) {
  if (req.method !== "GET") return rejectMethod(req, res, ["GET"]);
  const retry = consumeRateLimit(`echoes:get:${user.usernameKey}:${clientIp(req)}`, 120, 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "查看春风回响过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  return sendJson(req, res, 200, queryEchoes(user));
}

async function handleEchoesRead(req, res, host, user) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`echoes:read:${user.usernameKey}:${clientIp(req)}`, 60, 10 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "标记回响过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  return sendJson(req, res, 200, await markEchoesRead(user));
}

async function handleTogether(req, res, host, user) {
  if (req.method !== "POST") return rejectMethod(req, res, ["POST"]);
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });
  const retry = consumeRateLimit(`together:create:${user.usernameKey}:${clientIp(req)}`, 20, 60 * 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "结伴同心创建过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const globalRetry = consumeRateLimit("together:create:global", 300, 60 * 60 * 1000);
  if (globalRetry) return sendJson(req, res, 429, { error: "当前结伴同心的人较多，请稍后再试" }, { "Retry-After": String(globalRetry) });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const input = validateTogetherInput(body);
  if (input.error) return sendJson(req, res, 400, { error: input.error });
  const result = await createTogether(user, input);
  if (result.full === "creator") return sendJson(req, res, 409, { error: `每位许愿人最多保留 ${MAX_TOGETHER_PER_CREATOR} 份同心约定` });
  if (result.full === "global") return sendJson(req, res, 409, { error: `同心约定已达到 ${MAX_TOGETHER_TREES} 条安全容量上限` });
  return sendJson(req, res, 201, result);
}

function handleTogetherById(req, res, user, id) {
  if (req.method !== "GET") return rejectMethod(req, res, ["GET"]);
  const retry = consumeRateLimit(`together:get:${user.usernameKey}:${clientIp(req)}`, 120, 60 * 1000);
  if (retry) return sendJson(req, res, 429, { error: "查看同心树过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  const together = queryTogether(id);
  if (!together) return sendJson(req, res, 404, { error: "同心约定不存在或已经失效" });
  return sendJson(req, res, 200, { together });
}

function handleVisitorStats(req, res, user) {
  if (req.method !== "GET") return rejectMethod(req, res, ["GET"]);
  if (user.role !== "admin" || user.usernameKey !== "admin") {
    return sendJson(req, res, 403, { error: "仅主管理员可查看访客统计" });
  }
  const retry = consumeRateLimit(`visitor-stats:${user.usernameKey}:${clientIp(req)}`, 120, 60 * 1000);
  if (retry) {
    return sendJson(req, res, 429, { error: "查看访客统计过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  }
  const uniqueVisitors = Number(countSiteVisitorsStatement.get().total);
  return sendJson(req, res, 200, { uniqueVisitors });
}

async function handleAdminWishes(req, res, host, user) {
  if (req.method !== "DELETE") return rejectMethod(req, res, ["DELETE"]);
  if (user.role !== "admin" || user.usernameKey !== "admin") {
    return sendJson(req, res, 403, { error: "仅主管理员可批量删除愿望" });
  }
  if (!hasTrustedOrigin(req, host)) return sendJson(req, res, 403, { error: "请求来源校验失败" });

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return sendJson(req, res, error.statusCode || 400, { error: error.message });
  }
  const input = validateAdminWishDeleteInput(body);
  if (input.error) return sendJson(req, res, 400, { error: input.error });
  if (input.missing) return sendJson(req, res, 404, { error: "目标账号不存在" });

  const retry = consumeRateLimit(`wishes:admin-delete:${user.usernameKey}:${clientIp(req)}`, 60, 10 * 60 * 1000);
  if (retry) {
    return sendJson(req, res, 429, { error: "批量删除操作过于频繁，请稍后再试" }, { "Retry-After": String(retry) });
  }
  return sendJson(req, res, 200, await deleteWishesForOwner(input.targetUsernameKey, input.kind));
}

function stripGatewayCookie(header) {
  if (typeof header !== "string") return undefined;
  const kept = header.split(";").filter((part) => {
    const name = part.trim().split("=", 1)[0];
    return name !== SESSION_COOKIE && name !== VISITOR_COOKIE;
  });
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
    if (lower === "set-cookie") {
      appendSetCookie(res, value);
      continue;
    }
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

const EXEMPT_PATHS = new Set([
  "/login",
  "/api/login",
  "/api/register",
  "/healthz",
  "/visuals/taoyao-login-cinematic.webp"
]);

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
  if (isCountableHtmlNavigation(req, pathname)) {
    const visitorCookie = recordSiteVisitor(req);
    if (visitorCookie) appendSetCookie(res, visitorCookie);
  }
  const presentedCookie = readCookie(req, SESSION_COOKIE);
  const user = verifySession(req);

  if (!user && !EXEMPT_PATHS.has(pathname)) {
    if (pathname.startsWith("/api/")) {
      return sendJson(req, res, 401, { error: "登录状态已失效，请重新登录" }, presentedCookie ? { "Set-Cookie": clearSessionCookie(req) } : {});
    }
    const returnTo = new Set(["GET", "HEAD"]).has(req.method) && pathname === "/"
      ? safeReturnTo(`${pathname}${parsedUrl.search}`)
      : "/";
    const loginLocation = returnTo === "/"
      ? "/login"
      : `/login?return_to=${encodeURIComponent(returnTo)}`;
    return redirect(req, res, loginLocation, Boolean(presentedCookie));
  }

  if (pathname === "/healthz") {
    if (!new Set(["GET", "HEAD"]).has(req.method)) return rejectMethod(req, res, ["GET", "HEAD"]);
    return sendJson(req, res, 200, { status: "ok" });
  }

  if (pathname === "/login") {
    if (!new Set(["GET", "HEAD"]).has(req.method)) return rejectMethod(req, res, ["GET", "HEAD"]);
    const returnTo = safeReturnTo(parsedUrl.searchParams.get("return_to"));
    if (user) return redirect(req, res, returnTo);
    const nonce = randomBytes(18).toString("base64url");
    res.setHeader("Content-Security-Policy", `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    if (presentedCookie) appendSetCookie(res, clearSessionCookie(req));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0"
    });
    if (req.method === "HEAD") return res.end();
    return res.end(renderLoginPage(nonce, returnTo));
  }

  if (pathname === "/api/login") return handleLogin(req, res, host);
  if (pathname === "/api/register") return handleRegister(req, res, host);
  if (pathname === "/api/me") return handleMe(req, res, user);
  if (pathname === "/api/admin/visitor-stats") return handleVisitorStats(req, res, user);
  if (pathname === "/api/admin/wishes") return handleAdminWishes(req, res, host, user);
  if (pathname === "/api/echoes/read") return handleEchoesRead(req, res, host, user);
  if (pathname === "/api/echoes") return handleEchoes(req, res, user);
  if (pathname === "/api/together") return handleTogether(req, res, host, user);
  const togetherMatch = pathname.match(/^\/api\/together\/([A-Za-z0-9_-]{24})$/);
  if (togetherMatch && TOGETHER_ID_PATTERN.test(togetherMatch[1])) {
    return handleTogetherById(req, res, user, togetherMatch[1]);
  }
  if (pathname === "/api/wishes/canopy") return handleCanopy(req, res, user);
  if (pathname === "/api/wishes") return handleWishes(req, res, host, user, parsedUrl);
  const wishLikeMatch = pathname.match(/^\/api\/wishes\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/likes$/);
  if (wishLikeMatch) return handleWishLike(req, res, host, user, wishLikeMatch[1]);
  const wishCommentsMatch = pathname.match(/^\/api\/wishes\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/comments$/);
  if (wishCommentsMatch) return handleWishComments(req, res, host, user, wishCommentsMatch[1]);
  const wishCommentMatch = pathname.match(/^\/api\/wishes\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/comments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/);
  if (wishCommentMatch) return handleWishCommentById(req, res, host, user, wishCommentMatch[1], wishCommentMatch[2]);
  const wishMatch = pathname.match(/^\/api\/wishes\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/);
  if (wishMatch) return handleWishById(req, res, host, user, wishMatch[1]);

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
