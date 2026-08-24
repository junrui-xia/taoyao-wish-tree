"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import PeachTreeCanvas, {
  type TreeSceneGeometry,
  type WishScreenTarget,
} from "./PeachTreeCanvas";
import SacredRelicLayer, {
  type SacredRelicEventBatch,
  type SacredRelicId,
} from "./SacredRelicLayer";
import WishCeremonyAnimation, {
  WishAssetCutout,
  preloadWishAssetCutout,
} from "./WishCeremonyAnimation";
import WishOpenTransition from "./WishOpenTransition";
import AdminWishCleanupDialog from "./AdminWishCleanupDialog";
import type { AdminWishCleanupKind } from "../lib/admin-wish-cleanup";
import {
  isBlessingCeremonyKind,
  wishCeremonyCompletionAnnouncement,
  wishCeremonyStartAnnouncement,
} from "../lib/wish-ceremony";
import type { TreeWishEvent } from "../lib/tree-wish-manager";

const LEGACY_STORAGE_KEY = "taoyao-wish-tree-state-v1";
const LEGACY_MIGRATION_KEY = "taoyao-wish-tree-state-v1-server-migration-consumed";
const RECENT_PANEL_STORAGE_KEY = "taoyao-wish-tree-recent-panel-collapsed";
const WISH_LIMIT = 120;
const BOOK_PAGE_SIZE = 12;
const CANOPY_LIMIT = 20_000;
const RECENT_WISH_LIMIT = 4;
const COMMENT_LIMIT = 150;

const WISH_KIND_LABELS = {
  blossom: "微光桃花",
  golden: "金辉心愿",
  "red-knot": "祈福红绳",
  lantern: "长明仙灯",
} as const;

type WishKind = keyof typeof WISH_KIND_LABELS;
type WishTier = "blossom" | "golden" | "blessing";
type WishBookRelic = SacredRelicId | "all";

const WISH_BOOK_RELICS: Record<WishBookRelic, {
  title: string;
  kicker: string;
  loading: string;
  empty: string;
  kinds: readonly WishKind[];
}> = {
  all: {
    title: "万愿花册",
    kicker: "共享桃枝",
    loading: "正在翻开花册…",
    empty: "还没有匹配的心愿。",
    kinds: [],
  },
  flower: {
    title: "万愿花册",
    kicker: "万愿灵花 · 碧落瑶华",
    loading: "水墨花影正在展卷…",
    empty: "花册中还没有匹配的桃花心愿。",
    kinds: ["blossom", "golden"],
  },
  mirror: {
    title: "同心祈愿谱",
    kicker: "同心古鉴 · 赤丝绕玉",
    loading: "赤丝正徐徐展开祈愿谱…",
    empty: "祈愿谱中还没有匹配的红绳心愿。",
    kinds: ["red-knot"],
  },
  lantern: {
    title: "长明仙录",
    kicker: "悬月琉璃盏 · 燃灯万家",
    loading: "灯火正照亮长明仙录…",
    empty: "仙录中还没有匹配的长明心愿。",
    kinds: ["lantern"],
  },
};

type User = { username: string; role: string };

function isPrimaryVisitorAdmin(user: User | null) {
  return Boolean(
    user &&
    user.role === "admin" &&
    user.username.toLowerCase() === "admin"
  );
}

type CanopyBlossom = {
  id: string;
  seed?: number | string;
  kind: WishKind;
  createdAt?: string | number;
};

type WishComment = {
  id: string;
  author: string;
  text: string;
  createdAt: string;
};

export type Wish = CanopyBlossom & {
  text: string;
  owner: string;
  createdAt: string;
  likeCount: number;
  likedByMe: boolean;
  comments: WishComment[];
};

type TogetherRecord = {
  id: string;
  nicknameA: string;
  nicknameB: string;
  vow: string;
  createdAt: string;
};

type SpringEcho = {
  id: string;
  type: "like" | "comment";
  wishId: string;
  actor: string;
  text: string;
  createdAt: string;
};

type LegacyWish = { id: string; text: string; createdAt: string };
type DialogName = "compose" | "view" | "book" | "together" | "mailbox" | "poster" | null;
type ActiveWishOpenTransition = {
  wishId: string;
  kind: WishKind;
  target: WishScreenTarget;
  requestToken: number;
};

const WISH_MODAL_THEME_CLASS: Record<WishKind, string> = {
  blossom: "wish-modal--blossom",
  golden: "wish-modal--golden",
  "red-knot": "wish-modal--redstring",
  lantern: "wish-modal--lantern",
};

const PERIPHERAL_BLOSSOMS = [
  { x: 4, y: 24, size: 0.8, delay: 0.08 }, { x: 10, y: 65, size: 1.08, delay: 0.36 },
  { x: 18, y: 13, size: 0.68, delay: 0.62 }, { x: 25, y: 80, size: 0.92, delay: 0.18 },
  { x: 36, y: 7, size: 0.74, delay: 0.48 }, { x: 49, y: 88, size: 0.82, delay: 0.72 },
  { x: 58, y: 9, size: 1.02, delay: 0.26 }, { x: 69, y: 84, size: 0.72, delay: 0.56 },
  { x: 78, y: 6, size: 0.88, delay: 0.12 }, { x: 88, y: 77, size: 1.12, delay: 0.42 },
  { x: 96, y: 18, size: 0.76, delay: 0.68 }, { x: 97, y: 57, size: 0.94, delay: 0.3 },
];

function normalizeWish(candidate: unknown): Wish | null {
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Partial<Wish>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const text = typeof value.text === "string" ? value.text.trim().slice(0, WISH_LIMIT) : "";
  const owner = typeof value.owner === "string" ? value.owner.trim() : "";
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  const kind = normalizeWishKind(value.kind);
  if (!id || !text || !owner || Number.isNaN(new Date(createdAt).getTime())) return null;
  const comments = Array.isArray(value.comments)
    ? value.comments.flatMap((comment) => {
        if (!comment || typeof comment !== "object") return [];
        const item = comment as Partial<WishComment>;
        const commentId = typeof item.id === "string" ? item.id.trim() : "";
        const author = typeof item.author === "string" ? item.author.trim() : "";
        const commentText = typeof item.text === "string" ? item.text.trim().slice(0, COMMENT_LIMIT) : "";
        const commentCreatedAt = typeof item.createdAt === "string" ? item.createdAt : "";
        if (!commentId || !author || !commentText || Number.isNaN(new Date(commentCreatedAt).getTime())) return [];
        return [{ id: commentId, author, text: commentText, createdAt: commentCreatedAt }];
      })
    : [];
  return {
    id, text, owner, createdAt, seed: value.seed, kind,
    likeCount: Number.isSafeInteger(value.likeCount) && Number(value.likeCount) >= 0 ? Number(value.likeCount) : 0,
    likedByMe: value.likedByMe === true,
    comments,
  };
}

function normalizeWishList(candidate: unknown): Wish[] {
  if (!Array.isArray(candidate)) return [];
  const seen = new Set<string>();
  return candidate.flatMap((item) => {
    const wish = normalizeWish(item);
    if (!wish || seen.has(wish.id)) return [];
    seen.add(wish.id);
    return [wish];
  });
}

function normalizeCanopyBlossom(candidate: unknown): CanopyBlossom | null {
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Partial<CanopyBlossom>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  const createdAt = typeof value.createdAt === "string" || typeof value.createdAt === "number"
    ? value.createdAt
    : undefined;
  return { id, seed: value.seed, kind: normalizeWishKind(value.kind), createdAt };
}

function normalizeWishKind(candidate: unknown): WishKind {
  return typeof candidate === "string" && Object.hasOwn(WISH_KIND_LABELS, candidate)
    ? candidate as WishKind
    : "blossom";
}

function normalizeTogether(candidate: unknown): TogetherRecord | null {
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Partial<TogetherRecord>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const nicknameA = typeof value.nicknameA === "string" ? value.nicknameA.trim() : "";
  const nicknameB = typeof value.nicknameB === "string" ? value.nicknameB.trim() : "";
  const vow = typeof value.vow === "string" ? value.vow.trim() : "";
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  if (!id || !nicknameA || !nicknameB || !vow || Number.isNaN(new Date(createdAt).getTime())) return null;
  return { id, nicknameA, nicknameB, vow, createdAt };
}

function normalizeEchoList(candidate: unknown): SpringEcho[] {
  if (!Array.isArray(candidate)) return [];
  return candidate.flatMap((echo) => {
    if (!echo || typeof echo !== "object") return [];
    const value = echo as Partial<SpringEcho>;
    const id = typeof value.id === "string" ? value.id.trim() : "";
    const wishId = typeof value.wishId === "string" ? value.wishId.trim() : "";
    const actor = typeof value.actor === "string" ? value.actor.trim() : "";
    const text = typeof value.text === "string" ? value.text.trim().slice(0, COMMENT_LIMIT) : "";
    const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
    if (!id || !wishId || !actor || !new Set(["like", "comment"]).has(value.type ?? "") || Number.isNaN(new Date(createdAt).getTime())) return [];
    return [{ id, wishId, actor, text, createdAt, type: value.type as SpringEcho["type"] }];
  });
}

function normalizeCanopyList(candidate: unknown): CanopyBlossom[] {
  if (!Array.isArray(candidate)) return [];
  const seen = new Set<string>();
  return candidate.flatMap((item) => {
    const blossom = normalizeCanopyBlossom(item);
    if (!blossom || seen.has(blossom.id)) return [];
    seen.add(blossom.id);
    return [blossom];
  });
}

function readLegacyWishes(): LegacyWish[] {
  try {
    if (window.localStorage.getItem(LEGACY_MIGRATION_KEY)) return [];
    const rawState = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!rawState) return [];
    const parsed = JSON.parse(rawState) as { wishes?: unknown };
    if (!Array.isArray(parsed.wishes)) return [];
    const seen = new Set<string>();
    return parsed.wishes.flatMap((candidate, index) => {
      if (!candidate || typeof candidate !== "object") return [];
      const value = candidate as Partial<LegacyWish>;
      const text = typeof value.text === "string" ? value.text.trim().slice(0, WISH_LIMIT) : "";
      const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
      if (!text || Number.isNaN(new Date(createdAt).getTime())) return [];
      const rawId = typeof value.id === "string" && value.id.trim() ? value.id.trim() : `legacy-${createdAt}-${index}`;
      const sanitizedId = rawId.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 128);
      const id = /^[A-Za-z0-9]/.test(sanitizedId) ? sanitizedId : `legacy-${index}-${sanitizedId}`.slice(0, 128);
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ id, text, createdAt }];
    });
  } catch { return []; }
}

function markLegacyMigrationConsumed(username: string, count: number) {
  try {
    window.localStorage.setItem(LEGACY_MIGRATION_KEY, JSON.stringify({ migratedAt: new Date().toISOString(), username, count }));
  } catch { /* The server is authoritative; a later migration retry is idempotent. */ }
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    credentials: "same-origin", ...init,
    headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json") ? await response.json().catch(() => null) : null;
  if (!response.ok) {
    const message = payload && typeof payload === "object"
      ? (payload as { error?: unknown; message?: unknown }).message ?? (payload as { error?: unknown }).error : null;
    throw new Error(typeof message === "string" && message ? message : "桃花信使暂时没有回应，请稍后重试。");
  }
  return payload as T;
}

function addNewestBlossom(list: CanopyBlossom[], wish: CanopyBlossom) {
  return [wish, ...list.filter((item) => item.id !== wish.id)].slice(0, CANOPY_LIMIT);
}

function formatWishTime(isoTime: string) {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return "很久以前";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function formatRecentWishTime(isoTime: string) {
  const timestamp = new Date(isoTime).getTime();
  if (Number.isNaN(timestamp)) return "很久以前";
  const elapsed = Math.max(0, Date.now() - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  if (elapsed < minute) return "刚刚";
  if (elapsed < hour) return `${Math.floor(elapsed / minute)} 分钟前`;
  if (elapsed < 24 * hour) return `${Math.floor(elapsed / hour)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(timestamp);
}

function viewOriginStyle(target: WishScreenTarget): CSSProperties {
  return {
    "--wish-view-origin-x": `${target.x}px`,
    "--wish-view-origin-y": `${target.y}px`,
  } as CSSProperties;
}

function trapFocus(event: globalThis.KeyboardEvent, container: HTMLElement) {
  if (event.key !== "Tab") return;
  const elements = Array.from(container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
  )).filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
  if (!elements.length) { event.preventDefault(); container.focus(); return; }
  const first = elements[0], last = elements[elements.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}

const POSTER_IMAGE_BY_KIND: Record<WishKind, string> = {
  blossom: "/visuals/taoyao-wish-blossom.webp",
  golden: "/visuals/taoyao-wish-golden.png",
  "red-knot": "/visuals/taoyao-wish-red-knot.png",
  lantern: "/visuals/taoyao-wish-lantern.png",
};

function fallbackCeremonyTarget(wish: Pick<Wish, "id" | "kind">): WishScreenTarget {
  const width = Math.max(window.innerWidth, 1);
  const height = Math.max(window.innerHeight, 1);
  const placement = wish.kind === "red-knot"
    ? { x: .4, y: .36, radius: 24 }
    : wish.kind === "lantern"
      ? { x: .76, y: .25, radius: 25 }
      : { x: .56, y: .3, radius: 22 };
  return {
    id: wish.id,
    x: width * placement.x,
    y: height * placement.y,
    radius: placement.radius,
  };
}

const WISH_PRESENTATION_BY_KIND: Record<WishKind, {
  detailKicker: string;
  detailTitle: string;
  posterKicker: string;
  posterTitle: string;
  posterPanel: readonly [string, string, string];
  posterBorder: string;
  posterHeading: string;
  posterText: string;
  posterMeta: string;
  posterAccent: string;
  posterGlow: string;
}> = {
  blossom: {
    detailKicker: "枝头心笺 · 桃华寄愿",
    detailTitle: "花中藏愿",
    posterKicker: "WISH UPON THE BLOSSOM",
    posterTitle: "保存心愿签",
    posterPanel: ["rgba(255, 246, 242, .18)", "rgba(113, 68, 108, .28)", "rgba(35, 26, 56, .56)"],
    posterBorder: "rgba(255, 228, 219, .54)",
    posterHeading: "rgba(255, 242, 232, .72)",
    posterText: "rgba(255, 250, 244, .95)",
    posterMeta: "rgba(255, 229, 224, .78)",
    posterAccent: "rgba(249, 220, 184, .82)",
    posterGlow: "rgba(255, 171, 211, .5)",
  },
  golden: {
    detailKicker: "金辉落笺 · 瑞光成愿",
    detailTitle: "金辉愿书",
    posterKicker: "金辉落笺 · 瑞光成愿",
    posterTitle: "保存金辉愿签",
    posterPanel: ["rgba(255, 244, 205, .2)", "rgba(126, 83, 63, .3)", "rgba(42, 30, 45, .6)"],
    posterBorder: "rgba(255, 220, 143, .66)",
    posterHeading: "rgba(255, 241, 203, .8)",
    posterText: "rgba(255, 251, 231, .97)",
    posterMeta: "rgba(255, 231, 178, .8)",
    posterAccent: "rgba(255, 220, 132, .9)",
    posterGlow: "rgba(255, 211, 101, .68)",
  },
  "red-knot": {
    detailKicker: "赤丝系愿 · 玉扣同心",
    detailTitle: "同心祈愿笺",
    posterKicker: "赤丝入谱 · 玉扣同心",
    posterTitle: "珍藏同心愿签",
    posterPanel: ["rgba(126, 35, 48, .68)", "rgba(91, 27, 42, .72)", "rgba(39, 18, 29, .82)"],
    posterBorder: "rgba(231, 207, 155, .72)",
    posterHeading: "rgba(255, 239, 214, .86)",
    posterText: "rgba(255, 248, 226, .97)",
    posterMeta: "rgba(246, 218, 183, .82)",
    posterAccent: "rgba(239, 205, 142, .92)",
    posterGlow: "rgba(240, 218, 177, .68)",
  },
  lantern: {
    detailKicker: "一灯照愿 · 长明不熄",
    detailTitle: "悬月长明笺",
    posterKicker: "灯火入录 · 长明可期",
    posterTitle: "珍藏长明愿签",
    posterPanel: ["rgba(255, 246, 207, .92)", "rgba(239, 209, 153, .86)", "rgba(184, 124, 68, .82)"],
    posterBorder: "rgba(99, 59, 32, .76)",
    posterHeading: "rgba(72, 43, 27, .86)",
    posterText: "rgba(54, 35, 26, .96)",
    posterMeta: "rgba(79, 50, 31, .78)",
    posterAccent: "rgba(91, 50, 24, .88)",
    posterGlow: "rgba(255, 187, 82, .78)",
  },
};

function loadCanvasImage(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`无法载入 ${source}`));
    image.src = source;
  });
}

function drawImageCover(context: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number) {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

function canvasTextLines(context: CanvasRenderingContext2D, text: string, maximumWidth: number) {
  const lines: string[] = [];
  let current = "";
  for (const character of text) {
    const next = current + character;
    if (current && context.measureText(next).width > maximumWidth) {
      lines.push(current);
      current = character;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 6);
}

function drawPosterPattern(context: CanvasRenderingContext2D, kind: WishKind) {
  if (kind === "red-knot") {
    context.save();
    context.strokeStyle = "rgba(246, 211, 166, .09)";
    context.lineWidth = 2;
    for (let y = 250; y <= 1410; y += 126) {
      for (let x = 182 + ((y / 126) % 2) * 63; x <= 1018; x += 126) {
        context.beginPath();
        context.moveTo(x, y - 25);
        context.quadraticCurveTo(x + 25, y, x, y + 25);
        context.quadraticCurveTo(x - 25, y, x, y - 25);
        context.moveTo(x - 18, y);
        context.quadraticCurveTo(x, y - 18, x + 18, y);
        context.quadraticCurveTo(x, y + 18, x - 18, y);
        context.stroke();
      }
    }
    context.restore();
    return;
  }

  if (kind === "lantern") {
    context.save();
    const candleGlow = context.createRadialGradient(600, 492, 42, 600, 492, 430);
    candleGlow.addColorStop(0, "rgba(255, 217, 128, .5)");
    candleGlow.addColorStop(.38, "rgba(255, 190, 79, .2)");
    candleGlow.addColorStop(1, "rgba(255, 169, 61, 0)");
    context.fillStyle = candleGlow;
    context.fillRect(108, 118, 984, 1364);
    context.strokeStyle = "rgba(87, 52, 31, .16)";
    context.lineWidth = 2;
    for (let y = 176; y <= 1430; y += 18) {
      context.beginPath();
      context.moveTo(132, y);
      context.lineTo(1068, y + 3);
      context.stroke();
    }
    context.restore();
  }
}

function drawPosterEmblemHalo(context: CanvasRenderingContext2D, kind: WishKind) {
  const halo = context.createRadialGradient(600, 492, 54, 600, 492, kind === "lantern" ? 300 : 245);
  if (kind === "red-knot") {
    halo.addColorStop(0, "rgba(255, 252, 232, .54)");
    halo.addColorStop(.45, "rgba(219, 231, 211, .22)");
    halo.addColorStop(1, "rgba(219, 231, 211, 0)");
  } else if (kind === "lantern") {
    halo.addColorStop(0, "rgba(255, 226, 142, .64)");
    halo.addColorStop(.46, "rgba(255, 173, 62, .24)");
    halo.addColorStop(1, "rgba(255, 157, 43, 0)");
  } else {
    return;
  }
  context.fillStyle = halo;
  context.fillRect(280, 190, 640, 640);
}

async function paintWishPoster(canvas: HTMLCanvasElement, wish: Wish) {
  const width = 1200;
  const height = 1600;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前浏览器无法生成心愿签。");
  context.clearRect(0, 0, width, height);
  const presentation = WISH_PRESENTATION_BY_KIND[wish.kind];

  const background = await loadCanvasImage("/visuals/taoyao-main-cinematic.webp");
  drawImageCover(context, background, width, height);
  const shade = context.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, "rgba(9, 6, 21, .2)");
  shade.addColorStop(.47, "rgba(12, 7, 25, .28)");
  shade.addColorStop(1, "rgba(7, 4, 17, .9)");
  context.fillStyle = shade;
  context.fillRect(0, 0, width, height);

  const glass = context.createLinearGradient(150, 190, 1050, 1420);
  glass.addColorStop(0, presentation.posterPanel[0]);
  glass.addColorStop(.55, presentation.posterPanel[1]);
  glass.addColorStop(1, presentation.posterPanel[2]);
  context.fillStyle = glass;
  context.strokeStyle = presentation.posterBorder;
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(106, 116, 988, 1368, 52);
  context.fill();
  context.stroke();

  context.save();
  context.beginPath();
  context.roundRect(108, 118, 984, 1364, 50);
  context.clip();
  drawPosterPattern(context, wish.kind);
  context.restore();

  context.textAlign = "center";
  context.fillStyle = presentation.posterHeading;
  context.font = "30px 'Noto Serif CJK SC', STSong, serif";
  context.fillText("桃 夭 愿 境", width / 2, 190);
  context.fillStyle = presentation.posterAccent;
  context.font = "22px 'Noto Serif CJK SC', STSong, serif";
  context.fillText(presentation.posterKicker, width / 2, 232);

  try {
    const emblem = await loadCanvasImage(POSTER_IMAGE_BY_KIND[wish.kind]);
    const emblemSize = wish.kind === "red-knot" ? 460 : wish.kind === "lantern" ? 450 : 480;
    const ratio = Math.min(emblemSize / emblem.naturalWidth, emblemSize / emblem.naturalHeight);
    const emblemWidth = emblem.naturalWidth * ratio;
    const emblemHeight = emblem.naturalHeight * ratio;
    drawPosterEmblemHalo(context, wish.kind);
    context.save();
    if (wish.kind !== "blossom") context.globalCompositeOperation = "screen";
    context.shadowColor = presentation.posterGlow;
    context.shadowBlur = wish.kind === "red-knot" || wish.kind === "lantern" ? 0 : 48;
    context.drawImage(emblem, (width - emblemWidth) / 2, 282 + (420 - emblemHeight) / 2, emblemWidth, emblemHeight);
    context.restore();
  } catch {
    context.fillStyle = presentation.posterGlow;
    context.beginPath();
    context.arc(width / 2, 492, 116, 0, Math.PI * 2);
    context.fill();
  }

  context.fillStyle = presentation.posterText;
  context.font = "56px 'Noto Serif CJK SC', STSong, serif";
  const lines = canvasTextLines(context, wish.text, 790);
  const lineHeight = 88;
  const firstLineY = 824 - Math.max(0, lines.length - 2) * lineHeight * .42;
  lines.forEach((line, index) => context.fillText(line, width / 2, firstLineY + index * lineHeight));

  const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(new Date(wish.createdAt));
  context.fillStyle = presentation.posterMeta;
  context.font = "30px 'Noto Serif CJK SC', STSong, serif";
  context.fillText(`许愿人 · ${wish.owner}`, width / 2, 1262);
  context.fillStyle = presentation.posterMeta;
  context.font = "24px Arial, sans-serif";
  context.fillText(`${WISH_KIND_LABELS[wish.kind]} · ${date}`, width / 2, 1315);
  context.fillStyle = presentation.posterAccent;
  context.font = "24px 'Noto Serif CJK SC', STSong, serif";
  context.fillText("愿所念皆有回响，所行皆有春风", width / 2, 1400);
}

export default function WishTreeExperience() {
  const [user, setUser] = useState<User | null>(null);
  const [uniqueVisitors, setUniqueVisitors] = useState<number | null>(null);
  const [blossoms, setBlossoms] = useState<CanopyBlossom[]>([]);
  const [totalWishes, setTotalWishes] = useState(0);
  const [awakened, setAwakened] = useState(false);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<DialogName>(null);
  const [selectedWish, setSelectedWish] = useState<Wish | null>(null);
  const [flyingWish, setFlyingWish] = useState<Wish | null>(null);
  const [flightTarget, setFlightTarget] = useState<WishScreenTarget | null>(null);
  const [treeSceneGeometry, setTreeSceneGeometry] = useState<TreeSceneGeometry | null>(null);
  const [relicEventBatch, setRelicEventBatch] = useState<SacredRelicEventBatch | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [burstToken, setBurstToken] = useState(0);
  const [validationMessage, setValidationMessage] = useState("");
  const [announcement, setAnnouncement] = useState("桃树正在读取万愿。");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [treeMotionReady, setTreeMotionReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncNotice, setSyncNotice] = useState("");
  const [bookQuery, setBookQuery] = useState("");
  const [activeBookQuery, setActiveBookQuery] = useState("");
  const [bookRelic, setBookRelic] = useState<WishBookRelic>("all");
  const [bookWishes, setBookWishes] = useState<Wish[]>([]);
  const [recentWishes, setRecentWishes] = useState<Wish[]>([]);
  const [bookTotal, setBookTotal] = useState(0);
  const [bookCursor, setBookCursor] = useState<string | null>(null);
  const [bookNextCursor, setBookNextCursor] = useState<string | null>(null);
  const [bookCursorHistory, setBookCursorHistory] = useState<Array<string | null>>([]);
  const [bookState, setBookState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [bookError, setBookError] = useState("");
  const [viewState, setViewState] = useState<"loading" | "ready" | "error">("ready");
  const [viewError, setViewError] = useState("");
  const [viewWishId, setViewWishId] = useState<string | null>(null);
  const [viewOrigin, setViewOrigin] = useState<WishScreenTarget | null>(null);
  const [viewKindHint, setViewKindHint] = useState<WishKind | null>(null);
  const [wishOpenTransition, setWishOpenTransition] = useState<ActiveWishOpenTransition | null>(null);
  const [isAdminCleanupOpen, setIsAdminCleanupOpen] = useState(false);
  const [adminCleanupInitialTarget, setAdminCleanupInitialTarget] = useState("");
  const [recentCollapsed, setRecentCollapsed] = useState(false);
  const [wishTier, setWishTier] = useState<WishTier>("blossom");
  const [blessingKind, setBlessingKind] = useState<Extract<WishKind, "red-knot" | "lantern">>("red-knot");
  const [posterWish, setPosterWish] = useState<Wish | null>(null);
  const [posterReady, setPosterReady] = useState(false);
  const [posterError, setPosterError] = useState("");
  const [togetherRecord, setTogetherRecord] = useState<TogetherRecord | null>(null);
  const [togetherNicknameA, setTogetherNicknameA] = useState("");
  const [togetherNicknameB, setTogetherNicknameB] = useState("");
  const [togetherVow, setTogetherVow] = useState("");
  const [togetherShareUrl, setTogetherShareUrl] = useState("");
  const [togetherState, setTogetherState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [togetherMessage, setTogetherMessage] = useState("");
  const [echoes, setEchoes] = useState<SpringEcho[]>([]);
  const [unreadEchoes, setUnreadEchoes] = useState(0);
  const [mailboxState, setMailboxState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [mailboxError, setMailboxError] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [commentMessage, setCommentMessage] = useState("");
  const [isLiking, setIsLiking] = useState(false);
  const [isCommenting, setIsCommenting] = useState(false);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composeDialogRef = useRef<HTMLElement>(null);
  const viewDialogRef = useRef<HTMLElement>(null);
  const bookDialogRef = useRef<HTMLElement>(null);
  const auxiliaryDialogRef = useRef<HTMLElement>(null);
  const firstDialogButtonRef = useRef<HTMLButtonElement>(null);
  const posterCanvasRef = useRef<HTMLCanvasElement>(null);
  const togetherLinkRef = useRef<HTMLInputElement>(null);
  const recentRailButtonRef = useRef<HTMLButtonElement>(null);
  const recentCollapseButtonRef = useRef<HTMLButtonElement>(null);
  const recentFocusIntentRef = useRef<"rail" | "collapse" | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const ceremonyConsumedWishIdsRef = useRef(new Set<string>());
  const ceremonyCompletedWishIdsRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const viewRequestTokenRef = useRef(0);
  const echoRequestTokenRef = useRef(0);
  const selectedWishKind: WishKind = wishTier === "blessing" ? blessingKind : wishTier;

  const handlePendingWishTarget = useCallback((target: WishScreenTarget | null) => {
    setFlightTarget((current) => {
      if (!target || !current) return target;
      if (
        current.id === target.id &&
        Math.abs(current.x - target.x) < 0.1 &&
        Math.abs(current.y - target.y) < 0.1 &&
        Math.abs(current.radius - target.radius) < 0.1
      ) return current;
      return target;
    });
  }, []);

  const handleTreeSceneGeometry = useCallback((geometry: TreeSceneGeometry) => {
    setTreeSceneGeometry((current) => {
      if (
        current &&
        Math.abs(current.left - geometry.left) < 0.1 &&
        Math.abs(current.top - geometry.top) < 0.1 &&
        Math.abs(current.scale - geometry.scale) < 0.001
      ) return current;
      return geometry;
    });
  }, []);

  const handleTreeWishEvents = useCallback((events: readonly TreeWishEvent[]) => {
    if (!events.length) return;
    const visibleEvents = events.filter((event) => {
      const incomingWishId = event.incoming?.wishId;
      if (!incomingWishId || !ceremonyConsumedWishIdsRef.current.has(incomingWishId)) return true;
      ceremonyConsumedWishIdsRef.current.delete(incomingWishId);
      return false;
    });
    if (!visibleEvents.length) return;
    setRelicEventBatch((current) => ({
      id: (current?.id ?? 0) + 1,
      events: [...(current?.events ?? []), ...visibleEvents].slice(-128),
    }));
  }, []);

  const loadEchoes = useCallback(async (markRead = false) => {
    const requestToken = ++echoRequestTokenRef.current;
    setMailboxState((current) => current === "idle" ? "loading" : current);
    try {
      const payload = await requestJson<{ echoes: unknown; unread?: unknown }>("/api/echoes", { cache: "no-cache" });
      if (!mountedRef.current || echoRequestTokenRef.current !== requestToken) return;
      setEchoes(normalizeEchoList(payload.echoes));
      const unread = Number(payload.unread);
      setUnreadEchoes(Number.isSafeInteger(unread) && unread > 0 ? unread : 0);
      setMailboxState("ready");
      setMailboxError("");
      if (markRead && unread > 0) {
        await requestJson<unknown>("/api/echoes/read", { method: "POST" });
        if (!mountedRef.current) return;
        ++echoRequestTokenRef.current;
        setUnreadEchoes(0);
      }
    } catch (error) {
      if (!mountedRef.current || echoRequestTokenRef.current !== requestToken) return;
      setMailboxState("error");
      setMailboxError(error instanceof Error ? error.message : "春风信箱暂时没有回应。");
    }
  }, []);

  const loadTogetherFromLocation = useCallback(async () => {
    const togetherId = new URLSearchParams(window.location.search).get("together_id")?.trim();
    if (!togetherId) return;
    setTogetherState("loading");
    try {
      const payload = await requestJson<{ together?: unknown }>(`/api/together/${encodeURIComponent(togetherId)}`, { cache: "no-cache" });
      const record = normalizeTogether(payload.together);
      if (!record) throw new Error("这枚同心结无法识别。");
      if (!mountedRef.current) return;
      setTogetherRecord(record);
      setTogetherState("ready");
      setAnnouncement(`${record.nicknameA} 与 ${record.nicknameB} 的连理同心花已经绽放。`);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "这枚同心结暂时无法打开。";
      setTogetherState("error");
      setTogetherMessage(message);
      setSyncNotice(message);
    }
  }, []);

  const loadRecentWishes = useCallback(async (signal?: AbortSignal) => {
    const payload = await requestJson<{ wishes: unknown }>(`/api/wishes?limit=${RECENT_WISH_LIMIT}`, {
      signal,
      cache: "no-cache",
    });
    if (!mountedRef.current) return;
    setRecentWishes(normalizeWishList(payload.wishes));
  }, []);

  const loadSharedState = useCallback(async (signal?: AbortSignal) => {
    setLoadState("loading"); setLoadError(""); setUniqueVisitors(null);
    void loadRecentWishes(signal).catch(() => undefined);
    void loadEchoes(false);
    try {
      const [mePayload, wishesPayload] = await Promise.all([
        requestJson<{ user: User }>("/api/me", { signal }),
        requestJson<{ blossoms: unknown; total: number; shown: number }>("/api/wishes/canopy", { signal }),
      ]);
      const currentUser = mePayload.user;
      const sharedBlossoms = normalizeCanopyList(wishesPayload.blossoms);
      if (!mountedRef.current) return;
      setUser(currentUser); setBlossoms(sharedBlossoms); setTotalWishes(wishesPayload.total);
      setAwakened(wishesPayload.total > 0);
      if (isPrimaryVisitorAdmin(currentUser)) {
        void requestJson<{ uniqueVisitors: number }>("/api/admin/visitor-stats", {
          signal,
          cache: "no-store",
        }).then((visitorPayload) => {
          if (
            mountedRef.current &&
            Number.isSafeInteger(visitorPayload.uniqueVisitors) &&
            visitorPayload.uniqueVisitors >= 0
          ) {
            setUniqueVisitors(visitorPayload.uniqueVisitors);
          }
        }).catch(() => {
          if (mountedRef.current) setUniqueVisitors(null);
        });
      }

      const legacyWishes = readLegacyWishes();
      if (!legacyWishes.length) {
        setLoadState("ready");
        setAnnouncement(`桃树共有 ${wishesPayload.total} 朵共享心愿花。`);
        return;
      }
      setSyncNotice(`正在把这台设备上的 ${legacyWishes.length} 条旧心愿归入账号…`);
      let migratedCount = 0;
      for (const legacyWish of legacyWishes) {
        const createdPayload = await requestJson<{ wish?: unknown }>("/api/wishes", {
          method: "POST", signal,
          body: JSON.stringify({ text: legacyWish.text, legacyId: legacyWish.id }),
        });
        const migratedWish = normalizeWish(createdPayload.wish);
        if (migratedWish) migratedCount += 1;
      }
      markLegacyMigrationConsumed(currentUser.username, migratedCount);
      if (mountedRef.current) {
        const migratedCanopy = await requestJson<{ blossoms: unknown; total: number }>("/api/wishes/canopy", { signal, cache: "no-cache" });
        if (!mountedRef.current) return;
        setBlossoms(normalizeCanopyList(migratedCanopy.blossoms));
        setTotalWishes(migratedCanopy.total);
        setAwakened(true);
        await loadRecentWishes(signal).catch(() => undefined);
        setLoadState("ready");
        setSyncNotice(`已将 ${migratedCount} 条旧心愿归入当前账号，原本地数据仍保留作备份。`);
        setAnnouncement(`旧设备心愿已归入 ${currentUser.username}。`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "暂时无法读取共享心愿。";
      setLoadError(message); setLoadState("error"); setSyncNotice(""); setAnnouncement(message);
    }
  }, [loadEchoes, loadRecentWishes]);

  const refreshSharedWishes = useCallback(async () => {
    if (isRefreshing || isSending || !mountedRef.current) return;
    setIsRefreshing(true);
    const recentRequest = loadRecentWishes().catch(() => undefined);
    try {
      const payload = await requestJson<{ blossoms: unknown; total: number }>("/api/wishes/canopy", { cache: "no-cache" });
      const nextBlossoms = normalizeCanopyList(payload.blossoms);
      if (!mountedRef.current) return;
      setBlossoms(nextBlossoms); setTotalWishes(payload.total);
      if (payload.total) setAwakened(true);
      await recentRequest;
      setAnnouncement(`桃枝已同步，共有 ${payload.total} 朵心愿花。`);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "同步失败。";
      setSyncNotice(`本次同步失败：${message}`);
      setAnnouncement(message);
    } finally {
      if (mountedRef.current) setIsRefreshing(false);
    }
  }, [isRefreshing, isSending, loadRecentWishes]);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    window.queueMicrotask(() => {
      if (!controller.signal.aborted) void loadSharedState(controller.signal);
    });
    return () => {
      mountedRef.current = false; controller.abort();
    };
  }, [loadSharedState]);

  useEffect(() => {
    window.queueMicrotask(() => {
      if (!mountedRef.current) return;
      try {
        setRecentCollapsed(window.localStorage.getItem(RECENT_PANEL_STORAGE_KEY) === "true");
      } catch { /* Keep the expanded default when storage is unavailable. */ }
      void loadTogetherFromLocation();
    });
  }, [loadTogetherFromLocation]);

  useEffect(() => {
    const warmCutouts = () => {
      preloadWishAssetCutout(POSTER_IMAGE_BY_KIND["red-knot"]);
      preloadWishAssetCutout(POSTER_IMAGE_BY_KIND.lantern);
    };
    const idleWindow = window as unknown as {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof idleWindow.requestIdleCallback === "function") {
      const idleCallback = idleWindow.requestIdleCallback(warmCutouts, { timeout: 1200 });
      return () => idleWindow.cancelIdleCallback?.(idleCallback);
    }
    const timer = globalThis.setTimeout(warmCutouts, 250);
    return () => globalThis.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const focusIntent = recentFocusIntentRef.current;
    if (!focusIntent) return;
    const frame = window.requestAnimationFrame(() => {
      const target = focusIntent === "rail" ? recentRailButtonRef.current : recentCollapseButtonRef.current;
      target?.focus();
      recentFocusIntentRef.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [recentCollapsed]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden && loadState === "ready") void refreshSharedWishes();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadState, refreshSharedWishes]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setTreeMotionReady(loadState === "ready");
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loadState]);

  useEffect(() => {
    if (!flyingWish || flightTarget?.id === flyingWish.id) return;
    const fallbackTimer = window.setTimeout(() => {
      setFlightTarget((current) => current?.id === flyingWish.id
        ? current
        : fallbackCeremonyTarget(flyingWish));
    }, 240);
    return () => window.clearTimeout(fallbackTimer);
  }, [flightTarget, flyingWish]);

  useEffect(() => {
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => dialog === "compose" ? textareaRef.current?.focus() : firstDialogButtonRef.current?.focus());
    return () => { window.cancelAnimationFrame(frame); document.body.style.overflow = previousOverflow; };
  }, [dialog]);

  useEffect(() => {
    if (dialog !== "poster" || !posterWish || !posterCanvasRef.current) return;
    let cancelled = false;
    setPosterReady(false); setPosterError("");
    void paintWishPoster(posterCanvasRef.current, posterWish)
      .then(() => { if (!cancelled && mountedRef.current) setPosterReady(true); })
      .catch((error) => {
        if (!cancelled && mountedRef.current) setPosterError(error instanceof Error ? error.message : "心愿签生成失败。");
      });
    return () => { cancelled = true; };
  }, [dialog, posterWish]);

  const restoreFocus = useCallback(() => {
    const target = returnFocusRef.current;
    window.requestAnimationFrame(() => target?.isConnected ? target.focus() : triggerRef.current?.focus());
  }, []);
  const cancelPendingCanvasView = useCallback(() => {
    viewRequestTokenRef.current += 1;
    setWishOpenTransition(null);
    setViewOrigin(null);
    setViewKindHint(null);
  }, []);
  const closeDialog = useCallback(() => {
    cancelPendingCanvasView();
    setDialog(null); setSelectedWish(null); setViewWishId(null); setConfirmingDelete(false); setDeleteError(""); setValidationMessage("");
    setCommentDraft(""); setCommentMessage(""); setPosterWish(null); setPosterReady(false); setPosterError(""); restoreFocus();
  }, [cancelPendingCanvasView, restoreFocus]);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeDialog(); return; }
      const activeDialog = dialog === "compose" ? composeDialogRef.current
        : dialog === "view" ? viewDialogRef.current
          : dialog === "book" ? bookDialogRef.current : auxiliaryDialogRef.current;
      if (activeDialog) trapFocus(event, activeDialog);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeDialog, dialog]);

  const loadBookPage = useCallback(async (
    cursor: string | null,
    query: string,
    relic: WishBookRelic,
  ) => {
    setBookState("loading"); setBookError("");
    const parameters = new URLSearchParams({ limit: String(BOOK_PAGE_SIZE) });
    if (cursor) parameters.set("cursor", cursor);
    if (query.trim()) parameters.set("q", query.trim());
    WISH_BOOK_RELICS[relic].kinds.forEach((kind) => parameters.append("kind", kind));
    try {
      const payload = await requestJson<{ wishes: unknown; total: number; nextCursor?: unknown }>(`/api/wishes?${parameters}`);
      if (!mountedRef.current) return;
      setBookWishes(normalizeWishList(payload.wishes));
      setBookTotal(payload.total);
      setBookCursor(cursor);
      setBookNextCursor(typeof payload.nextCursor === "string" && payload.nextCursor ? payload.nextCursor : null);
      setBookState("ready");
    } catch (error) {
      if (!mountedRef.current) return;
      setBookError(error instanceof Error ? error.message : "花册暂时无法打开。");
      setBookState("error");
    }
  }, []);

  const openComposer = () => {
    if (loadState !== "ready") { setAnnouncement("共享心愿尚未准备好，请先重试同步。"); return; }
    if (isSending) { setAnnouncement("心愿正在飞向枝头，请稍候片刻。"); return; }
    cancelPendingCanvasView();
    returnFocusRef.current = triggerRef.current; setValidationMessage(""); setSelectedWish(null);
    setDialog("compose"); setAwakened(true); setAnnouncement("请写下你的愿望。");
  };

  const loadWishDetail = useCallback((wishId: string, requestToken: number) => {
    void requestJson<{ wish?: unknown; likeCount?: unknown; likedByMe?: unknown; comments?: unknown }>(`/api/wishes/${encodeURIComponent(wishId)}`)
      .then((payload) => {
        if (!mountedRef.current || viewRequestTokenRef.current !== requestToken) return;
        const wish = normalizeWish(payload.wish && typeof payload.wish === "object"
          ? { ...payload.wish, likeCount: payload.likeCount, likedByMe: payload.likedByMe, comments: payload.comments }
          : payload.wish);
        if (!wish) throw new Error("这封心笺无法识别。");
        setSelectedWish(wish); setViewState("ready");
      })
      .catch((error) => {
        if (!mountedRef.current || viewRequestTokenRef.current !== requestToken) return;
        setViewError(error instanceof Error ? error.message : "心笺读取失败。");
        setViewState("error");
      });
  }, []);

  const openWish = useCallback((wish: Wish, source: HTMLElement | null) => {
    cancelPendingCanvasView();
    const requestToken = viewRequestTokenRef.current;
    returnFocusRef.current = source; setSelectedWish(wish); setConfirmingDelete(false); setDeleteError("");
    setViewKindHint(wish.kind);
    setCommentDraft(""); setCommentMessage(""); setViewWishId(wish.id); setViewState("loading"); setViewError(""); setDialog("view");
    setAnnouncement(`正在打开 ${wish.owner} 的枝头心愿。`);
    loadWishDetail(wish.id, requestToken);
  }, [cancelPendingCanvasView, loadWishDetail]);

  const openWishFromCanvas = useCallback((wishId: string, source: HTMLCanvasElement, target: WishScreenTarget) => {
    cancelPendingCanvasView();
    const requestToken = viewRequestTokenRef.current;
    const kind = blossoms.find((wish) => wish.id === wishId)?.kind ?? "blossom";
    returnFocusRef.current = source; setSelectedWish(null); setConfirmingDelete(false); setDeleteError("");
    setViewKindHint(kind);
    setViewWishId(wishId); setViewState("loading"); setViewError("");
    setAnnouncement(`${WISH_KIND_LABELS[kind]}正展开专属心笺。`);
    loadWishDetail(wishId, requestToken);
    setViewOrigin(target);
    setDialog(null);
    setWishOpenTransition({ wishId, kind, target, requestToken });
  }, [blossoms, cancelPendingCanvasView, loadWishDetail]);

  const completeWishOpenTransition = useCallback((wishId: string, requestToken: number) => {
    if (!mountedRef.current || viewRequestTokenRef.current !== requestToken) return;
    setWishOpenTransition((current) => current?.wishId === wishId && current.requestToken === requestToken
      ? null
      : current);
    setDialog("view");
    setAnnouncement("专属灵光已化作心笺，可查看愿望内容。");
  }, []);

  const retryWishDetail = useCallback(() => {
    if (!viewWishId) return;
    viewRequestTokenRef.current += 1;
    const requestToken = viewRequestTokenRef.current;
    setSelectedWish(null); setViewState("loading"); setViewError("");
    setAnnouncement("正在重新从桃枝取下这封心笺。");
    loadWishDetail(viewWishId, requestToken);
  }, [loadWishDetail, viewWishId]);

  const openBook = (source: HTMLButtonElement, relic: WishBookRelic = "all") => {
    cancelPendingCanvasView();
    const context = WISH_BOOK_RELICS[relic];
    returnFocusRef.current = source; setBookRelic(relic); setBookCursorHistory([]); setDialog("book");
    void loadBookPage(null, activeBookQuery, relic);
    setAnnouncement(`已打开${context.title}，可搜索或分页查看对应心愿。`);
  };

  const searchBook = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = bookQuery.trim();
    if (query && query.length < 3) {
      setBookError("搜索内容至少需要 3 个字符；清空后搜索可恢复全部心愿。");
      setBookState("error");
      return;
    }
    setActiveBookQuery(query); setBookCursorHistory([]);
    void loadBookPage(null, query, bookRelic);
  };

  const showNextBookPage = () => {
    if (!bookNextCursor || bookState === "loading") return;
    setBookCursorHistory((history) => [...history, bookCursor]);
    void loadBookPage(bookNextCursor, activeBookQuery, bookRelic);
  };

  const showPreviousBookPage = () => {
    if (!bookCursorHistory.length || bookState === "loading") return;
    const previousCursor = bookCursorHistory[bookCursorHistory.length - 1];
    setBookCursorHistory((history) => history.slice(0, -1));
    void loadBookPage(previousCursor, activeBookQuery, bookRelic);
  };

  const toggleRecentPanel = () => {
    setRecentCollapsed((current) => {
      const next = !current;
      recentFocusIntentRef.current = next ? "rail" : "collapse";
      try { window.localStorage.setItem(RECENT_PANEL_STORAGE_KEY, String(next)); } catch { /* Preference remains session-local. */ }
      return next;
    });
  };

  const openTogether = (source: HTMLButtonElement) => {
    cancelPendingCanvasView();
    returnFocusRef.current = source;
    setTogetherMessage(""); setTogetherShareUrl(""); setTogetherState("idle"); setDialog("together");
    setAnnouncement("请写下两个人的名字与共同誓言。");
  };

  const submitTogether = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nicknameA = togetherNicknameA.trim();
    const nicknameB = togetherNicknameB.trim();
    const vow = togetherVow.trim();
    if (!nicknameA || !nicknameB || !vow) { setTogetherMessage("请把双方昵称与共同誓言填写完整。"); return; }
    setTogetherState("loading"); setTogetherMessage("");
    try {
      const payload = await requestJson<{ together?: unknown }>("/api/together", {
        method: "POST",
        body: JSON.stringify({ nicknameA, nicknameB, vow }),
      });
      const record = normalizeTogether(payload.together);
      if (!record) throw new Error("同心结生成失败，请稍后重试。");
      if (!mountedRef.current) return;
      const shareUrl = new URL(window.location.href);
      shareUrl.search = "";
      shareUrl.hash = "";
      shareUrl.searchParams.set("together_id", record.id);
      setTogetherRecord(record); setTogetherShareUrl(shareUrl.toString()); setTogetherState("ready");
      setAnnouncement(`${record.nicknameA} 与 ${record.nicknameB} 的连理同心花已经生成。`);
    } catch (error) {
      if (!mountedRef.current) return;
      setTogetherState("error");
      setTogetherMessage(error instanceof Error ? error.message : "同心结生成失败，请稍后重试。");
    }
  };

  const copyTogetherLink = async () => {
    if (!togetherShareUrl) return;
    try {
      await navigator.clipboard.writeText(togetherShareUrl);
      setTogetherMessage("专属同心链接已复制。");
    } catch {
      togetherLinkRef.current?.select();
      const copied = document.execCommand("copy");
      setTogetherMessage(copied ? "专属同心链接已复制。" : "请长按链接手动复制。");
    }
  };

  const openMailbox = (source: HTMLButtonElement) => {
    cancelPendingCanvasView();
    returnFocusRef.current = source; setDialog("mailbox"); setMailboxState("loading"); setMailboxError("");
    void loadEchoes(true);
    setAnnouncement("春风信箱已经打开。");
  };

  const openEchoWish = (echo: SpringEcho, source: HTMLButtonElement) => {
    const placeholder: Wish = {
      id: echo.wishId, text: "正在展开心笺…", owner: user?.username ?? "许愿人", createdAt: echo.createdAt,
      seed: 0, kind: "blossom", likeCount: 0, likedByMe: false, comments: [],
    };
    openWish(placeholder, source);
  };

  const downloadPoster = async () => {
    const canvas = posterCanvasRef.current;
    if (!canvas || !posterWish || !posterReady) return;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) { setPosterError("心愿签下载失败，请稍后重试。"); return; }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `桃夭愿境-心愿签-${posterWish.id.slice(0, 8)}.png`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setAnnouncement("2 倍高清心愿签已开始下载。");
  };

  const completeWishCeremony = useCallback((ceremonyId: string) => {
    if (!mountedRef.current || !flyingWish || flyingWish.id !== ceremonyId) return;
    if (ceremonyCompletedWishIdsRef.current.has(ceremonyId)) return;
    if (ceremonyCompletedWishIdsRef.current.size >= 64) {
      ceremonyCompletedWishIdsRef.current.clear();
    }
    ceremonyCompletedWishIdsRef.current.add(ceremonyId);
    const completedWish = flyingWish;
    if (isBlessingCeremonyKind(completedWish.kind)) {
      if (ceremonyConsumedWishIdsRef.current.size >= 64) {
        ceremonyConsumedWishIdsRef.current.clear();
      }
      ceremonyConsumedWishIdsRef.current.add(completedWish.id);
    }
    setBlossoms((current) => addNewestBlossom(current, completedWish));
    setRecentWishes((current) => [completedWish, ...current.filter((wish) => wish.id !== completedWish.id)].slice(0, RECENT_WISH_LIMIT));
    setTotalWishes((current) => current + 1);
    setFlyingWish(null);
    setFlightTarget(null);
    setIsSending(false);
    setPosterWish(completedWish);
    setPosterReady(false);
    setPosterError("");
    setDialog("poster");
    setAnnouncement(wishCeremonyCompletionAnnouncement(completedWish.kind));
  }, [flyingWish]);

  const submitWish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (isSending || !user) return;
    const wishText = draft.trim();
    if (!wishText) { setValidationMessage("先把心愿写下来吧。"); textareaRef.current?.focus(); return; }
    setAwakened(true); setIsSending(true); setDialog(null);
    setValidationMessage(""); setDraft(""); setFlightTarget(null);
    setAnnouncement(isBlessingCeremonyKind(selectedWishKind)
      ? "祈福灵使正在接过你的愿望。"
      : "桃花信使正在接过你的心愿。");
    window.requestAnimationFrame(() => triggerRef.current?.focus());
    try {
      const payload = await requestJson<{ wish?: unknown }>("/api/wishes", {
        method: "POST",
        body: JSON.stringify({ text: wishText, kind: selectedWishKind }),
      });
      const createdWish = normalizeWish(payload.wish);
      if (!createdWish) throw new Error("桃花信使返回了无法识别的心愿。");
      if (!mountedRef.current) return;
      setFlyingWish(createdWish);
      if (!isBlessingCeremonyKind(createdWish.kind)) {
        setBurstToken((token) => token + 1);
      }
      setAnnouncement(wishCeremonyStartAnnouncement(createdWish.kind));
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "心愿未能送达，请重试。";
      setFlyingWish(null); setFlightTarget(null); setIsSending(false); setDraft(wishText); setValidationMessage(message); setDialog("compose"); setAnnouncement(message);
    }
  };

  const giveSpringBreeze = async () => {
    if (!selectedWish || isLiking || selectedWish.likedByMe) return;
    setIsLiking(true); setCommentMessage("");
    try {
      const payload = await requestJson<{ likeCount?: unknown; liked?: unknown }>(`/api/wishes/${encodeURIComponent(selectedWish.id)}/likes`, {
        method: "POST",
      });
      if (!mountedRef.current) return;
      const nextCount = Number(payload.likeCount);
      setSelectedWish((current) => current && current.id === selectedWish.id
        ? { ...current, likedByMe: payload.liked !== false, likeCount: Number.isSafeInteger(nextCount) && nextCount >= 0 ? nextCount : current.likeCount + 1 }
        : current);
      setAnnouncement("一瓣春风已经落在这封心愿上。");
    } catch (error) {
      if (mountedRef.current) setCommentMessage(error instanceof Error ? error.message : "春风暂时没有送达。");
    } finally {
      if (mountedRef.current) setIsLiking(false);
    }
  };

  const submitComment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedWish || isCommenting) return;
    const text = commentDraft.trim();
    if (!text) { setCommentMessage("先写下一缕回响吧。"); return; }
    setIsCommenting(true); setCommentMessage("");
    try {
      const payload = await requestJson<{ comment?: unknown }>(`/api/wishes/${encodeURIComponent(selectedWish.id)}/comments`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      const candidate = payload.comment;
      if (!candidate || typeof candidate !== "object") throw new Error("回响没有被春风收好，请重试。");
      const value = candidate as Partial<WishComment>;
      const comment: WishComment = {
        id: typeof value.id === "string" ? value.id : "",
        author: typeof value.author === "string" ? value.author : user?.username ?? "许愿人",
        text: typeof value.text === "string" ? value.text : text,
        createdAt: typeof value.createdAt === "string" ? value.createdAt : new Date().toISOString(),
      };
      if (!comment.id) throw new Error("回响没有被春风收好，请重试。");
      if (!mountedRef.current) return;
      setSelectedWish((current) => current && current.id === selectedWish.id
        ? { ...current, comments: [...current.comments, comment] }
        : current);
      setCommentDraft(""); setCommentMessage("回响已化作流光飞入春风信箱。");
      setAnnouncement("你的回响已经寄出。");
    } catch (error) {
      if (mountedRef.current) setCommentMessage(error instanceof Error ? error.message : "回响暂时没有寄出。");
    } finally {
      if (mountedRef.current) setIsCommenting(false);
    }
  };

  const deleteWishComment = async (commentId: string) => {
    if (!selectedWish || user?.role !== "admin" || deletingCommentId) return;
    setDeletingCommentId(commentId); setCommentMessage("");
    try {
      await requestJson<unknown>(`/api/wishes/${encodeURIComponent(selectedWish.id)}/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" });
      if (!mountedRef.current) return;
      setSelectedWish((current) => current && current.id === selectedWish.id
        ? { ...current, comments: current.comments.filter((comment) => comment.id !== commentId) }
        : current);
      setCommentMessage("管理员已删除这缕回响。");
    } catch (error) {
      if (mountedRef.current) setCommentMessage(error instanceof Error ? error.message : "回响删除失败。");
    } finally {
      if (mountedRef.current) setDeletingCommentId(null);
    }
  };

  const deleteSelectedWish = async () => {
    if (!selectedWish || !user || isDeleting) return;
    if (user.role !== "admin" && selectedWish.owner !== user.username) return;
    setIsDeleting(true); setDeleteError("");
    try {
      await requestJson<unknown>(`/api/wishes/${encodeURIComponent(selectedWish.id)}`, { method: "DELETE" });
      if (!mountedRef.current) return;
      const deletedId = selectedWish.id;
      const shouldRefillCanopy = totalWishes > blossoms.length
        && blossoms.some((wish) => wish.id === deletedId);
      setBlossoms((current) => current.filter((wish) => wish.id !== deletedId));
      setBookWishes((current) => current.filter((wish) => wish.id !== deletedId));
      setRecentWishes((current) => current.filter((wish) => wish.id !== deletedId));
      setTotalWishes((current) => Math.max(0, current - 1));
      setBookTotal((current) => Math.max(0, current - 1));
      setIsDeleting(false); setDialog(null); setSelectedWish(null); setViewOrigin(null); setConfirmingDelete(false);
      setAnnouncement(user.role === "admin" ? "管理员已将这条心愿从共享桃树移除。" : "你的这条心愿已从共享桃树移除。");
      restoreFocus();
      if (shouldRefillCanopy) void refreshSharedWishes();
    } catch (error) {
      if (!mountedRef.current) return;
      setIsDeleting(false); setDeleteError(error instanceof Error ? error.message : "删除失败，请重试。");
    }
  };

  const openAdminWishCleanup = useCallback((source: HTMLElement, targetUsername = "") => {
    if (!isPrimaryVisitorAdmin(user)) return;
    cancelPendingCanvasView();
    returnFocusRef.current = source;
    setDialog(null);
    setAdminCleanupInitialTarget(targetUsername);
    setIsAdminCleanupOpen(true);
    setAnnouncement(targetUsername
      ? `已带入 ${targetUsername} 的心愿批量清理面板。`
      : "已打开心愿批量清理面板。");
  }, [cancelPendingCanvasView, user]);

  const closeAdminWishCleanup = useCallback(() => {
    setIsAdminCleanupOpen(false);
    setAdminCleanupInitialTarget("");
    restoreFocus();
  }, [restoreFocus]);

  const deleteAdminWishes = useCallback(async (
    targetUsername: string,
    kind: AdminWishCleanupKind | null,
  ) => {
    if (!isPrimaryVisitorAdmin(user)) throw new Error("当前账号没有批量清理权限。");
    const payload = await requestJson<{ deleted?: unknown }>("/api/admin/wishes", {
      method: "DELETE",
      body: JSON.stringify(kind === null ? { targetUsername } : { targetUsername, kind }),
    });
    if (!Number.isSafeInteger(payload.deleted) || Number(payload.deleted) < 0) {
      throw new Error("服务器未返回有效的删除数。");
    }
    const deleted = Number(payload.deleted);
    await refreshSharedWishes();
    if (mountedRef.current) {
      setAnnouncement(kind === null
        ? `已清理 ${targetUsername} 的全部四类心愿，共 ${deleted} 条。`
        : `已清理 ${targetUsername} 的${WISH_KIND_LABELS[kind]}，共 ${deleted} 条。`);
    }
    return deleted;
  }, [refreshSharedWishes, user]);

  const handleBackdropPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !isDeleting) closeDialog();
  };
  const canDeleteSelected = Boolean(selectedWish && user && (user.role === "admin" || selectedWish.owner === user.username));
  const viewKind = selectedWish?.kind ?? viewKindHint ?? "blossom";
  const viewThemeClass = WISH_MODAL_THEME_CLASS[viewKind];
  const viewPresentation = WISH_PRESENTATION_BY_KIND[viewKind];
  const posterPresentation = posterWish ? WISH_PRESENTATION_BY_KIND[posterWish.kind] : null;

  return (
    <main className={`wish-tree-experience${awakened ? " is-awakened" : ""}${isSending ? " is-sending" : ""}`}
      data-ready={loadState === "ready" ? "true" : "false"} aria-labelledby="wish-tree-title">
      <div className="wish-scene-backdrop" aria-hidden="true">
        <div className="wish-scene-stars" /><div className="wish-scene-moon" />
        <div className="wish-scene-mountains wish-scene-mountains--far" />
        <div className="wish-scene-mountains wish-scene-mountains--near" />
        <div className="wish-scene-mist wish-scene-mist--one" /><div className="wish-scene-mist wish-scene-mist--two" />
      </div>
      <div className="wish-tree-canvas">
        <PeachTreeCanvas awakened={awakened} burstToken={burstToken} wishes={blossoms} cinematicBackdrop
          animateWishUpdates={treeMotionReady}
          pendingWish={flyingWish && !isBlessingCeremonyKind(flyingWish.kind) ? flyingWish : null}
          previewWish={flyingWish && isBlessingCeremonyKind(flyingWish.kind) ? flyingWish : null}
          totalWishes={totalWishes} onWishSelect={openWishFromCanvas}
          externalWishOpenTransition
          onPendingWishTarget={handlePendingWishTarget} onTreeWishEvents={handleTreeWishEvents}
          onSceneGeometry={handleTreeSceneGeometry} />
      </div>
      {wishOpenTransition ? <WishOpenTransition
        key={`${wishOpenTransition.wishId}:${wishOpenTransition.requestToken}`}
        kind={wishOpenTransition.kind}
        target={wishOpenTransition.target}
        onComplete={() => completeWishOpenTransition(
          wishOpenTransition.wishId,
          wishOpenTransition.requestToken,
        )}
      /> : null}
      <SacredRelicLayer
        expandedRelic={dialog === "book" && bookRelic !== "all" ? bookRelic : null}
        geometry={treeSceneGeometry}
        eventBatch={relicEventBatch}
        onOpen={(relic: SacredRelicId, source) => openBook(source, relic)}
      />
      <header className="wish-tree-brand" aria-label="桃夭愿境">
        <span className="wish-tree-brand-seal" aria-hidden="true">愿</span><span className="wish-tree-brand-name">桃夭愿境</span>
      </header>
      <button className="wish-mailbox-trigger" type="button" onClick={(event) => openMailbox(event.currentTarget)}
        aria-haspopup="dialog" aria-expanded={dialog === "mailbox"} aria-label={`春风信箱${unreadEchoes ? `，有 ${unreadEchoes} 条新回响` : ""}`}>
        <span className="wish-mailbox-envelope" aria-hidden="true">✉</span><span>春风信箱</span>
        {unreadEchoes ? <i className="wish-mailbox-dot" aria-hidden="true"><b>{unreadEchoes > 9 ? "9+" : unreadEchoes}</b></i> : null}
      </button>
      <div className="wish-account">
        {isPrimaryVisitorAdmin(user) ? <div className="wish-admin-private-tools">
          {uniqueVisitors !== null ? (
            <span
              className="wish-admin-visitor-badge"
              aria-label={`累计访客 ${uniqueVisitors.toLocaleString("zh-CN")} 人`}
            >
              <span className="wish-admin-visitor-seal" aria-hidden="true">访</span>
              <span className="wish-admin-visitor-label">累计访客</span>
              <strong>{uniqueVisitors.toLocaleString("zh-CN")}</strong>
              <small>人</small>
            </span>
          ) : null}
          <button
            className="wish-admin-cleanup-trigger"
            type="button"
            aria-haspopup="dialog"
            aria-expanded={isAdminCleanupOpen}
            onClick={(event) => openAdminWishCleanup(event.currentTarget)}
          >
            <span aria-hidden="true">清</span><strong>心愿批量清理</strong>
          </button>
        </div> : null}
        {user ? <button className="wish-together-trigger" type="button" onClick={(event) => openTogether(event.currentTarget)}
          aria-haspopup="dialog" aria-expanded={dialog === "together"}>
          <span aria-hidden="true">❀</span><strong>结伴同心</strong><small>{user.role === "admin" ? "管理员" : user.username}</small>
        </button> : null}
        <form className="wish-logout" action="/api/logout" method="post"><button type="submit" aria-label="退出当前账号">退出登录</button></form>
      </div>
      {togetherRecord ? <aside className="wish-together-bloom" aria-label={`${togetherRecord.nicknameA} 与 ${togetherRecord.nicknameB} 的连理同心花`}>
        <span className="wish-together-aura" aria-hidden="true" />
        <span className="wish-together-image" aria-hidden="true" />
        <p><strong>{togetherRecord.nicknameA}</strong><i aria-hidden="true">同心</i><strong>{togetherRecord.nicknameB}</strong></p>
        <blockquote>{togetherRecord.vow}</blockquote>
      </aside> : null}
      <section className="wish-tree-intro">
        <p className="wish-tree-kicker">一念花开 · 万愿归枝</p><h1 id="wish-tree-title">把心愿，交给春风</h1>
        <p className="wish-tree-description">每个人写下的心事，都会化作一朵全世界可见的桃花。</p>
      </section>
      <div className="wish-community-panel" aria-label="共享心愿状态">
        <span className="wish-community-count"><strong>{totalWishes.toLocaleString("zh-CN")}</strong><small>朵心愿花</small></span>
        <button type="button" onClick={(event) => openBook(event.currentTarget)} disabled={loadState !== "ready"}>打开万愿花册</button>
        <button className="wish-refresh-button" type="button" onClick={() => void refreshSharedWishes()} disabled={loadState !== "ready" || isRefreshing || isSending}>
          {isRefreshing ? "同步中…" : "同步"}
        </button>
      </div>
      {totalWishes > blossoms.length ? (
        <p className="wish-canopy-scope">树冠呈现最新 {blossoms.length.toLocaleString("zh-CN")} 朵，全部 {totalWishes.toLocaleString("zh-CN")} 条心愿均可在万愿花册中查阅。</p>
      ) : null}
      {loadState === "ready" ? (
        <aside className={`wish-recent-panel${recentCollapsed ? " is-collapsed" : ""}`}
          aria-label="最近心愿">
          <button className="wish-recent-rail" ref={recentRailButtonRef} type="button" onClick={toggleRecentPanel}
            aria-expanded={recentCollapsed ? "false" : "true"} aria-controls="wish-recent-content" hidden={!recentCollapsed}>
            <span aria-hidden="true">📜</span><strong>心愿录</strong>
          </button>
          <div id="wish-recent-content" hidden={recentCollapsed}>
          <div className="wish-recent-heading">
            <span aria-hidden="true">✦</span>
            <div><p>枝头新语</p><h2 id="wish-recent-title">最近心愿</h2></div>
            <button className="wish-recent-collapse" ref={recentCollapseButtonRef} type="button" onClick={toggleRecentPanel}
              aria-expanded={recentCollapsed ? "false" : "true"} aria-controls="wish-recent-content" aria-label="收起最近心愿">收起</button>
          </div>
          {recentWishes.length ? (
            <ul className="wish-recent-list">
              {recentWishes.map((wish) => {
                const canDeleteWish = Boolean(user && (user.role === "admin" || wish.owner === user.username));
                return (
                  <li key={wish.id}>
                    <button className="wish-recent-open" type="button" onClick={(event) => openWish(wish, event.currentTarget)}>
                      <span className="wish-recent-avatar" aria-hidden="true">{wish.owner.slice(0, 1).toUpperCase()}</span>
                      <span className="wish-recent-copy"><strong>{wish.owner}</strong><span>{wish.text}</span></span>
                      <time dateTime={wish.createdAt}>{formatRecentWishTime(wish.createdAt)}</time>
                    </button>
                    {canDeleteWish ? (
                      <button className="wish-recent-delete" type="button" aria-label={`删除 ${wish.owner} 的心愿`}
                        onClick={(event) => { openWish(wish, event.currentTarget); setConfirmingDelete(true); }}>
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9v8m4-8v8m4-8v8M5 6h14m-9-3h4l1 3H9l1-3Zm-3 3 1 15h8l1-15" /></svg>
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : <p className="wish-recent-empty">风还在等第一封心笺。</p>}
          <button className="wish-recent-footer" type="button" onClick={(event) => openBook(event.currentTarget)}>
            查看全部心愿 <span aria-hidden="true">→</span>
          </button>
          </div>
        </aside>
      ) : null}
      {loadState !== "ready" ? (
        <section className={`wish-sync-card is-${loadState}`} role={loadState === "error" ? "alert" : "status"}>
          {loadState === "loading" ? <><span className="wish-sync-spinner" aria-hidden="true" /><p>正从共享桃树取回心愿…</p></>
            : <><p>{loadError}</p><button type="button" onClick={() => void loadSharedState()}>重试同步</button></>}
        </section>
      ) : null}
      {syncNotice ? <div className="wish-sync-notice" role="status"><span>{syncNotice}</span>
        {!syncNotice.startsWith("正在") ? <button type="button" aria-label="关闭迁移提示" onClick={() => setSyncNotice("")}>×</button> : null}</div> : null}
      {awakened ? <div className="wish-peripheral-blossoms" aria-hidden="true">
        {PERIPHERAL_BLOSSOMS.map((blossom, index) => <i className="wish-peripheral-blossom" key={`${blossom.x}-${blossom.y}`}
          style={{ "--ambient-x": `${blossom.x}%`, "--ambient-y": `${blossom.y}%`, "--ambient-size": blossom.size,
            "--ambient-delay": `${blossom.delay}s`, "--ambient-drift": `${index % 2 === 0 ? -1 : 1}` } as CSSProperties} />)}
      </div> : null}
      {flyingWish && flightTarget?.id === flyingWish.id ? <WishCeremonyAnimation
        ceremonyId={flyingWish.id}
        wish={flyingWish}
        target={flightTarget}
        onComplete={completeWishCeremony}
      /> : null}
      <div className="wish-tree-actions">
        <button className="wish-trigger" type="button" ref={triggerRef} onClick={openComposer} aria-haspopup="dialog"
          aria-expanded={dialog === "compose"} aria-disabled={isSending || loadState !== "ready"} aria-describedby="wish-tree-action-hint">
          <span className="wish-trigger-ornament" aria-hidden="true">✦</span><span className="wish-trigger-label">{totalWishes ? "再许一愿" : "许下心愿"}</span>
          <small>WISH UPON THE BLOSSOM</small>
        </button>
        <p className="wish-tree-action-hint" id="wish-tree-action-hint">{isSending
          ? flyingWish?.kind === "red-knot"
            ? "赤丝正在结绳系愿…"
            : flyingWish?.kind === "lantern"
              ? "长明灯火正在升腾…"
              : "心愿正在飞向桃枝…"
          : "轻触树上桃花，或打开花册查看全部心愿"}</p>
      </div>
      <p className="wish-tree-status sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>

      {dialog === "compose" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-compose-dialog" ref={composeDialogRef} role="dialog" aria-modal="true"
          aria-labelledby="wish-compose-title" aria-describedby="wish-compose-hint" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <span className="wish-dialog-corner wish-dialog-corner--top-left" aria-hidden="true" /><span className="wish-dialog-corner wish-dialog-corner--top-right" aria-hidden="true" />
          <span className="wish-dialog-corner wish-dialog-corner--bottom-left" aria-hidden="true" /><span className="wish-dialog-corner wish-dialog-corner--bottom-right" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" onClick={closeDialog} aria-label="关闭愿望输入框"><span aria-hidden="true">×</span></button>
          <div className="wish-dialog-heading"><span className="wish-dialog-flourish" aria-hidden="true">桃</span><p>桃花为笺 · 春风为使</p>
            <h2 id="wish-compose-title">说出你的愿望</h2><p id="wish-compose-hint">送出后，这条心愿会在所有设备的共享桃树上开花。</p></div>
          <form className="wish-compose-form" onSubmit={submitWish}>
            <fieldset className="wish-kind-picker">
              <legend>选择心愿形态</legend>
              <div className="wish-kind-cards">
                <button className="wish-kind-card is-blossom" type="button" aria-pressed={wishTier === "blossom"} onClick={() => setWishTier("blossom")}>
                  <span aria-hidden="true">✿</span><strong>微光桃花</strong><small>软玉真丝 · 珍珠金蕊</small>
                </button>
                <button className="wish-kind-card is-golden" type="button" aria-pressed={wishTier === "golden"} onClick={() => setWishTier("golden")}>
                  <span aria-hidden="true">✦</span><strong>金辉心愿</strong><small>液态金箔 · 蛋白石流光</small>
                </button>
                <button className="wish-kind-card is-blessing" type="button" aria-pressed={wishTier === "blessing"} onClick={() => setWishTier("blessing")}>
                  <span aria-hidden="true">结</span><strong>祈福挂件</strong><small>红绳 / 长明仙灯</small>
                </button>
              </div>
              {wishTier === "blessing" ? <div className="wish-blessing-picker" role="group" aria-label="选择祈福挂件">
                <button type="button" aria-pressed={blessingKind === "red-knot"} onClick={() => setBlessingKind("red-knot")}>祈福红绳</button>
                <button type="button" aria-pressed={blessingKind === "lantern"} onClick={() => setBlessingKind("lantern")}>长明仙灯</button>
              </div> : null}
            </fieldset>
            <label className="sr-only" htmlFor="wish-textarea">写下你的愿望</label>
            <div className="wish-textarea-wrap"><textarea id="wish-textarea" className="wish-textarea" ref={textareaRef} value={draft}
              maxLength={WISH_LIMIT} rows={5} placeholder="愿岁岁常欢愉，万事皆胜意……"
              onChange={(event) => { setDraft(event.target.value); if (validationMessage) setValidationMessage(""); }}
              onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") event.currentTarget.form?.requestSubmit(); }}
              aria-invalid={Boolean(validationMessage)} aria-describedby={`wish-compose-hint wish-character-count${validationMessage ? " wish-validation-message" : ""}`} />
              <span className="wish-ink-line" aria-hidden="true" /><span className="wish-character-count" id="wish-character-count" aria-live="polite">{draft.length} / {WISH_LIMIT}</span>
            </div>
            {validationMessage ? <p className="wish-validation-message" id="wish-validation-message" role="alert">{validationMessage}</p> : null}
            <div className="wish-dialog-actions"><button className="wish-dialog-secondary" type="button" onClick={closeDialog}>暂且收起</button>
              <button className="wish-dialog-confirm" type="submit" disabled={isSending}><span>确认心愿</span><i aria-hidden="true">寄往共享桃枝</i></button></div>
          </form>
        </section>
      </div> : null}

      {dialog === "view" ? <div className={`wish-dialog-backdrop wish-view-backdrop is-${viewKind} ${viewThemeClass}${viewOrigin ? " is-from-tree" : ""}`}
        style={viewOrigin ? viewOriginStyle(viewOrigin) : undefined} onPointerDown={handleBackdropPointerDown}>
        <section className={`wish-dialog wish-view-dialog is-${viewKind} ${viewThemeClass}`} data-kind={viewKind} ref={viewDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-view-title" aria-describedby="wish-view-content" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <div className="wish-view-theme-light" aria-hidden="true" />
          <span className="wish-view-theme-corner is-top-left" aria-hidden="true" />
          <span className="wish-view-theme-corner is-top-right" aria-hidden="true" />
          <span className="wish-view-theme-corner is-bottom-left" aria-hidden="true" />
          <span className="wish-view-theme-corner is-bottom-right" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭心愿信笺"><span aria-hidden="true">×</span></button>
          <header className="wish-view-heading">
            <div className={`wish-view-blossom is-${viewKind}`} aria-hidden="true">
              {viewKind !== "blossom" ? <WishAssetCutout
                source={POSTER_IMAGE_BY_KIND[viewKind]}
                className="wish-view-cutout"
              /> : null}
            </div>
            <div className="wish-view-heading-copy"><p className="wish-view-kicker">{viewPresentation.detailKicker}</p>
              <h2 id="wish-view-title">{viewPresentation.detailTitle}</h2></div>
          </header>
          <div id="wish-view-content">
          {viewState === "loading" ? <div className="wish-dialog-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>正在取下心笺…</p></div> : null}
          {viewState === "error" ? <div className="wish-dialog-error" role="alert"><p>{viewError}</p>
            <button type="button" onClick={retryWishDetail}>重试读取</button></div> : null}
          {viewState === "ready" && selectedWish ? <>
          <blockquote className="wish-view-text">{selectedWish.text}</blockquote>
          <div className="wish-view-meta"><span>许愿人：<strong>{selectedWish.owner}</strong></span>
            <time dateTime={selectedWish.createdAt}>许愿于 {formatWishTime(selectedWish.createdAt)}</time>
            <em>{WISH_KIND_LABELS[selectedWish.kind]}</em></div>
          <div className="wish-echo-actions" aria-label="心愿互动">
            <button className="wish-like-button" type="button" disabled={selectedWish.likedByMe || isLiking} onClick={() => void giveSpringBreeze()}>
              <span aria-hidden="true">{selectedWish.likedByMe ? "♥" : "♡"}</span>
              <strong>{selectedWish.likedByMe ? "春风已赠" : "赠予春风"}</strong><small>{selectedWish.likeCount.toLocaleString("zh-CN")}</small>
            </button>
            <form className="wish-comment-form" onSubmit={submitComment}>
              <label htmlFor="wish-comment">寄一缕回响</label>
              <div><textarea id="wish-comment" value={commentDraft} maxLength={COMMENT_LIMIT} rows={2} placeholder="写下温柔的回应……"
                onChange={(event) => { setCommentDraft(event.target.value); if (commentMessage) setCommentMessage(""); }} />
                <button type="submit" disabled={isCommenting || !commentDraft.trim()}>{isCommenting ? "寄送中…" : "寄出"}</button></div>
              <small>{commentDraft.length} / {COMMENT_LIMIT}</small>
            </form>
          </div>
          {commentMessage ? <p className="wish-comment-message" role="status">{commentMessage}</p> : null}
          <section className="wish-comments" aria-labelledby="wish-comments-title">
            <div className="wish-comments-heading"><h3 id="wish-comments-title">春风回响</h3><span>{selectedWish.comments.length} 缕</span></div>
            {selectedWish.comments.length ? <ul>{selectedWish.comments.map((comment) => <li key={comment.id}>
              <div><strong>{comment.author}</strong><time dateTime={comment.createdAt}>{formatRecentWishTime(comment.createdAt)}</time></div>
              <p>{comment.text}</p>
              {user?.role === "admin" ? <button type="button" disabled={deletingCommentId === comment.id}
                onClick={() => void deleteWishComment(comment.id)}>{deletingCommentId === comment.id ? "删除中…" : "管理员删除"}</button> : null}
            </li>)}</ul> : <p className="wish-comments-empty">还没有回响，愿你成为第一缕春风。</p>}
          </section>
          {canDeleteSelected ? <div className="wish-delete-area">
            {!confirmingDelete ? <button className="wish-delete-trigger" type="button" onClick={() => setConfirmingDelete(true)}>删除这条心愿</button>
              : <div className="wish-delete-confirmation" role="alert" aria-live="assertive"><p>{user?.role === "admin" ? "确定以管理员身份删除这条心愿吗？" : "确定删除自己的这条心愿吗？"}</p>
                <div><button type="button" disabled={isDeleting} onClick={() => setConfirmingDelete(false)}>取消</button>
                  <button className="is-danger" type="button" disabled={isDeleting} onClick={() => void deleteSelectedWish()}>{isDeleting ? "正在删除…" : "确认删除"}</button></div></div>}
            {deleteError ? <p className="wish-delete-error" role="alert">{deleteError}</p> : null}
          </div> : null}
          {isPrimaryVisitorAdmin(user) ? <button
            className="wish-admin-owner-cleanup"
            type="button"
            onClick={(event) => openAdminWishCleanup(event.currentTarget, selectedWish.owner)}
          >
            批量管理该账号的心愿
          </button> : null}
          </> : null}
          </div>
          <button className="wish-view-dismiss" type="button" onClick={closeDialog}>收好心愿</button>
        </section>
      </div> : null}

      {dialog === "book" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-book-dialog" ref={bookDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-book-title" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label={`关闭${WISH_BOOK_RELICS[bookRelic].title}`}><span aria-hidden="true">×</span></button>
          <p className="wish-view-kicker">{WISH_BOOK_RELICS[bookRelic].kicker} · {bookTotal.toLocaleString("zh-CN")} 愿</p><h2 id="wish-book-title">{WISH_BOOK_RELICS[bookRelic].title}</h2>
          <form className="wish-book-search" onSubmit={searchBook}><label><span className="sr-only">按心愿内容或许愿人搜索</span>
            <input value={bookQuery} maxLength={40} onChange={(event) => setBookQuery(event.target.value)} placeholder="至少 3 字搜索，留空显示全部…" /></label><button type="submit" disabled={bookState === "loading"}>搜索</button></form>
          <div className="wish-book-summary" role="status">找到 {bookTotal.toLocaleString("zh-CN")} 条 · 第 {bookCursorHistory.length + 1} 页</div>
          {bookState === "loading" ? <div className="wish-dialog-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>{WISH_BOOK_RELICS[bookRelic].loading}</p></div> : null}
          {bookState === "error" ? <div className="wish-dialog-error" role="alert"><p>{bookError}</p><button type="button" onClick={() => void loadBookPage(bookCursor, activeBookQuery, bookRelic)}>重试</button></div> : null}
          {bookState === "ready" && bookWishes.length ? <ul className="wish-book-list">{bookWishes.map((wish) => <li key={wish.id}>
            <button type="button" onClick={(event) => openWish(wish, event.currentTarget)}><span>{wish.text}</span><small>{WISH_KIND_LABELS[wish.kind]} · {wish.owner} · {formatWishTime(wish.createdAt)}</small></button>
          </li>)}</ul> : null}
          {bookState === "ready" && !bookWishes.length ? <p className="wish-book-empty">{WISH_BOOK_RELICS[bookRelic].empty}</p> : null}
          <div className="wish-book-pagination"><button type="button" disabled={!bookCursorHistory.length || bookState === "loading"} onClick={showPreviousBookPage}>上一页</button>
            <button type="button" disabled={!bookNextCursor || bookState === "loading"} onClick={showNextBookPage}>下一页</button></div>
        </section>
      </div> : null}

      {dialog === "together" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-together-dialog" ref={auxiliaryDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-together-title" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭结伴同心"><span aria-hidden="true">×</span></button>
          <span className="wish-together-emblem" aria-hidden="true">❀</span><p className="wish-view-kicker">并蒂为契 · 连理同心</p>
          <h2 id="wish-together-title">结伴同心</h2>
          {togetherShareUrl && togetherRecord ? <div className="wish-together-result">
            <div className="wish-together-result-flower" aria-hidden="true" />
            <p><strong>{togetherRecord.nicknameA}</strong><span>与</span><strong>{togetherRecord.nicknameB}</strong></p>
            <blockquote>{togetherRecord.vow}</blockquote>
            <label htmlFor="wish-together-link">专属裂变链接</label>
            <div><input id="wish-together-link" ref={togetherLinkRef} readOnly value={togetherShareUrl} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" onClick={() => void copyTogetherLink()}>一键复制</button></div>
            {togetherMessage ? <p className="wish-together-message" role="status">{togetherMessage}</p> : null}
          </div> : <form className="wish-together-form" onSubmit={submitTogether}>
            <div className="wish-together-names"><label>你的昵称<input value={togetherNicknameA} maxLength={24} autoComplete="off" placeholder="如：桃桃"
              onChange={(event) => { setTogetherNicknameA(event.target.value); setTogetherMessage(""); }} /></label>
              <span aria-hidden="true">同心</span>
              <label>TA 的昵称<input value={togetherNicknameB} maxLength={24} autoComplete="off" placeholder="如：夭夭"
                onChange={(event) => { setTogetherNicknameB(event.target.value); setTogetherMessage(""); }} /></label></div>
            <label className="wish-together-vow">共同誓言<textarea value={togetherVow} maxLength={COMMENT_LIMIT} rows={4} placeholder="愿我们并肩看尽四时花开……"
              onChange={(event) => { setTogetherVow(event.target.value); setTogetherMessage(""); }} /></label>
            <span className="wish-together-count">{togetherVow.length} / {COMMENT_LIMIT}</span>
            {togetherMessage ? <p className="wish-together-message" role="alert">{togetherMessage}</p> : null}
            <button className="wish-dialog-confirm" type="submit" disabled={togetherState === "loading"}><span>{togetherState === "loading" ? "正在系结…" : "生成专属同心链接"}</span><i aria-hidden="true">BLOOM AS ONE</i></button>
          </form>}
        </section>
      </div> : null}

      {dialog === "mailbox" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-mailbox-dialog" ref={auxiliaryDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-mailbox-title" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭春风信箱"><span aria-hidden="true">×</span></button>
          <span className="wish-mailbox-dialog-icon" aria-hidden="true">✉</span><p className="wish-view-kicker">花信已至 · 春风有声</p>
          <h2 id="wish-mailbox-title">春风回响</h2>
          {mailboxState === "loading" ? <div className="wish-dialog-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>正在拆阅春风来信…</p></div> : null}
          {mailboxState === "error" ? <div className="wish-dialog-error" role="alert"><p>{mailboxError}</p><button type="button" onClick={() => void loadEchoes(true)}>重试</button></div> : null}
          {mailboxState === "ready" && echoes.length ? <ul className="wish-mailbox-list">{echoes.map((echo) => <li key={echo.id}>
            <button type="button" onClick={(event) => openEchoWish(echo, event.currentTarget)}>
              <span className={`wish-echo-mark is-${echo.type}`} aria-hidden="true">{echo.type === "like" ? "♥" : "信"}</span>
              <span><strong>{echo.actor}</strong><em>{echo.type === "like" ? "赠予了你的心愿一瓣春风" : `寄来回响：${echo.text}`}</em>
                <time dateTime={echo.createdAt}>{formatWishTime(echo.createdAt)}</time></span>
              <i aria-hidden="true">→</i>
            </button>
          </li>)}</ul> : null}
          {mailboxState === "ready" && !echoes.length ? <div className="wish-mailbox-empty"><span aria-hidden="true">✉</span><p>信箱里静悄悄的。<br />当有人点赞或留言，春风会把回响送来。</p></div> : null}
        </section>
      </div> : null}

      {dialog === "poster" && posterWish && posterPresentation ? <div className={`wish-dialog-backdrop wish-poster-backdrop is-${posterWish.kind}`} onPointerDown={handleBackdropPointerDown}>
        <section className={`wish-dialog wish-poster-dialog is-${posterWish.kind}`} data-kind={posterWish.kind} ref={auxiliaryDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-poster-title" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭心愿签预览"><span aria-hidden="true">×</span></button>
          <header className="wish-poster-heading"><p className="wish-view-kicker">{posterPresentation.posterKicker}</p>
            <h2 id="wish-poster-title">{posterPresentation.posterTitle}</h2></header>
          <div className={`wish-poster-preview is-${posterWish.kind}${posterReady ? " is-ready" : ""}`}>
            <canvas ref={posterCanvasRef} data-scale="2" aria-label="2 倍高清心愿签预览" />
            {!posterReady && !posterError ? <div className="wish-poster-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>{posterWish.kind === "red-knot" ? "朱砂绢帛正在落款…" : posterWish.kind === "lantern" ? "长明烛光正在拓印…" : "云霞正在绘制心愿签…"}</p></div> : null}
          </div>
          {posterError ? <p className="wish-poster-error" role="alert">{posterError}</p> : null}
          <div className="wish-poster-actions"><button type="button" onClick={closeDialog}>稍后再说</button>
            <button className="wish-poster-download" type="button" disabled={!posterReady} onClick={() => void downloadPoster()}>下载 2 倍高清分享图</button></div>
        </section>
      </div> : null}

      {isPrimaryVisitorAdmin(user) && isAdminCleanupOpen ? <AdminWishCleanupDialog
        initialTargetUsername={adminCleanupInitialTarget}
        knownUsernames={recentWishes.map((wish) => wish.owner)}
        onClose={closeAdminWishCleanup}
        onDelete={deleteAdminWishes}
      /> : null}
    </main>
  );
}
