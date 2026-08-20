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

const STORAGE_KEY = "taoyao-wish-tree-state-v1";
const WISH_LIMIT = 120;
const LETTER_FLIGHT_MS = 2800;

type Wish = {
  id: string;
  text: string;
  createdAt: string;
  branchIndex: number;
};

type StoredState = {
  version: 1;
  awakened: boolean;
  wishes: Wish[];
};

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
  { x: 4, y: 24, size: 0.8, delay: 0.08 },
  { x: 10, y: 65, size: 1.08, delay: 0.36 },
  { x: 18, y: 13, size: 0.68, delay: 0.62 },
  { x: 25, y: 80, size: 0.92, delay: 0.18 },
  { x: 36, y: 7, size: 0.74, delay: 0.48 },
  { x: 49, y: 88, size: 0.82, delay: 0.72 },
  { x: 58, y: 9, size: 1.02, delay: 0.26 },
  { x: 69, y: 84, size: 0.72, delay: 0.56 },
  { x: 78, y: 6, size: 0.88, delay: 0.12 },
  { x: 88, y: 77, size: 1.12, delay: 0.42 },
  { x: 96, y: 18, size: 0.76, delay: 0.68 },
  { x: 97, y: 57, size: 0.94, delay: 0.3 },
];

const VORTEX_PETALS = Array.from({ length: 22 }, (_, index) => ({
  angle: index * (360 / 22),
  radius: 92 + (index % 5) * 24,
  delay: (index % 7) * 0.055,
  size: 7 + (index % 4) * 2,
}));

function createWishId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  return `wish-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normalizeBranchIndex(index: number) {
  const integerIndex = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((integerIndex % BRANCH_POINTS.length) + BRANCH_POINTS.length) % BRANCH_POINTS.length;
}

function readStoredState(): StoredState | null {
  try {
    const rawState = window.localStorage.getItem(STORAGE_KEY);
    if (!rawState) return null;

    const parsed = JSON.parse(rawState) as Partial<StoredState>;
    if (!Array.isArray(parsed.wishes)) return null;

    const wishes = parsed.wishes.flatMap((candidate) => {
      if (!candidate || typeof candidate !== "object") return [];

      const wish = candidate as Partial<Wish>;
      const text = typeof wish.text === "string" ? wish.text.trim().slice(0, WISH_LIMIT) : "";
      const createdAt = typeof wish.createdAt === "string" ? wish.createdAt : "";
      if (!text || Number.isNaN(new Date(createdAt).getTime())) return [];

      return [{
        id: typeof wish.id === "string" && wish.id ? wish.id : createWishId(),
        text,
        createdAt,
        branchIndex: normalizeBranchIndex(Number(wish.branchIndex)),
      }];
    });

    return {
      version: 1,
      awakened: Boolean(parsed.awakened || wishes.length > 0),
      wishes,
    };
  } catch {
    return null;
  }
}

function formatWishTime(isoTime: string) {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return "很久以前";

  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function branchStyle(branchIndex: number, sequence: number): CSSProperties {
  const point = BRANCH_POINTS[normalizeBranchIndex(branchIndex)];
  const cycle = Math.floor(sequence / BRANCH_POINTS.length);
  const offset = cycle === 0 ? 0 : ((cycle % 3) - 1) * 1.25;

  return {
    "--wish-x": `${point.x + offset}%`,
    "--wish-y": `${point.y + offset * 0.55}%`,
    "--wish-mobile-x": `${point.mobileX + offset}%`,
    "--wish-mobile-y": `${point.mobileY + offset * 0.55}%`,
    "--wish-rotation": `${point.rotation + cycle * 4}deg`,
    "--wish-scale": point.scale,
    "--wish-bloom-delay": `${(sequence % 6) * -0.32}s`,
    "--wish-flight-x": `${point.x - 50}vw`,
    "--wish-flight-y": `${point.y - 56}vh`,
    "--wish-mobile-flight-x": `${point.mobileX - 50}vw`,
    "--wish-mobile-flight-y": `${point.mobileY - 56}vh`,
  } as CSSProperties;
}

function trapFocus(event: globalThis.KeyboardEvent, container: HTMLElement) {
  if (event.key !== "Tab") return;

  const focusableElements = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");

  if (focusableElements.length === 0) {
    event.preventDefault();
    container.focus();
    return;
  }

  const first = focusableElements[0];
  const last = focusableElements[focusableElements.length - 1];
  const activeElement = document.activeElement;

  if (event.shiftKey && activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export default function WishTreeExperience() {
  const [awakened, setAwakened] = useState(false);
  const [wishes, setWishes] = useState<Wish[]>([]);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<"compose" | "view" | null>(null);
  const [selectedWish, setSelectedWish] = useState<Wish | null>(null);
  const [flyingWish, setFlyingWish] = useState<Wish | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [burstToken, setBurstToken] = useState(0);
  const [validationMessage, setValidationMessage] = useState("");
  const [announcement, setAnnouncement] = useState("桃树静候你的心愿。");
  const [hasHydrated, setHasHydrated] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composeDialogRef = useRef<HTMLElement>(null);
  const viewDialogRef = useRef<HTMLElement>(null);
  const viewCloseRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const flightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let isActive = true;
    window.queueMicrotask(() => {
      if (!isActive) return;
      const storedState = readStoredState();
      if (storedState) {
        setAwakened(storedState.awakened);
        setWishes(storedState.wishes);
      }
      setHasHydrated(true);
    });

    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    if (!hasHydrated) return;

    try {
      const state: StoredState = { version: 1, awakened, wishes };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The experience remains fully usable if storage is private or unavailable.
    }
  }, [awakened, hasHydrated, wishes]);

  useEffect(() => {
    if (!dialog) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => {
      if (dialog === "compose") textareaRef.current?.focus();
      if (dialog === "view") viewCloseRef.current?.focus();
    });

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
    };
  }, [dialog]);

  useEffect(() => () => {
    if (flightTimerRef.current) window.clearTimeout(flightTimerRef.current);
  }, []);

  const restoreFocus = useCallback(() => {
    const target = returnFocusRef.current;
    window.requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
      else triggerRef.current?.focus();
    });
  }, []);

  const closeDialog = useCallback(() => {
    setDialog(null);
    setSelectedWish(null);
    setValidationMessage("");
    restoreFocus();
  }, [restoreFocus]);

  useEffect(() => {
    if (!dialog) return;

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
        return;
      }

      const activeDialog = dialog === "compose" ? composeDialogRef.current : viewDialogRef.current;
      if (event.key === "Tab" && activeDialog) trapFocus(event, activeDialog);
    };

    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [closeDialog, dialog]);

  const openComposer = () => {
    if (isSending) {
      setAnnouncement("心愿正在飞向枝头，请稍候片刻。");
      return;
    }

    returnFocusRef.current = triggerRef.current;
    setValidationMessage("");
    setSelectedWish(null);
    setDialog("compose");

    if (!awakened) {
      setAwakened(true);
      setAnnouncement("桃花已为你盛开。现在，请写下你的愿望。");
    } else {
      setAnnouncement("请写下你的愿望。");
    }
  };

  const openWish = (wish: Wish, source: HTMLButtonElement) => {
    returnFocusRef.current = source;
    setSelectedWish(wish);
    setDialog("view");
    setAnnouncement("已打开枝头心愿。");
  };

  const submitWish = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSending) return;

    const wishText = draft.trim();
    if (!wishText) {
      setValidationMessage("先把心愿写下来吧。");
      textareaRef.current?.focus();
      return;
    }

    const nextWish: Wish = {
      id: createWishId(),
      text: wishText,
      createdAt: new Date().toISOString(),
      branchIndex: wishes.length % BRANCH_POINTS.length,
    };

    setAwakened(true);
    setFlyingWish(nextWish);
    setIsSending(true);
    setDialog(null);
    setValidationMessage("");
    setDraft("");
    setBurstToken((currentToken) => currentToken + 1);
    setAnnouncement("心愿已化作信笺，正穿过桃花飞向枝头。");
    window.requestAnimationFrame(() => triggerRef.current?.focus());

    if (flightTimerRef.current) window.clearTimeout(flightTimerRef.current);
    flightTimerRef.current = window.setTimeout(() => {
      setWishes((currentWishes) => [...currentWishes, nextWish]);
      setFlyingWish(null);
      setIsSending(false);
      setAnnouncement("心愿已经抵达枝头，长成了一朵可以轻触的桃花。");
      flightTimerRef.current = null;
    }, LETTER_FLIGHT_MS);
  };

  const handleBackdropPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) closeDialog();
  };

  const flyingWishSequence = wishes.length;

  return (
    <main
      className={`wish-tree-experience${awakened ? " is-awakened" : ""}${isSending ? " is-sending" : ""}`}
      data-ready={hasHydrated ? "true" : "false"}
      aria-labelledby="wish-tree-title"
    >
      <div className="wish-scene-backdrop" aria-hidden="true">
        <div className="wish-scene-stars" />
        <div className="wish-scene-moon" />
        <div className="wish-scene-mountains wish-scene-mountains--far" />
        <div className="wish-scene-mountains wish-scene-mountains--near" />
        <div className="wish-scene-mist wish-scene-mist--one" />
        <div className="wish-scene-mist wish-scene-mist--two" />
      </div>

      <div className="wish-tree-canvas" aria-hidden="true">
        <PeachTreeCanvas awakened={awakened} burstToken={burstToken} />
      </div>

      <header className="wish-tree-brand" aria-label="桃夭愿境">
        <span className="wish-tree-brand-seal" aria-hidden="true">愿</span>
        <span className="wish-tree-brand-name">桃夭愿境</span>
      </header>

      <form className="wish-logout" action="/api/logout" method="post">
        <button type="submit" aria-label="退出当前账号">退出登录</button>
      </form>

      <section className="wish-tree-intro">
        <p className="wish-tree-kicker">一念花开 · 万愿归枝</p>
        <h1 id="wish-tree-title">把心愿，交给春风</h1>
        <p className="wish-tree-description">写下一桩心事，看它化作桃花，停在属于你的枝头。</p>
      </section>

      {awakened ? (
        <div className="wish-peripheral-blossoms" aria-hidden="true">
          {PERIPHERAL_BLOSSOMS.map((blossom, index) => (
            <i
              className="wish-peripheral-blossom"
              key={`${blossom.x}-${blossom.y}`}
              style={{
                "--ambient-x": `${blossom.x}%`,
                "--ambient-y": `${blossom.y}%`,
                "--ambient-size": blossom.size,
                "--ambient-delay": `${blossom.delay}s`,
                "--ambient-drift": `${index % 2 === 0 ? -1 : 1}`,
              } as CSSProperties}
            />
          ))}
        </div>
      ) : null}

      <div className="wish-blossom-layer" aria-label={`枝头共有 ${wishes.length} 朵心愿花`}>
        {wishes.map((wish, index) => (
          <button
            className="wish-blossom-node"
            type="button"
            key={wish.id}
            style={branchStyle(wish.branchIndex, index)}
            data-branch-slot={wish.branchIndex}
            onClick={(event) => openWish(wish, event.currentTarget)}
            aria-label={`查看第 ${index + 1} 朵心愿花，许愿时间 ${formatWishTime(wish.createdAt)}`}
          >
            <span className="wish-blossom-glow" aria-hidden="true" />
            <span className="wish-blossom-petals" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
            <span className="wish-blossom-center" aria-hidden="true" />
          </button>
        ))}
      </div>

      {flyingWish ? (
        <div
          className="wish-flight-layer"
          style={branchStyle(flyingWish.branchIndex, flyingWishSequence)}
          aria-hidden="true"
        >
          <div className="wish-petal-vortex">
            <span className="wish-vortex-halo" />
            {VORTEX_PETALS.map((petal, index) => (
              <i
                className="wish-vortex-petal"
                key={`${petal.angle}-${index}`}
                style={{
                  "--vortex-angle": `${petal.angle}deg`,
                  "--vortex-radius": `${petal.radius}px`,
                  "--vortex-delay": `${petal.delay}s`,
                  "--vortex-size": `${petal.size}px`,
                } as CSSProperties}
              />
            ))}
          </div>
          <div className="wish-letter wish-letter--flying">
            <span className="wish-letter-whisper">
              {flyingWish.text.length > 20 ? `${flyingWish.text.slice(0, 20)}…` : flyingWish.text}
            </span>
            <span className="wish-letter-fold wish-letter-fold--left" />
            <span className="wish-letter-fold wish-letter-fold--right" />
            <span className="wish-letter-seal">愿</span>
          </div>
        </div>
      ) : null}

      <div className="wish-tree-actions">
        <button
          className="wish-trigger"
          type="button"
          ref={triggerRef}
          onClick={openComposer}
          aria-haspopup="dialog"
          aria-expanded={dialog === "compose"}
          aria-disabled={isSending}
          aria-describedby="wish-tree-action-hint"
        >
          <span className="wish-trigger-ornament" aria-hidden="true">✦</span>
          <span className="wish-trigger-label">{awakened ? "再许一愿" : "许下心愿"}</span>
          <small>WISH UPON THE BLOSSOM</small>
        </button>
        <p className="wish-tree-action-hint" id="wish-tree-action-hint">
          {isSending ? "心愿正在飞向桃枝…" : awakened ? "轻触枝头桃花，可重读心愿" : "轻触开启一场桃花盛放"}
        </p>
      </div>

      <p className="wish-tree-status sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      {dialog === "compose" ? (
        <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
          <section
            className="wish-dialog wish-compose-dialog"
            ref={composeDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="wish-compose-title"
            aria-describedby="wish-compose-hint"
            tabIndex={-1}
          >
            <div className="wish-dialog-aura" aria-hidden="true" />
            <span className="wish-dialog-corner wish-dialog-corner--top-left" aria-hidden="true" />
            <span className="wish-dialog-corner wish-dialog-corner--top-right" aria-hidden="true" />
            <span className="wish-dialog-corner wish-dialog-corner--bottom-left" aria-hidden="true" />
            <span className="wish-dialog-corner wish-dialog-corner--bottom-right" aria-hidden="true" />

            <button className="wish-dialog-close" type="button" onClick={closeDialog} aria-label="关闭愿望输入框">
              <span aria-hidden="true">×</span>
            </button>

            <div className="wish-dialog-heading">
              <span className="wish-dialog-flourish" aria-hidden="true">桃</span>
              <p>桃花为笺 · 春风为使</p>
              <h2 id="wish-compose-title">说出你的愿望</h2>
              <p id="wish-compose-hint">把此刻最想实现的事，轻轻写在这里。</p>
            </div>

            <form className="wish-compose-form" onSubmit={submitWish}>
              <label className="sr-only" htmlFor="wish-textarea">写下你的愿望</label>
              <div className="wish-textarea-wrap">
                <textarea
                  id="wish-textarea"
                  className="wish-textarea"
                  ref={textareaRef}
                  value={draft}
                  maxLength={WISH_LIMIT}
                  rows={5}
                  placeholder="愿岁岁常欢愉，万事皆胜意……"
                  onChange={(event) => {
                    setDraft(event.target.value);
                    if (validationMessage) setValidationMessage("");
                  }}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  aria-invalid={Boolean(validationMessage)}
                  aria-describedby={`wish-compose-hint wish-character-count${validationMessage ? " wish-validation-message" : ""}`}
                />
                <span className="wish-ink-line" aria-hidden="true" />
                <span className="wish-character-count" id="wish-character-count" aria-live="polite">
                  {draft.length} / {WISH_LIMIT}
                </span>
              </div>

              {validationMessage ? (
                <p className="wish-validation-message" id="wish-validation-message" role="alert">
                  {validationMessage}
                </p>
              ) : null}

              <div className="wish-dialog-actions">
                <button className="wish-dialog-secondary" type="button" onClick={closeDialog}>暂且收起</button>
                <button className="wish-dialog-confirm" type="submit">
                  <span>确认心愿</span>
                  <i aria-hidden="true">寄往桃枝</i>
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : null}

      {dialog === "view" && selectedWish ? (
        <div className="wish-dialog-backdrop" onPointerDown={handleBackdropPointerDown}>
          <section
            className="wish-dialog wish-view-dialog"
            ref={viewDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="wish-view-title"
            aria-describedby="wish-view-time"
            tabIndex={-1}
          >
            <div className="wish-dialog-aura" aria-hidden="true" />
            <button
              className="wish-dialog-close"
              type="button"
              ref={viewCloseRef}
              onClick={closeDialog}
              aria-label="关闭心愿信笺"
            >
              <span aria-hidden="true">×</span>
            </button>

            <div className="wish-view-blossom" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
              <span />
            </div>
            <p className="wish-view-kicker">枝头心笺</p>
            <h2 id="wish-view-title">花中藏愿</h2>
            <blockquote className="wish-view-text">{selectedWish.text}</blockquote>
            <time className="wish-view-time" id="wish-view-time" dateTime={selectedWish.createdAt}>
              许愿于 {formatWishTime(selectedWish.createdAt)}
            </time>
            <button className="wish-view-dismiss" type="button" onClick={closeDialog}>收好心愿</button>
          </section>
        </div>
      ) : null}
    </main>
  );
}
