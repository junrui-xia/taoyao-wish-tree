"use client";

import { useEffect, useRef } from "react";

export interface PeachTreeCanvasProps {
  awakened: boolean;
  burstToken: number;
  wishes: readonly WishCanvasItem[];
  pendingWish?: WishCanvasItem | null;
  totalWishes?: number;
  onWishSelect?: (wishId: string, source: HTMLCanvasElement) => void;
  onPendingWishTarget?: (target: WishScreenTarget | null) => void;
}

export type WishCanvasItem = {
  id: string;
  seed?: number | string;
};

export type WishScreenTarget = {
  id: string;
  x: number;
  y: number;
  radius: number;
};

type Point = { x: number; y: number };

type Branch = {
  start: Point;
  control: Point;
  end: Point;
  width: number;
  layer: 0 | 1 | 2;
  phase: number;
};

type Blossom = Point & {
  size: number;
  phase: number;
  tone: number;
  reveal: number;
  layer: 0 | 1 | 2;
};

type Mote = Point & {
  size: number;
  phase: number;
};

type FallingPetal = Point & {
  velocityX: number;
  velocityY: number;
  size: number;
  rotation: number;
  spin: number;
  phase: number;
  alpha: number;
  age: number;
  life: number;
  layer: 0 | 1 | 2;
};

type BurstPetal = {
  angle: number;
  distance: number;
  target: Point;
  size: number;
  spin: number;
  phase: number;
  arc: number;
  tone: number;
};

type BurstWave = {
  startedAt: number;
  wishId: string | null;
  origin: Point;
  focus: Point;
  petals: BurstPetal[];
};

type SettledBloom = Point & {
  createdAt: number;
  expiresAt: number;
  wishId: string | null;
  phase: number;
  radius: number;
  tone: number;
};

type SceneController = {
  repaint: () => void;
  triggerBurst: () => void;
  updatePendingWish: () => void;
  updateWishes: () => void;
};

type SharedWishPoint = Point & {
  id: string;
  radius: number;
  tone: number;
};

const DESIGN_WIDTH = 1000;
const DESIGN_HEIGHT = 900;
const MAX_CANOPY_WISHES = 20_000;
const WISH_ARRIVAL_MS = 2800;
const TAU = Math.PI * 2;
const WISH_HIT_CELL = 18;

function hashText(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function createWishSlots() {
  const slots: Point[] = [];
  const columns = 280;
  const rows = 160;
  for (let row = 0; row < rows; row += 1) {
    const normalizedY = (row + 0.5) / rows;
    for (let column = 0; column < columns; column += 1) {
      const normalizedX = (column + 0.5) / columns;
      const main = ((normalizedX - 0.5) / 0.49) ** 2 + ((normalizedY - 0.47) / 0.46) ** 2 <= 1;
      const leftLobe = ((normalizedX - 0.23) / 0.25) ** 2 + ((normalizedY - 0.46) / 0.34) ** 2 <= 1;
      const rightLobe = ((normalizedX - 0.78) / 0.25) ** 2 + ((normalizedY - 0.46) / 0.35) ** 2 <= 1;
      const crown = ((normalizedX - 0.52) / 0.35) ** 2 + ((normalizedY - 0.22) / 0.22) ** 2 <= 1;
      if (!(main || leftLobe || rightLobe || crown)) continue;
      slots.push({
        x: 62 + normalizedX * 876,
        y: 42 + normalizedY * 590,
      });
    }
  }
  return slots;
}

const SHARED_WISH_SLOTS = createWishSlots();

function sharedWishRadius(count: number) {
  if (count <= 80) return 10;
  if (count <= 400) return 7.2;
  if (count <= 1600) return 5.2;
  if (count <= 6000) return 3.5;
  if (count <= 12000) return 2.5;
  return 1.8;
}

function layoutSharedWishes(wishes: readonly WishCanvasItem[]) {
  const occupied = new Uint8Array(SHARED_WISH_SLOTS.length);
  const ordered = [...wishes].sort((a, b) => a.id.localeCompare(b.id));
  const baseRadius = sharedWishRadius(ordered.length);
  return ordered.map((wish, index): SharedWishPoint => {
    const source = `${wish.seed ?? ""}:${wish.id}`;
    const hash = hashText(source);
    let slotIndex = hash % SHARED_WISH_SLOTS.length;
    let probes = 0;
    while (occupied[slotIndex] && probes < SHARED_WISH_SLOTS.length) {
      slotIndex = (slotIndex + 1) % SHARED_WISH_SLOTS.length;
      probes += 1;
    }
    if (probes < SHARED_WISH_SLOTS.length) occupied[slotIndex] = 1;
    const slot = SHARED_WISH_SLOTS[slotIndex];
    const sizeVariation = 0.78 + (((hash >>> 8) & 0xffff) / 0xffff) * 0.44;
    return {
      id: wish.id,
      x: slot?.x ?? 90 + ((hash & 0xffff) / 0xffff) * 820,
      y: slot?.y ?? 70 + (((hash >>> 16) & 0xffff) / 0xffff) * 520,
      radius: baseRadius * sizeVariation,
      tone: (hash + index) % 4,
    };
  });
}

function wishesWithPending(
  wishes: readonly WishCanvasItem[],
  pendingWish: WishCanvasItem,
) {
  return [
    pendingWish,
    ...wishes.filter((wish) => wish.id !== pendingWish.id),
  ].slice(0, MAX_CANOPY_WISHES);
}

const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value));

const easeOutCubic = (value: number) => 1 - (1 - value) ** 3;
const easeInOutCubic = (value: number) =>
  value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;

function seededRandom(seed: number) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function createTreeModel() {
  const random = seededRandom(0x70656163);
  const branches: Branch[] = [];
  const blossoms: Blossom[] = [];
  const motes: Mote[] = [];

  const addBlossomCluster = (
    x: number,
    y: number,
    layer: 0 | 1 | 2,
    scale = 1,
  ) => {
    const count = 2 + Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      const angle = random() * TAU;
      const radius = (4 + random() * 18) * scale;
      blossoms.push({
        x: x + Math.cos(angle) * radius,
        y: y + Math.sin(angle) * radius * 0.72,
        size: (5.6 + random() * 5.8) * scale,
        phase: random() * TAU,
        tone: Math.floor(random() * 4),
        reveal: random(),
        layer,
      });
    }
  };

  const grow = (
    x: number,
    y: number,
    length: number,
    angle: number,
    width: number,
    depth: number,
    maxDepth: number,
    layer: 0 | 1 | 2,
  ) => {
    const end = {
      x: x + Math.cos(angle) * length,
      y: y + Math.sin(angle) * length,
    };
    const bend = (random() - 0.5) * length * 0.28;
    const control = {
      x: x + Math.cos(angle) * length * 0.52 - Math.sin(angle) * bend,
      y: y + Math.sin(angle) * length * 0.52 + Math.cos(angle) * bend,
    };

    branches.push({
      start: { x, y },
      control,
      end,
      width,
      layer,
      phase: random() * TAU,
    });

    if (depth >= maxDepth) {
      addBlossomCluster(end.x, end.y, layer, 0.82 + layer * 0.1);
      return;
    }

    if (depth >= 2 && random() > 0.68) {
      const progress = 0.45 + random() * 0.42;
      addBlossomCluster(
        x + (end.x - x) * progress,
        y + (end.y - y) * progress,
        layer,
        0.62,
      );
    }

    const childCount = depth === 0 || random() > 0.86 ? 3 : 2;
    const spread = 0.3 + random() * 0.22;
    for (let child = 0; child < childCount; child += 1) {
      const centered = child - (childCount - 1) / 2;
      const nextAngle = clamp(
        angle + centered * spread + (random() - 0.5) * 0.16,
        -Math.PI + 0.1,
        -0.1,
      );
      grow(
        end.x,
        end.y,
        length * (0.61 + random() * 0.1),
        nextAngle,
        width * (0.57 + random() * 0.05),
        depth + 1,
        maxDepth,
        layer,
      );
    }
  };

  const crowns: Array<{
    x: number;
    y: number;
    length: number;
    angle: number;
    width: number;
    depth: number;
    layer: 0 | 1 | 2;
  }> = [
    { x: 514, y: 626, length: 224, angle: -2.92, width: 35, depth: 4, layer: 0 },
    { x: 520, y: 592, length: 154, angle: -2.72, width: 31, depth: 3, layer: 0 },
    { x: 518, y: 562, length: 216, angle: -2.46, width: 30, depth: 4, layer: 1 },
    { x: 524, y: 535, length: 176, angle: -2.22, width: 27, depth: 4, layer: 1 },
    { x: 535, y: 472, length: 178, angle: -1.57, width: 25, depth: 4, layer: 1 },
    { x: 542, y: 504, length: 178, angle: -0.94, width: 29, depth: 4, layer: 2 },
    { x: 548, y: 552, length: 218, angle: -0.68, width: 30, depth: 4, layer: 2 },
    { x: 555, y: 574, length: 162, angle: -0.43, width: 31, depth: 4, layer: 1 },
    { x: 552, y: 625, length: 220, angle: -0.19, width: 35, depth: 4, layer: 0 },
    { x: 529, y: 650, length: 142, angle: -2.48, width: 34, depth: 3, layer: 0 },
  ];

  crowns.forEach((crown) =>
    grow(
      crown.x,
      crown.y,
      crown.length,
      crown.angle,
      crown.width,
      0,
      crown.depth,
      crown.layer,
    ),
  );

  branches.sort((a, b) => b.width - a.width);

  for (let index = 0; index < 44; index += 1) {
    motes.push({
      x: 115 + random() * 770,
      y: 105 + random() * 475,
      size: 0.7 + random() * 1.8,
      phase: random() * TAU,
    });
  }

  return { branches, blossoms, motes };
}

function createBlossomSprites() {
  const palettes = [
    ["#fff8f3", "#ffd6df", "#f585aa", "#9f305d"],
    ["#fff9ed", "#ffc9da", "#ed739f", "#9a2e61"],
    ["#fff3f5", "#fcb6cf", "#dc5b91", "#812653"],
    ["#fffceb", "#ffdbe5", "#ff9cba", "#b43a68"],
  ];

  return palettes.map((palette, paletteIndex) => {
    const sprite = document.createElement("canvas");
    sprite.width = 112;
    sprite.height = 112;
    const context = sprite.getContext("2d");
    if (!context) return sprite;

    context.translate(56, 56);
    const aura = context.createRadialGradient(0, 0, 3, 0, 0, 52);
    aura.addColorStop(0, `${palette[2]}66`);
    aura.addColorStop(0.42, `${palette[2]}24`);
    aura.addColorStop(1, `${palette[2]}00`);
    context.fillStyle = aura;
    context.beginPath();
    context.arc(0, 0, 52, 0, TAU);
    context.fill();

    context.rotate(paletteIndex * 0.13);
    for (let petal = 0; petal < 5; petal += 1) {
      context.save();
      context.rotate((petal / 5) * TAU);
      const gradient = context.createRadialGradient(0, -7, 2, 0, -23, 29);
      gradient.addColorStop(0, palette[0]);
      gradient.addColorStop(0.34, palette[1]);
      gradient.addColorStop(0.78, palette[2]);
      gradient.addColorStop(1, palette[3]);
      context.fillStyle = gradient;
      context.beginPath();
      context.moveTo(0, -3);
      context.bezierCurveTo(15, -10, 15, -29, 0, -37);
      context.bezierCurveTo(-15, -29, -15, -10, 0, -3);
      context.fill();
      context.restore();
    }

    const center = context.createRadialGradient(-2, -2, 1, 0, 0, 11);
    center.addColorStop(0, "#fffceb");
    center.addColorStop(0.28, "#ffd47d");
    center.addColorStop(0.67, "#ee8b85");
    center.addColorStop(1, "#a93161");
    context.fillStyle = center;
    context.beginPath();
    context.arc(0, 0, 10, 0, TAU);
    context.fill();
    return sprite;
  });
}

function displacedPoint(point: Point, time: number, motion = 1): Point {
  const heightFactor = clamp((790 - point.y) / 700);
  const primary = Math.sin(time * 0.00042 + point.y * 0.0043) * 8.5;
  const detail = Math.sin(time * 0.00073 + point.x * 0.0061) * 3.2;
  return {
    x: point.x + (primary + detail) * heightFactor ** 1.55 * motion,
    y:
      point.y +
      Math.cos(time * 0.00036 + point.x * 0.004) *
        1.5 *
        heightFactor *
        motion,
  };
}

function traceQuadratic(
  context: CanvasRenderingContext2D,
  branch: Branch,
  time: number,
  motion: number,
) {
  const start = displacedPoint(branch.start, time, motion);
  const control = displacedPoint(branch.control, time, motion);
  const end = displacedPoint(branch.end, time, motion);
  context.beginPath();
  context.moveTo(start.x, start.y);
  context.quadraticCurveTo(control.x, control.y, end.x, end.y);
}

function drawPetalShape(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rotation: number,
  alpha: number,
  tone = 0,
) {
  context.save();
  context.translate(x, y);
  context.rotate(rotation);
  context.globalAlpha *= alpha;
  context.fillStyle = tone % 2 ? "#f78fb2" : "#ffd0dc";
  context.strokeStyle = tone % 2 ? "#fff0f4aa" : "#e36f9aaa";
  context.lineWidth = Math.max(0.35, size * 0.08);
  context.beginPath();
  context.moveTo(0, -size);
  context.bezierCurveTo(
    size * 0.76,
    -size * 0.52,
    size * 0.72,
    size * 0.45,
    0,
    size,
  );
  context.bezierCurveTo(
    -size * 0.52,
    size * 0.35,
    -size * 0.56,
    -size * 0.46,
    0,
    -size,
  );
  context.fill();
  context.stroke();
  context.restore();
}

export default function PeachTreeCanvas({
  awakened,
  burstToken,
  wishes,
  pendingWish = null,
  totalWishes = wishes.length,
  onWishSelect,
  onPendingWishTarget,
}: PeachTreeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const awakenedRef = useRef(awakened);
  const wishesRef = useRef(wishes);
  const pendingWishRef = useRef(pendingWish);
  const onWishSelectRef = useRef(onWishSelect);
  const onPendingWishTargetRef = useRef(onPendingWishTarget);
  const controllerRef = useRef<SceneController | null>(null);
  const previousBurstTokenRef = useRef(burstToken);
  const sceneMountedRef = useRef(false);

  useEffect(() => {
    awakenedRef.current = awakened;
    controllerRef.current?.repaint();
  }, [awakened]);

  useEffect(() => {
    wishesRef.current = wishes;
    controllerRef.current?.updateWishes();
  }, [wishes]);

  useEffect(() => {
    pendingWishRef.current = pendingWish;
    controllerRef.current?.updatePendingWish();
  }, [pendingWish]);

  useEffect(() => {
    onWishSelectRef.current = onWishSelect;
  }, [onWishSelect]);

  useEffect(() => {
    onPendingWishTargetRef.current = onPendingWishTarget;
    controllerRef.current?.updatePendingWish();
  }, [onPendingWishTarget]);

  useEffect(() => {
    if (!sceneMountedRef.current) {
      previousBurstTokenRef.current = burstToken;
      return;
    }
    if (previousBurstTokenRef.current !== burstToken) {
      previousBurstTokenRef.current = burstToken;
      controllerRef.current?.triggerBurst();
    }
  }, [burstToken]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) return;

    const { branches, blossoms, motes } = createTreeModel();
    const blossomSprites = createBlossomSprites();
    const particleRandom = seededRandom(0x626c6f6f);
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = motionQuery.matches;
    let cssWidth = 0;
    let cssHeight = 0;
    let pixelRatio = 1;
    let frameId = 0;
    let lastFrame = performance.now();
    let awakenLevel = awakenedRef.current ? 1 : 0;
    let spawnBudget = 0;
    let reducedBurstAccent = 0;
    let sceneScale = 1;
    let sceneOffsetX = 0;
    let sceneOffsetY = 0;
    let sharedWishPoints: SharedWishPoint[] = [];
    let maximumSharedWishRadius = 0;
    let pendingWishPoint: SharedWishPoint | null = null;
    let hoveredWishId: string | null = null;
    let hoveredWishPoint: SharedWishPoint | null = null;
    let lastReportedTarget: WishScreenTarget | null = null;
    const fallingPetals: FallingPetal[] = [];
    const burstWaves: BurstWave[] = [];
    const settledBlooms: SettledBloom[] = [];
    const sharedWishBins = new Map<string, SharedWishPoint[]>();
    const sharedWishLayer = document.createElement("canvas");
    sharedWishLayer.width = DESIGN_WIDTH;
    sharedWishLayer.height = DESIGN_HEIGHT;
    const sharedWishContext = sharedWishLayer.getContext("2d", { alpha: true });

    const wishBinKey = (x: number, y: number) =>
      `${Math.floor(x / WISH_HIT_CELL)}:${Math.floor(y / WISH_HIT_CELL)}`;

    const rebuildSharedWishes = () => {
      sharedWishPoints = layoutSharedWishes(wishesRef.current);
      maximumSharedWishRadius = sharedWishPoints.reduce(
        (maximum, point) => Math.max(maximum, point.radius),
        0,
      );
      hoveredWishPoint = hoveredWishId
        ? sharedWishPoints.find((point) => point.id === hoveredWishId) ?? null
        : null;
      sharedWishBins.clear();
      sharedWishPoints.forEach((point) => {
        const key = wishBinKey(point.x, point.y);
        const bin = sharedWishBins.get(key);
        if (bin) bin.push(point);
        else sharedWishBins.set(key, [point]);
      });
      if (!sharedWishContext) return;
      sharedWishContext.clearRect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
      const detailed = sharedWishPoints.length <= 1800;
      sharedWishPoints.forEach((point) => {
        const palette = ["#ffd7e2", "#ffadc5", "#f486ac", "#ffe9e5"];
        sharedWishContext.save();
        sharedWishContext.translate(point.x, point.y);
        if (detailed) {
          sharedWishContext.fillStyle = palette[point.tone];
          for (let petal = 0; petal < 5; petal += 1) {
            sharedWishContext.save();
            sharedWishContext.rotate((petal / 5) * TAU);
            sharedWishContext.beginPath();
            sharedWishContext.ellipse(0, -point.radius * 0.72, point.radius * 0.42, point.radius * 0.72, 0, 0, TAU);
            sharedWishContext.fill();
            sharedWishContext.restore();
          }
          sharedWishContext.fillStyle = "#f5d998";
          sharedWishContext.beginPath();
          sharedWishContext.arc(0, 0, Math.max(0.9, point.radius * 0.24), 0, TAU);
          sharedWishContext.fill();
        } else {
          sharedWishContext.fillStyle = palette[point.tone];
          sharedWishContext.beginPath();
          sharedWishContext.arc(0, 0, point.radius, 0, TAU);
          sharedWishContext.fill();
          if (point.radius >= 2.4) {
            sharedWishContext.fillStyle = "rgba(255, 241, 205, .9)";
            sharedWishContext.beginPath();
            sharedWishContext.arc(0, 0, Math.max(0.65, point.radius * 0.25), 0, TAU);
            sharedWishContext.fill();
          }
        }
        sharedWishContext.restore();
      });
    };

    const findWishAt = (clientX: number, clientY: number) => {
      if (!sharedWishPoints.length || sceneScale <= 0) return null;
      const bounds = canvas.getBoundingClientRect();
      const x = (clientX - bounds.left - sceneOffsetX) / sceneScale;
      const y = (clientY - bounds.top - sceneOffsetY) / sceneScale;
      const cellX = Math.floor(x / WISH_HIT_CELL);
      const cellY = Math.floor(y / WISH_HIT_CELL);
      const minimumScreenHitRadius = window.matchMedia("(pointer: coarse)").matches ? 14 : 8;
      const minimumDesignHitRadius = minimumScreenHitRadius / sceneScale;
      const probeCells = Math.max(
        1,
        Math.ceil(
          Math.max(minimumDesignHitRadius, maximumSharedWishRadius * 1.5) /
            WISH_HIT_CELL,
        ),
      );
      let nearest: SharedWishPoint | null = null;
      let nearestScore = Number.POSITIVE_INFINITY;
      for (let offsetY = -probeCells; offsetY <= probeCells; offsetY += 1) {
        for (let offsetX = -probeCells; offsetX <= probeCells; offsetX += 1) {
          const bin = sharedWishBins.get(`${cellX + offsetX}:${cellY + offsetY}`) ?? [];
          for (const point of bin) {
            const distance = Math.hypot(point.x - x, point.y - y);
            const hitRadius = Math.max(minimumDesignHitRadius, point.radius * 1.5);
            const score = distance / hitRadius;
            if (score <= 1 && score < nearestScore) {
              nearest = point;
              nearestScore = score;
            }
          }
        }
      }
      return nearest;
    };

    const createFallingPetal = (prewarm = false): FallingPetal => ({
      x: 105 + particleRandom() * 790,
      y: prewarm ? 70 + particleRandom() * 800 : 70 + particleRandom() * 230,
      velocityX: -7 + particleRandom() * 18,
      velocityY: 24 + particleRandom() * 34,
      size: 2.2 + particleRandom() * 4.1,
      rotation: particleRandom() * TAU,
      spin: (-1 + particleRandom() * 2) * 1.8,
      phase: particleRandom() * TAU,
      alpha: 0.38 + particleRandom() * 0.58,
      age: prewarm ? particleRandom() * 8 : 0,
      life: 12 + particleRandom() * 11,
      layer: Math.floor(particleRandom() * 3) as 0 | 1 | 2,
    });

    for (let index = 0; index < 34; index += 1) {
      fallingPetals.push(createFallingPetal(true));
    }

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const nextWidth = Math.max(1, bounds.width);
      const nextHeight = Math.max(1, bounds.height);
      const nextRatio = Math.min(
        window.devicePixelRatio || 1,
        nextWidth < 700 ? 1.75 : 2,
      );
      if (
        nextWidth === cssWidth &&
        nextHeight === cssHeight &&
        nextRatio === pixelRatio
      ) {
        return false;
      }
      cssWidth = nextWidth;
      cssHeight = nextHeight;
      pixelRatio = nextRatio;
      canvas.width = Math.max(1, Math.round(cssWidth * pixelRatio));
      canvas.height = Math.max(1, Math.round(cssHeight * pixelRatio));
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      return true;
    };

    const updateSceneTransform = () => {
      const isPortrait = cssWidth / cssHeight < 0.78;
      sceneScale = isPortrait
        ? Math.max(
            (cssWidth / DESIGN_WIDTH) * 1.7,
            (cssHeight / DESIGN_HEIGHT) * 0.68,
          )
        : Math.min(cssWidth / DESIGN_WIDTH, cssHeight / DESIGN_HEIGHT);
      sceneOffsetX = (cssWidth - DESIGN_WIDTH * sceneScale) / 2;
      sceneOffsetY = cssHeight - DESIGN_HEIGHT * sceneScale;
    };

    const rebuildPendingWishPoint = () => {
      const pending = pendingWishRef.current;
      pendingWishPoint = pending
        ? (layoutSharedWishes(wishesWithPending(wishesRef.current, pending))
            .find((point) => point.id === pending.id) ?? null)
        : null;
    };

    const reportPendingWishTarget = () => {
      const pending = pendingWishRef.current;
      if (!pending) {
        if (lastReportedTarget) {
          lastReportedTarget = null;
          onPendingWishTargetRef.current?.(null);
        }
        return;
      }
      resize();
      updateSceneTransform();
      const point = pendingWishPoint;
      if (!point) return;
      const bounds = canvas.getBoundingClientRect();
      const target: WishScreenTarget = {
        id: point.id,
        x: bounds.left + sceneOffsetX + point.x * sceneScale,
        y: bounds.top + sceneOffsetY + point.y * sceneScale,
        radius: point.radius * sceneScale,
      };
      if (
        lastReportedTarget?.id === target.id &&
        Math.abs(lastReportedTarget.x - target.x) < 0.1 &&
        Math.abs(lastReportedTarget.y - target.y) < 0.1 &&
        Math.abs(lastReportedTarget.radius - target.radius) < 0.1
      ) return;
      lastReportedTarget = target;
      onPendingWishTargetRef.current?.(target);
    };

    const retargetPendingEffects = () => {
      const pending = pendingWishRef.current;
      if (!pending) return;
      const point = pendingWishPoint;
      if (!point) return;
      burstWaves.forEach((wave) => {
        if (wave.wishId !== pending.id) return;
        wave.focus.x = point.x;
        wave.focus.y = point.y;
        wave.petals.forEach((petal) => { petal.target = wave.focus; });
      });
      settledBlooms.forEach((bloom) => {
        if (bloom.wishId !== pending.id) return;
        bloom.x = point.x;
        bloom.y = point.y;
        bloom.radius = point.radius;
        bloom.tone = point.tone;
      });
    };

    const beginScene = () => {
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, cssWidth, cssHeight);
      updateSceneTransform();
      context.save();
      context.translate(sceneOffsetX, sceneOffsetY);
      context.scale(sceneScale, sceneScale);
    };

    const drawGroundMist = (time: number) => {
      context.save();
      context.globalCompositeOperation = "screen";
      const pulse = reducedMotion ? 0 : Math.sin(time * 0.0007) * 0.025;
      const mist = context.createRadialGradient(520, 846, 16, 520, 846, 330);
      mist.addColorStop(0, `rgba(255, 218, 229, ${0.15 + awakenLevel * 0.08 + pulse})`);
      mist.addColorStop(0.48, "rgba(234, 164, 199, 0.065)");
      mist.addColorStop(1, "rgba(208, 126, 177, 0)");
      context.fillStyle = mist;
      context.scale(1, 0.32);
      context.beginPath();
      context.arc(520, 2640, 330, 0, TAU);
      context.fill();
      context.restore();
    };

    const drawCanopyGlow = (time: number) => {
      const pulse = reducedMotion ? 0 : (Math.sin(time * 0.00125) + 1) * 0.5;
      context.save();
      context.globalCompositeOperation = "screen";
      context.translate(505, 365);
      context.scale(1.18, 0.7);
      const glow = context.createRadialGradient(0, 0, 30, 0, 0, 350);
      glow.addColorStop(
        0,
        `rgba(255, 178, 208, ${0.1 + awakenLevel * 0.17 + pulse * 0.025})`,
      );
      glow.addColorStop(0.45, `rgba(246, 116, 173, ${0.055 + awakenLevel * 0.1})`);
      glow.addColorStop(1, "rgba(225, 76, 146, 0)");
      context.fillStyle = glow;
      context.beginPath();
      context.arc(0, 0, 350, 0, TAU);
      context.fill();
      context.restore();
    };

    const drawBranchesForLayer = (
      layer: 0 | 1 | 2,
      time: number,
      motion: number,
    ) => {
      const branchGradient = context.createLinearGradient(120, 0, 850, 0);
      branchGradient.addColorStop(0, layer === 0 ? "#211523" : "#2b1829");
      branchGradient.addColorStop(0.42, layer === 0 ? "#5b3445" : "#754456");
      branchGradient.addColorStop(0.58, layer === 2 ? "#b8787b" : "#956069");
      branchGradient.addColorStop(1, "#351d33");

      branches.forEach((branch) => {
        if (branch.layer !== layer) return;
        context.save();
        context.globalAlpha = layer === 0 ? 0.68 : layer === 1 ? 0.9 : 1;
        context.lineCap = "round";
        context.lineJoin = "round";

        traceQuadratic(context, branch, time, motion);
        context.strokeStyle = "rgba(17, 9, 22, 0.55)";
        context.lineWidth = branch.width + Math.max(2.5, branch.width * 0.25);
        context.stroke();

        traceQuadratic(context, branch, time, motion);
        context.strokeStyle = branchGradient;
        context.lineWidth = branch.width;
        context.stroke();

        if (branch.width > 3.2) {
          traceQuadratic(context, branch, time, motion);
          context.strokeStyle = `rgba(241, 172, 175, ${0.08 + layer * 0.025})`;
          context.lineWidth = Math.max(0.7, branch.width * 0.12);
          context.stroke();
        }
        context.restore();
      });
    };

    const drawTrunk = (time: number, motion: number) => {
      const point = (x: number, y: number) =>
        displacedPoint({ x, y }, time, motion);
      const trunkGradient = context.createLinearGradient(430, 0, 645, 0);
      trunkGradient.addColorStop(0, "#1b1020");
      trunkGradient.addColorStop(0.24, "#4b293c");
      trunkGradient.addColorStop(0.48, "#9e626b");
      trunkGradient.addColorStop(0.62, "#6b3a4e");
      trunkGradient.addColorStop(1, "#241528");

      context.save();
      context.fillStyle = trunkGradient;
      context.shadowColor = "rgba(10, 5, 16, 0.52)";
      context.shadowBlur = 20;
      context.shadowOffsetX = 12;
      context.shadowOffsetY = 9;

      const roots = [
        [492, 812, 431, 861, 272, 891, 462, 897],
        [545, 819, 585, 858, 759, 888, 617, 899],
        [511, 832, 495, 873, 390, 899, 548, 899],
      ];
      roots.forEach(([x1, y1, cx1, cy1, cx2, cy2, x2, y2]) => {
        const start = point(x1, y1);
        const controlOne = point(cx1, cy1);
        const controlTwo = point(cx2, cy2);
        const end = point(x2, y2);
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.bezierCurveTo(
          controlOne.x,
          controlOne.y,
          controlTwo.x,
          controlTwo.y,
          end.x,
          end.y,
        );
        context.lineTo(start.x + 48, start.y + 10);
        context.closePath();
        context.fill();
      });

      const start = point(438, 900);
      const leftOne = point(468, 785);
      const leftTwo = point(492, 635);
      const leftTop = point(521, 405);
      const rightTop = point(550, 418);
      const rightTwo = point(565, 610);
      const rightOne = point(602, 778);
      const end = point(646, 900);
      context.beginPath();
      context.moveTo(start.x, start.y);
      context.bezierCurveTo(leftOne.x, leftOne.y, leftTwo.x, leftTwo.y, leftTop.x, leftTop.y);
      context.bezierCurveTo(rightTop.x, rightTop.y, rightTwo.x, rightTwo.y, rightOne.x, rightOne.y);
      context.bezierCurveTo(rightOne.x + 10, rightOne.y + 45, end.x - 12, end.y - 12, end.x, end.y);
      context.closePath();
      context.fill();
      context.restore();

      context.save();
      context.lineCap = "round";
      const barkLines = [
        [491, 842, 527, 682, 514, 515],
        [549, 826, 527, 706, 548, 566],
        [587, 873, 562, 753, 571, 664],
      ];
      barkLines.forEach(([x1, y1, cx, cy, x2, y2], index) => {
        const a = point(x1, y1);
        const b = point(cx, cy);
        const c = point(x2, y2);
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.quadraticCurveTo(b.x, b.y, c.x, c.y);
        context.strokeStyle =
          index === 0 ? "rgba(244, 172, 171, 0.2)" : "rgba(26, 13, 30, 0.28)";
        context.lineWidth = index === 0 ? 6 : 8;
        context.stroke();
      });
      context.restore();
    };

    const drawBlossomsForLayer = (
      layer: 0 | 1 | 2,
      time: number,
      motion: number,
    ) => {
      const revealCeiling = 0.62 + awakenLevel * 0.38;
      blossoms.forEach((blossom) => {
        if (blossom.layer !== layer) return;
        const revealAlpha = clamp((revealCeiling - blossom.reveal) * 7.5);
        if (revealAlpha <= 0) return;
        const position = displacedPoint(blossom, time, motion);
        const breathing = reducedMotion
          ? 1
          : 0.94 + Math.sin(time * 0.0016 + blossom.phase) * 0.08;
        const depthScale = layer === 0 ? 0.78 : layer === 1 ? 0.94 : 1.08;
        const diameter = blossom.size * 4.7 * breathing * depthScale;
        context.save();
        context.globalAlpha =
          revealAlpha * (layer === 0 ? 0.62 : 0.82 + awakenLevel * 0.18);
        context.translate(position.x, position.y);
        context.rotate(
          blossom.phase * 0.17 +
            (reducedMotion ? 0 : Math.sin(time * 0.00052 + blossom.phase) * 0.08),
        );
        context.drawImage(
          blossomSprites[blossom.tone],
          -diameter / 2,
          -diameter / 2,
          diameter,
          diameter,
        );
        context.restore();
      });
    };

    const drawMotes = (time: number) => {
      context.save();
      context.globalCompositeOperation = "screen";
      motes.forEach((mote) => {
        const twinkle = reducedMotion
          ? 0.35
          : (Math.sin(time * 0.0017 + mote.phase) + 1) * 0.5;
        const alpha = (0.05 + awakenLevel * 0.34) * twinkle;
        if (alpha < 0.02) return;
        context.fillStyle = `rgba(255, 225, 234, ${alpha})`;
        context.beginPath();
        context.arc(mote.x, mote.y, mote.size * (0.7 + twinkle * 0.7), 0, TAU);
        context.fill();
      });
      context.restore();
    };

    const drawFallingPetals = (time: number, layer: 0 | 1 | 2) => {
      fallingPetals.forEach((petal) => {
        if (petal.layer !== layer) return;
        const flutter = reducedMotion
          ? 0
          : Math.sin(time * 0.0022 + petal.phase) * petal.size * 0.8;
        drawPetalShape(
          context,
          petal.x + flutter,
          petal.y,
          petal.size * (layer === 0 ? 0.72 : layer === 2 ? 1.18 : 1),
          petal.rotation,
          petal.alpha * (layer === 0 ? 0.42 : 0.74),
          layer,
        );
      });
    };

    const drawSettledBlooms = (time: number) => {
      for (let index = settledBlooms.length - 1; index >= 0; index -= 1) {
        const bloom = settledBlooms[index];
        if (time >= bloom.expiresAt) {
          settledBlooms.splice(index, 1);
          continue;
        }
        if (time < bloom.createdAt) continue;
        const growth = reducedMotion
          ? 1
          : easeOutCubic(clamp((time - bloom.createdAt) / 720));
        const fade = 1 - clamp((time - (bloom.expiresAt - 850)) / 850);
        const position = bloom;
        const pulse = reducedMotion
          ? 1
          : 1 + Math.sin(time * 0.0015 + bloom.phase) * 0.06;
        const diameter = bloom.radius * 3 * growth * pulse;
        const haloRadius = Math.max(12, bloom.radius * 4.8) * growth;
        context.save();
        context.globalCompositeOperation = "screen";
        context.globalAlpha = fade;
        const halo = context.createRadialGradient(
          position.x,
          position.y,
          2,
          position.x,
          position.y,
          haloRadius,
        );
        halo.addColorStop(0, `rgba(255, 235, 239, ${0.5 * growth})`);
        halo.addColorStop(0.34, `rgba(255, 111, 166, ${0.28 * growth})`);
        halo.addColorStop(1, "rgba(238, 74, 142, 0)");
        context.fillStyle = halo;
        context.beginPath();
        context.arc(position.x, position.y, haloRadius, 0, TAU);
        context.fill();
        context.restore();
        context.save();
        context.globalAlpha = growth * fade;
        context.translate(position.x, position.y);
        context.rotate(bloom.phase * 0.16);
        context.drawImage(
          blossomSprites[bloom.tone],
          -diameter / 2,
          -diameter / 2,
          diameter,
          diameter,
        );
        context.restore();
      }
    };

    const drawSharedWishLayer = () => {
      if (!sharedWishPoints.length) return;
      context.save();
      context.globalAlpha = 0.9;
      context.drawImage(sharedWishLayer, 0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
      if (hoveredWishPoint) {
        const hovered = hoveredWishPoint;
        context.globalCompositeOperation = "screen";
        const haloRadius = Math.max(18, hovered.radius * 2.8);
        const halo = context.createRadialGradient(
          hovered.x,
          hovered.y,
          1,
          hovered.x,
          hovered.y,
          haloRadius,
        );
        halo.addColorStop(0, "rgba(255, 248, 236, .92)");
        halo.addColorStop(0.32, "rgba(255, 137, 178, .55)");
        halo.addColorStop(1, "rgba(244, 76, 145, 0)");
        context.fillStyle = halo;
        context.beginPath();
        context.arc(hovered.x, hovered.y, haloRadius, 0, TAU);
        context.fill();
      }
      context.restore();
    };

    const drawBurstWaves = (time: number) => {
      context.save();
      context.globalCompositeOperation = "screen";
      burstWaves.forEach((wave) => {
        const progress = clamp((time - wave.startedAt) / WISH_ARRIVAL_MS);
        if (progress <= 0 || progress >= 1) return;

        if (progress < 0.34) {
          const spread = easeOutCubic(progress / 0.34);
          const ring = context.createRadialGradient(
            wave.origin.x,
            wave.origin.y,
            4,
            wave.origin.x,
            wave.origin.y,
            245 * spread,
          );
          ring.addColorStop(0, `rgba(255, 243, 241, ${0.18 * (1 - spread)})`);
          ring.addColorStop(0.46, "rgba(255, 129, 178, 0.08)");
          ring.addColorStop(1, "rgba(244, 86, 154, 0)");
          context.fillStyle = ring;
          context.beginPath();
          context.arc(wave.origin.x, wave.origin.y, 245 * spread, 0, TAU);
          context.fill();
        }

        wave.petals.forEach((petal) => {
          const outer = {
            x: wave.origin.x + Math.cos(petal.angle) * petal.distance,
            y: wave.origin.y + Math.sin(petal.angle) * petal.distance * 0.7,
          };
          let x: number;
          let y: number;
          let localProgress: number;
          if (progress < 0.34) {
            localProgress = easeOutCubic(progress / 0.34);
            x = wave.origin.x + (outer.x - wave.origin.x) * localProgress;
            y = wave.origin.y + (outer.y - wave.origin.y) * localProgress;
          } else {
            localProgress = easeInOutCubic((progress - 0.34) / 0.66);
            const inverse = 1 - localProgress;
            const control = {
              x: (outer.x + petal.target.x) / 2 + Math.sin(petal.phase) * petal.arc,
              y: Math.min(outer.y, petal.target.y) - petal.arc,
            };
            x =
              inverse * inverse * outer.x +
              2 * inverse * localProgress * control.x +
              localProgress * localProgress * petal.target.x;
            y =
              inverse * inverse * outer.y +
              2 * inverse * localProgress * control.y +
              localProgress * localProgress * petal.target.y;
          }
          const alpha =
            Math.sin(clamp(progress) * Math.PI) *
            (progress > 0.88 ? (1 - progress) / 0.12 : 1);
          drawPetalShape(
            context,
            x,
            y,
            petal.size * (0.8 + Math.sin(progress * Math.PI) * 0.45),
            petal.phase + progress * petal.spin,
            clamp(alpha, 0, 0.95),
            petal.tone,
          );
        });
      });
      context.restore();
    };

    const updateParticles = (time: number, deltaSeconds: number) => {
      const targetAwaken = awakenedRef.current ? 1 : 0;
      awakenLevel +=
        (targetAwaken - awakenLevel) * Math.min(1, deltaSeconds * 2.4);
      const rate = 4.8 + awakenLevel * 8.5;
      spawnBudget += rate * deltaSeconds;
      const maximum =
        cssWidth < 700
          ? Math.round(38 + awakenLevel * 28)
          : Math.round(62 + awakenLevel * 70);
      while (spawnBudget >= 1 && fallingPetals.length < maximum) {
        fallingPetals.push(createFallingPetal());
        spawnBudget -= 1;
      }

      for (let index = fallingPetals.length - 1; index >= 0; index -= 1) {
        const petal = fallingPetals[index];
        petal.age += deltaSeconds;
        petal.x +=
          (petal.velocityX + Math.sin(time * 0.0011 + petal.phase) * 17) *
          deltaSeconds;
        petal.y += petal.velocityY * deltaSeconds;
        petal.rotation += petal.spin * deltaSeconds;
        if (petal.y > 940 || petal.x < -80 || petal.x > 1080 || petal.age > petal.life) {
          fallingPetals.splice(index, 1);
        }
      }

      for (let index = burstWaves.length - 1; index >= 0; index -= 1) {
        if (time - burstWaves[index].startedAt > WISH_ARRIVAL_MS + 200) {
          burstWaves.splice(index, 1);
        }
      }
    };

    const draw = (time: number) => {
      const didResize = resize();
      if (cssWidth <= 1 || cssHeight <= 1) return;
      if (didResize) reportPendingWishTarget();
      beginScene();
      const motion = reducedMotion ? 0 : 1;
      drawGroundMist(time);
      drawCanopyGlow(time);
      drawFallingPetals(time, 0);
      drawBranchesForLayer(0, time, motion);
      drawBlossomsForLayer(0, time, motion);
      drawTrunk(time, motion);
      drawBranchesForLayer(1, time, motion);
      drawBranchesForLayer(2, time, motion);
      drawBlossomsForLayer(1, time, motion);
      drawBlossomsForLayer(2, time, motion);
      drawSettledBlooms(time);
      drawSharedWishLayer();
      drawMotes(time);
      drawFallingPetals(time, 1);
      drawFallingPetals(time, 2);
      drawBurstWaves(time);

      if (reducedBurstAccent > 0) {
        context.save();
        context.globalCompositeOperation = "screen";
        context.fillStyle = `rgba(255, 202, 220, ${0.05 * reducedBurstAccent})`;
        context.beginPath();
        context.arc(510, 355, 310, 0, TAU);
        context.fill();
        context.restore();
      }
      context.restore();
    };

    const animate = (time: number) => {
      const deltaSeconds = Math.min(0.05, Math.max(0, (time - lastFrame) / 1000));
      lastFrame = time;
      updateParticles(time, deltaSeconds);
      draw(time);
      frameId = window.requestAnimationFrame(animate);
    };

    const startAnimation = () => {
      if (reducedMotion || frameId) return;
      lastFrame = performance.now();
      frameId = window.requestAnimationFrame(animate);
    };

    const stopAnimation = () => {
      if (!frameId) return;
      window.cancelAnimationFrame(frameId);
      frameId = 0;
    };

    const triggerBurst = () => {
      const now = performance.now();
      const pendingPoint = pendingWishPoint;
      const focusCandidates = pendingPoint ? [] : blossoms.filter(
        (blossom) =>
          blossom.layer > 0 &&
          blossom.x > 355 &&
          blossom.x < 705 &&
          blossom.y > 170 &&
          blossom.y < 480,
      );
      const fallbackFocus = focusCandidates[
        Math.floor(particleRandom() * focusCandidates.length)
      ];
      const focusSource = pendingPoint ?? {
        x: fallbackFocus?.x ?? 535,
        y: fallbackFocus?.y ?? 300,
        radius: 10,
        tone: fallbackFocus?.tone ?? 1,
      };
      const focus = { x: focusSource.x, y: focusSource.y };
      settledBlooms.push({
        ...focus,
        createdAt: now + WISH_ARRIVAL_MS,
        expiresAt: now + WISH_ARRIVAL_MS + 1600,
        wishId: pendingWishRef.current?.id ?? null,
        phase: particleRandom() * TAU,
        radius: focusSource.radius,
        tone: focusSource.tone,
      });
      if (settledBlooms.length > 12) settledBlooms.shift();

      if (reducedMotion) {
        reducedBurstAccent = Math.min(3, reducedBurstAccent + 1);
        awakenLevel = awakenedRef.current ? 1 : awakenLevel;
        draw(now);
        return;
      }

      const origin = { x: 505, y: 665 };
      const petals: BurstPetal[] = [];
      const count = 68;
      for (let index = 0; index < count; index += 1) {
        petals.push({
          angle: (index / count) * TAU + (particleRandom() - 0.5) * 0.22,
          distance: 125 + particleRandom() * 245,
          target: focus,
          size: 3.2 + particleRandom() * 4.8,
          spin: (-3 + particleRandom() * 6) * TAU,
          phase: particleRandom() * TAU,
          arc: 55 + particleRandom() * 135,
          tone: Math.floor(particleRandom() * 4),
        });
      }
      burstWaves.push({
        startedAt: now,
        wishId: pendingWishRef.current?.id ?? null,
        origin,
        focus,
        petals,
      });
      startAnimation();
    };

    const repaint = () => {
      if (reducedMotion) {
        awakenLevel = awakenedRef.current ? 1 : 0;
        while (fallingPetals.length < (awakenedRef.current ? 52 : 34)) {
          fallingPetals.push(createFallingPetal(true));
        }
        draw(performance.now());
      }
    };

    const updateWishes = () => {
      rebuildSharedWishes();
      rebuildPendingWishPoint();
      retargetPendingEffects();
      reportPendingWishTarget();
      if (reducedMotion) draw(performance.now());
    };

    const updatePendingWish = () => {
      rebuildPendingWishPoint();
      retargetPendingEffects();
      reportPendingWishTarget();
      if (reducedMotion) draw(performance.now());
    };

    rebuildSharedWishes();
    rebuildPendingWishPoint();
    controllerRef.current = {
      repaint,
      triggerBurst,
      updatePendingWish,
      updateWishes,
    };
    sceneMountedRef.current = true;

    const onMotionPreferenceChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      if (reducedMotion) {
        stopAnimation();
        awakenLevel = awakenedRef.current ? 1 : 0;
        draw(performance.now());
      } else {
        startAnimation();
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopAnimation();
      } else if (reducedMotion) {
        draw(performance.now());
      } else {
        startAnimation();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const match = findWishAt(event.clientX, event.clientY);
      const nextHoveredId = match?.id ?? null;
      canvas.style.cursor = nextHoveredId ? "pointer" : "default";
      if (nextHoveredId === hoveredWishId) return;
      hoveredWishId = nextHoveredId;
      hoveredWishPoint = match;
      if (reducedMotion) draw(performance.now());
    };

    const onPointerLeave = () => {
      canvas.style.cursor = "default";
      if (!hoveredWishId) return;
      hoveredWishId = null;
      hoveredWishPoint = null;
      if (reducedMotion) draw(performance.now());
    };

    const onCanvasClick = (event: MouseEvent) => {
      const match = findWishAt(event.clientX, event.clientY);
      if (match) onWishSelectRef.current?.(match.id, canvas);
    };

    const resizeObserver = new ResizeObserver(() => {
      resize();
      reportPendingWishTarget();
      if (reducedMotion) draw(performance.now());
    });
    const onViewportChange = () => reportPendingWishTarget();
    resizeObserver.observe(canvas);
    motionQuery.addEventListener("change", onMotionPreferenceChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    window.visualViewport?.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("scroll", onViewportChange);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("click", onCanvasClick);
    resize();
    reportPendingWishTarget();
    if (reducedMotion) draw(performance.now());
    else startAnimation();

    return () => {
      sceneMountedRef.current = false;
      controllerRef.current = null;
      stopAnimation();
      resizeObserver.disconnect();
      motionQuery.removeEventListener("change", onMotionPreferenceChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("scroll", onViewportChange);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("click", onCanvasClick);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="peach-tree-canvas"
      role="img"
      aria-label={`共享心愿桃树，当前树冠呈现最新 ${wishes.length} 朵花，全库共 ${totalWishes} 条心愿。可使用万愿花册搜索全部心愿。`}
      tabIndex={-1}
      style={{
        display: "block",
        width: "100%",
        height: "100%",
        pointerEvents: wishes.length ? "auto" : "none",
      }}
    />
  );
}
