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

import PeachTreeCanvas from "./PeachTreeCanvas";

const LEGACY_STORAGE_KEY = "taoyao-wish-tree-state-v1";
const LEGACY_MIGRATION_KEY = "taoyao-wish-tree-state-v1-server-migration-consumed";
const WISH_LIMIT = 120;
const LETTER_FLIGHT_MS = 2800;
const BOOK_PAGE_SIZE = 12;
const CANOPY_LIMIT = 20_000;

type User = { username: string; role: string };

type CanopyBlossom = {
  id: string;
  seed?: number | string;
};

export type Wish = CanopyBlossom & { text: string; owner: string; createdAt: string };

type LegacyWish = { id: string; text: string; createdAt: string };
type DialogName = "compose" | "view" | "book" | null;
type BranchPoint = {
  x: number;
  y: number;
  mobileX: number;
  mobileY: number;
  rotation: number;
  scale: number;
};

const BRANCH_POINTS: BranchPoint[] = [
  { x: 49, y: 28, mobileX: 50, mobileY: 48, rotation: -10, scale: 0.92 },
  { x: 58, y: 22, mobileX: 63, mobileY: 44, rotation: 8, scale: 1.08 },
  { x: 68, y: 27, mobileX: 77, mobileY: 47, rotation: 16, scale: 0.86 },
  { x: 61, y: 36, mobileX: 68, mobileY: 54, rotation: -6, scale: 1.16 },
  { x: 47, y: 39, mobileX: 47, mobileY: 56, rotation: -18, scale: 0.88 },
  { x: 73, y: 43, mobileX: 85, mobileY: 60, rotation: 12, scale: 1.02 },
  { x: 53, y: 49, mobileX: 56, mobileY: 64, rotation: 7, scale: 1.1 },
  { x: 65, y: 53, mobileX: 74, mobileY: 67, rotation: -9, scale: 0.94 },
  { x: 36, y: 33, mobileX: 31, mobileY: 51, rotation: -14, scale: 0.82 },
  { x: 53, y: 15, mobileX: 55, mobileY: 40, rotation: 5, scale: 0.78 },
  { x: 72, y: 29, mobileX: 84, mobileY: 49, rotation: 18, scale: 0.8 },
  { x: 40, y: 47, mobileX: 38, mobileY: 62, rotation: -11, scale: 0.96 },
];

const PERIPHERAL_BLOSSOMS = [
  { x: 4, y: 24, size: 0.8, delay: 0.08 }, { x: 10, y: 65, size: 1.08, delay: 0.36 },
  { x: 18, y: 13, size: 0.68, delay: 0.62 }, { x: 25, y: 80, size: 0.92, delay: 0.18 },
  { x: 36, y: 7, size: 0.74, delay: 0.48 }, { x: 49, y: 88, size: 0.82, delay: 0.72 },
  { x: 58, y: 9, size: 1.02, delay: 0.26 }, { x: 69, y: 84, size: 0.72, delay: 0.56 },
  { x: 78, y: 6, size: 0.88, delay: 0.12 }, { x: 88, y: 77, size: 1.12, delay: 0.42 },
  { x: 96, y: 18, size: 0.76, delay: 0.68 }, { x: 97, y: 57, size: 0.94, delay: 0.3 },
];

const VORTEX_PETALS = Array.from({ length: 22 }, (_, index) => ({
  angle: index * (360 / 22), radius: 92 + (index % 5) * 24,
  delay: (index % 7) * 0.055, size: 7 + (index % 4) * 2,
}));

function createTemporaryId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `pending-${crypto.randomUUID()}`;
  return `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normalizeWish(candidate: unknown): Wish | null {
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Partial<Wish>;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const text = typeof value.text === "string" ? value.text.trim().slice(0, WISH_LIMIT) : "";
  const owner = typeof value.owner === "string" ? value.owner.trim() : "";
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  if (!id || !text || !owner || Number.isNaN(new Date(createdAt).getTime())) return null;
  return { id, text, owner, createdAt, seed: value.seed };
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
  return { id, seed: value.seed };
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

function flightStyle(sequence: number): CSSProperties {
  const point = BRANCH_POINTS[sequence % BRANCH_POINTS.length];
  return {
    "--wish-x": `${point.x}%`, "--wish-y": `${point.y}%`,
    "--wish-mobile-x": `${point.mobileX}%`, "--wish-mobile-y": `${point.mobileY}%`,
    "--wish-rotation": `${point.rotation}deg`, "--wish-scale": point.scale,
    "--wish-flight-x": `${point.x - 50}vw`, "--wish-flight-y": `${point.y - 56}vh`,
    "--wish-mobile-flight-x": `${point.mobileX - 50}vw`, "--wish-mobile-flight-y": `${point.mobileY - 56}vh`,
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

export default function WishTreeExperience() {
  const [user, setUser] = useState<User | null>(null);
  const [blossoms, setBlossoms] = useState<CanopyBlossom[]>([]);
  const [totalWishes, setTotalWishes] = useState(0);
  const [awakened, setAwakened] = useState(false);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<DialogName>(null);
  const [selectedWish, setSelectedWish] = useState<Wish | null>(null);
  const [flyingWish, setFlyingWish] = useState<Wish | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [burstToken, setBurstToken] = useState(0);
  const [validationMessage, setValidationMessage] = useState("");
  const [announcement, setAnnouncement] = useState("桃树正在读取万愿。");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncNotice, setSyncNotice] = useState("");
  const [bookQuery, setBookQuery] = useState("");
  const [activeBookQuery, setActiveBookQuery] = useState("");
  const [bookWishes, setBookWishes] = useState<Wish[]>([]);
  const [bookTotal, setBookTotal] = useState(0);
  const [bookCursor, setBookCursor] = useState<string | null>(null);
  const [bookNextCursor, setBookNextCursor] = useState<string | null>(null);
  const [bookCursorHistory, setBookCursorHistory] = useState<Array<string | null>>([]);
  const [bookState, setBookState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [bookError, setBookError] = useState("");
  const [viewState, setViewState] = useState<"loading" | "ready" | "error">("ready");
  const [viewError, setViewError] = useState("");
  const [viewWishId, setViewWishId] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composeDialogRef = useRef<HTMLElement>(null);
  const viewDialogRef = useRef<HTMLElement>(null);
  const bookDialogRef = useRef<HTMLElement>(null);
  const firstDialogButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const flightTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const viewRequestTokenRef = useRef(0);

  const loadSharedState = useCallback(async (signal?: AbortSignal) => {
    setLoadState("loading"); setLoadError("");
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
      setLoadState("ready"); setAnnouncement(`桃树共有 ${wishesPayload.total} 朵共享心愿花。`);

      const legacyWishes = readLegacyWishes();
      if (!legacyWishes.length) return;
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
        setSyncNotice(`已将 ${migratedCount} 条旧心愿归入当前账号，原本地数据仍保留作备份。`);
        setAnnouncement(`旧设备心愿已归入 ${currentUser.username}。`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "暂时无法读取共享心愿。";
      setLoadError(message); setLoadState("error"); setSyncNotice(""); setAnnouncement(message);
    }
  }, []);

  const refreshSharedWishes = useCallback(async () => {
    if (isRefreshing || !mountedRef.current) return;
    setIsRefreshing(true);
    try {
      const payload = await requestJson<{ blossoms: unknown; total: number }>("/api/wishes/canopy", { cache: "no-cache" });
      const nextBlossoms = normalizeCanopyList(payload.blossoms);
      if (!mountedRef.current) return;
      setBlossoms(nextBlossoms); setTotalWishes(payload.total);
      if (payload.total) setAwakened(true);
      setAnnouncement(`桃枝已同步，共有 ${payload.total} 朵心愿花。`);
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "同步失败。";
      setSyncNotice(`本次同步失败：${message}`);
      setAnnouncement(message);
    } finally {
      if (mountedRef.current) setIsRefreshing(false);
    }
  }, [isRefreshing]);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    window.queueMicrotask(() => {
      if (!controller.signal.aborted) void loadSharedState(controller.signal);
    });
    return () => {
      mountedRef.current = false; controller.abort();
      if (flightTimerRef.current) window.clearTimeout(flightTimerRef.current);
    };
  }, [loadSharedState]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden && loadState === "ready") void refreshSharedWishes();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadState, refreshSharedWishes]);

  useEffect(() => {
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => dialog === "compose" ? textareaRef.current?.focus() : firstDialogButtonRef.current?.focus());
    return () => { window.cancelAnimationFrame(frame); document.body.style.overflow = previousOverflow; };
  }, [dialog]);

  const restoreFocus = useCallback(() => {
    const target = returnFocusRef.current;
    window.requestAnimationFrame(() => target?.isConnected ? target.focus() : triggerRef.current?.focus());
  }, []);
  const closeDialog = useCallback(() => {
    viewRequestTokenRef.current += 1;
    setDialog(null); setSelectedWish(null); setViewWishId(null); setConfirmingDelete(false); setDeleteError(""); setValidationMessage(""); restoreFocus();
  }, [restoreFocus]);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeDialog(); return; }
      const activeDialog = dialog === "compose" ? composeDialogRef.current : dialog === "view" ? viewDialogRef.current : bookDialogRef.current;
      if (activeDialog) trapFocus(event, activeDialog);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeDialog, dialog]);

  const loadBookPage = useCallback(async (cursor: string | null, query: string) => {
    setBookState("loading"); setBookError("");
    const parameters = new URLSearchParams({ limit: String(BOOK_PAGE_SIZE) });
    if (cursor) parameters.set("cursor", cursor);
    if (query.trim()) parameters.set("q", query.trim());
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
    returnFocusRef.current = triggerRef.current; setValidationMessage(""); setSelectedWish(null);
    setDialog("compose"); setAwakened(true); setAnnouncement("请写下你的愿望。");
  };

  const openWish = useCallback((wish: Wish, source: HTMLElement | null) => {
    returnFocusRef.current = source; setSelectedWish(wish); setConfirmingDelete(false); setDeleteError("");
    setViewWishId(wish.id); setViewState("ready"); setViewError(""); setDialog("view"); setAnnouncement(`已打开 ${wish.owner} 的枝头心愿。`);
  }, []);
  const openWishFromCanvas = useCallback((wishId: string, source: HTMLCanvasElement) => {
    const requestToken = viewRequestTokenRef.current + 1;
    viewRequestTokenRef.current = requestToken;
    returnFocusRef.current = source; setSelectedWish(null); setConfirmingDelete(false); setDeleteError("");
    setViewWishId(wishId); setViewState("loading"); setViewError(""); setDialog("view");
    setAnnouncement("正在从桃枝取下这封心笺。");
    void requestJson<{ wish?: unknown }>(`/api/wishes/${encodeURIComponent(wishId)}`)
      .then((payload) => {
        if (!mountedRef.current || viewRequestTokenRef.current !== requestToken) return;
        const wish = normalizeWish(payload.wish);
        if (!wish) throw new Error("这封心笺无法识别。");
        setSelectedWish(wish); setViewState("ready");
        setAnnouncement(`已打开 ${wish.owner} 的枝头心愿。`);
      })
      .catch((error) => {
        if (!mountedRef.current || viewRequestTokenRef.current !== requestToken) return;
        setViewError(error instanceof Error ? error.message : "心笺读取失败。");
        setViewState("error");
      });
  }, []);
  const openBook = (source: HTMLButtonElement) => {
    returnFocusRef.current = source; setBookCursorHistory([]); setDialog("book");
    void loadBookPage(null, activeBookQuery);
    setAnnouncement("已打开万愿花册，可搜索或分页查看全部心愿。");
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
    void loadBookPage(null, query);
  };

  const showNextBookPage = () => {
    if (!bookNextCursor || bookState === "loading") return;
    setBookCursorHistory((history) => [...history, bookCursor]);
    void loadBookPage(bookNextCursor, activeBookQuery);
  };

  const showPreviousBookPage = () => {
    if (!bookCursorHistory.length || bookState === "loading") return;
    const previousCursor = bookCursorHistory[bookCursorHistory.length - 1];
    setBookCursorHistory((history) => history.slice(0, -1));
    void loadBookPage(previousCursor, activeBookQuery);
  };

  const submitWish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (isSending || !user) return;
    const wishText = draft.trim();
    if (!wishText) { setValidationMessage("先把心愿写下来吧。"); textareaRef.current?.focus(); return; }
    const temporaryWish: Wish = { id: createTemporaryId(), text: wishText, owner: user.username, createdAt: new Date().toISOString() };
    setAwakened(true); setFlyingWish(temporaryWish); setIsSending(true); setDialog(null);
    setValidationMessage(""); setDraft(""); setBurstToken((token) => token + 1);
    setAnnouncement("心愿已化作信笺，正穿过桃花飞向枝头。");
    window.requestAnimationFrame(() => triggerRef.current?.focus());
    const flightStartedAt = performance.now();
    try {
      const payload = await requestJson<{ wish?: unknown }>("/api/wishes", { method: "POST", body: JSON.stringify({ text: wishText }) });
      const createdWish = normalizeWish(payload.wish);
      if (!createdWish) throw new Error("桃花信使返回了无法识别的心愿。");
      if (mountedRef.current) setFlyingWish(createdWish);
      const remaining = Math.max(0, LETTER_FLIGHT_MS - (performance.now() - flightStartedAt));
      await new Promise<void>((resolve) => { flightTimerRef.current = window.setTimeout(resolve, remaining); });
      if (!mountedRef.current) return;
      setBlossoms((current) => addNewestBlossom(current, createdWish));
      setTotalWishes((current) => current + 1);
      setFlyingWish(null); setIsSending(false);
      setAnnouncement("心愿已经抵达共享桃树，所有设备都能看到这朵花。"); flightTimerRef.current = null;
    } catch (error) {
      if (!mountedRef.current) return;
      const message = error instanceof Error ? error.message : "心愿未能送达，请重试。";
      setFlyingWish(null); setIsSending(false); setDraft(wishText); setValidationMessage(message); setDialog("compose"); setAnnouncement(message);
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
      setTotalWishes((current) => Math.max(0, current - 1));
      setBookTotal((current) => Math.max(0, current - 1));
      setIsDeleting(false); setDialog(null); setSelectedWish(null); setConfirmingDelete(false);
      setAnnouncement(user.role === "admin" ? "管理员已将这条心愿从共享桃树移除。" : "你的这条心愿已从共享桃树移除。");
      restoreFocus();
      if (shouldRefillCanopy) void refreshSharedWishes();
    } catch (error) {
      if (!mountedRef.current) return;
      setIsDeleting(false); setDeleteError(error instanceof Error ? error.message : "删除失败，请重试。");
    }
  };

  const handleBackdropPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !isDeleting) closeDialog();
  };
  const canDeleteSelected = Boolean(selectedWish && user && (user.role === "admin" || selectedWish.owner === user.username));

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
        <PeachTreeCanvas awakened={awakened} burstToken={burstToken} wishes={blossoms} totalWishes={totalWishes} onWishSelect={openWishFromCanvas} />
      </div>
      <header className="wish-tree-brand" aria-label="桃夭愿境">
        <span className="wish-tree-brand-seal" aria-hidden="true">愿</span><span className="wish-tree-brand-name">桃夭愿境</span>
      </header>
      <div className="wish-account">
        {user ? <span className="wish-account-name">{user.role === "admin" ? "管理员" : "许愿人"} · {user.username}</span> : null}
        <form className="wish-logout" action="/api/logout" method="post"><button type="submit" aria-label="退出当前账号">退出登录</button></form>
      </div>
      <section className="wish-tree-intro">
        <p className="wish-tree-kicker">一念花开 · 万愿归枝</p><h1 id="wish-tree-title">把心愿，交给春风</h1>
        <p className="wish-tree-description">每个人写下的心事，都会化作一朵全世界可见的桃花。</p>
      </section>
      <div className="wish-community-panel" aria-label="共享心愿状态">
        <span className="wish-community-count"><strong>{totalWishes.toLocaleString("zh-CN")}</strong><small>朵心愿花</small></span>
        <button type="button" onClick={(event) => openBook(event.currentTarget)} disabled={loadState !== "ready"}>打开万愿花册</button>
        <button className="wish-refresh-button" type="button" onClick={() => void refreshSharedWishes()} disabled={loadState !== "ready" || isRefreshing}>
          {isRefreshing ? "同步中…" : "同步"}
        </button>
      </div>
      {totalWishes > blossoms.length ? (
        <p className="wish-canopy-scope">树冠呈现最新 {blossoms.length.toLocaleString("zh-CN")} 朵，全部 {totalWishes.toLocaleString("zh-CN")} 条心愿均可在万愿花册中查阅。</p>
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
      {flyingWish ? <div className="wish-flight-layer" style={flightStyle(blossoms.length)} aria-hidden="true">
        <div className="wish-petal-vortex"><span className="wish-vortex-halo" />
          {VORTEX_PETALS.map((petal, index) => <i className="wish-vortex-petal" key={`${petal.angle}-${index}`}
            style={{ "--vortex-angle": `${petal.angle}deg`, "--vortex-radius": `${petal.radius}px`,
              "--vortex-delay": `${petal.delay}s`, "--vortex-size": `${petal.size}px` } as CSSProperties} />)}
        </div>
        <div className="wish-letter wish-letter--flying"><span className="wish-letter-whisper">
          {flyingWish.text.length > 20 ? `${flyingWish.text.slice(0, 20)}…` : flyingWish.text}</span>
          <span className="wish-letter-fold wish-letter-fold--left" /><span className="wish-letter-fold wish-letter-fold--right" /><span className="wish-letter-seal">愿</span>
        </div>
      </div> : null}
      <div className="wish-tree-actions">
        <button className="wish-trigger" type="button" ref={triggerRef} onClick={openComposer} aria-haspopup="dialog"
          aria-expanded={dialog === "compose"} aria-disabled={isSending || loadState !== "ready"} aria-describedby="wish-tree-action-hint">
          <span className="wish-trigger-ornament" aria-hidden="true">✦</span><span className="wish-trigger-label">{totalWishes ? "再许一愿" : "许下心愿"}</span>
          <small>WISH UPON THE BLOSSOM</small>
        </button>
        <p className="wish-tree-action-hint" id="wish-tree-action-hint">{isSending ? "心愿正在飞向桃枝…" : "轻触树上桃花，或打开花册查看全部心愿"}</p>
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

      {dialog === "view" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-view-dialog" ref={viewDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-view-title" aria-describedby="wish-view-content" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭心愿信笺"><span aria-hidden="true">×</span></button>
          <div className="wish-view-blossom" aria-hidden="true"><i /><i /><i /><i /><i /><span /></div><p className="wish-view-kicker">枝头心笺</p>
          <h2 id="wish-view-title">花中藏愿</h2>
          <div id="wish-view-content">
          {viewState === "loading" ? <div className="wish-dialog-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>正在取下心笺…</p></div> : null}
          {viewState === "error" ? <div className="wish-dialog-error" role="alert"><p>{viewError}</p>
            <button type="button" onClick={() => { if (viewWishId && returnFocusRef.current instanceof HTMLCanvasElement) openWishFromCanvas(viewWishId, returnFocusRef.current); }}>重试读取</button></div> : null}
          {viewState === "ready" && selectedWish ? <>
          <blockquote className="wish-view-text">{selectedWish.text}</blockquote>
          <div className="wish-view-meta"><span>许愿人：<strong>{selectedWish.owner}</strong></span>
            <time dateTime={selectedWish.createdAt}>许愿于 {formatWishTime(selectedWish.createdAt)}</time></div>
          {canDeleteSelected ? <div className="wish-delete-area">
            {!confirmingDelete ? <button className="wish-delete-trigger" type="button" onClick={() => setConfirmingDelete(true)}>删除这条心愿</button>
              : <div className="wish-delete-confirmation" role="alert" aria-live="assertive"><p>{user?.role === "admin" ? "确定以管理员身份删除这条心愿吗？" : "确定删除自己的这条心愿吗？"}</p>
                <div><button type="button" disabled={isDeleting} onClick={() => setConfirmingDelete(false)}>取消</button>
                  <button className="is-danger" type="button" disabled={isDeleting} onClick={() => void deleteSelectedWish()}>{isDeleting ? "正在删除…" : "确认删除"}</button></div></div>}
            {deleteError ? <p className="wish-delete-error" role="alert">{deleteError}</p> : null}
          </div> : null}
          </> : null}
          </div>
          <button className="wish-view-dismiss" type="button" onClick={closeDialog}>收好心愿</button>
        </section>
      </div> : null}

      {dialog === "book" ? <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
        <section className="wish-dialog wish-book-dialog" ref={bookDialogRef} role="dialog" aria-modal="true" aria-labelledby="wish-book-title" tabIndex={-1}>
          <div className="wish-dialog-aura" aria-hidden="true" />
          <button className="wish-dialog-close" type="button" ref={firstDialogButtonRef} onClick={closeDialog} aria-label="关闭万愿花册"><span aria-hidden="true">×</span></button>
          <p className="wish-view-kicker">共享桃枝 · {totalWishes.toLocaleString("zh-CN")} 愿</p><h2 id="wish-book-title">万愿花册</h2>
          <form className="wish-book-search" onSubmit={searchBook}><label><span className="sr-only">按心愿内容或许愿人搜索</span>
            <input value={bookQuery} maxLength={40} onChange={(event) => setBookQuery(event.target.value)} placeholder="至少 3 字搜索，留空显示全部…" /></label><button type="submit" disabled={bookState === "loading"}>搜索</button></form>
          <div className="wish-book-summary" role="status">找到 {bookTotal.toLocaleString("zh-CN")} 条 · 第 {bookCursorHistory.length + 1} 页</div>
          {bookState === "loading" ? <div className="wish-dialog-loading" role="status"><span className="wish-sync-spinner" aria-hidden="true" /><p>正在翻开花册…</p></div> : null}
          {bookState === "error" ? <div className="wish-dialog-error" role="alert"><p>{bookError}</p><button type="button" onClick={() => void loadBookPage(bookCursor, activeBookQuery)}>重试</button></div> : null}
          {bookState === "ready" && bookWishes.length ? <ul className="wish-book-list">{bookWishes.map((wish) => <li key={wish.id}>
            <button type="button" onClick={(event) => openWish(wish, event.currentTarget)}><span>{wish.text}</span><small>{wish.owner} · {formatWishTime(wish.createdAt)}</small></button>
          </li>)}</ul> : null}
          {bookState === "ready" && !bookWishes.length ? <p className="wish-book-empty">还没有匹配的心愿。</p> : null}
          <div className="wish-book-pagination"><button type="button" disabled={!bookCursorHistory.length || bookState === "loading"} onClick={showPreviousBookPage}>上一页</button>
            <button type="button" disabled={!bookNextCursor || bookState === "loading"} onClick={showNextBookPage}>下一页</button></div>
        </section>
      </div> : null}
    </main>
  );
}
