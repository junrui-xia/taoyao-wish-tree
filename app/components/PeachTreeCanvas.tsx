"use client";

import { useEffect, useRef } from "react";

import TreeWishManager, {
  type TreeWishEvent,
  type TreeWishPlacement,
  type WishKind,
} from "../lib/tree-wish-manager";

export type { WishKind } from "../lib/tree-wish-manager";

export interface PeachTreeCanvasProps {
  awakened: boolean;
  burstToken: number;
  wishes: readonly WishCanvasItem[];
  cinematicBackdrop?: boolean;
  animateWishUpdates?: boolean;
  externalWishOpenTransition?: boolean;
  pendingWish?: WishCanvasItem | null;
  previewWish?: WishCanvasItem | null;
  totalWishes?: number;
  onWishSelect?: (
    wishId: string,
    source: HTMLCanvasElement,
    target: WishScreenTarget,
  ) => void;
  onPendingWishTarget?: (target: WishScreenTarget | null) => void;
  onTreeWishEvents?: (events: readonly TreeWishEvent[]) => void;
  onSceneGeometry?: (geometry: TreeSceneGeometry) => void;
}

export type WishCanvasItem = {
  id: string;
  seed?: number | string;
  kind?: WishKind;
  createdAt?: string | number;
};

export type WishScreenTarget = {
  id: string;
  x: number;
  y: number;
  radius: number;
};

export type TreeSceneGeometry = {
  left: number;
  top: number;
  scale: number;
  width: number;
  height: number;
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

type SettledBloom = SharedWishPoint & {
  createdAt: number;
  expiresAt: number;
  wishId: string | null;
};

type SelectionMorphPetal = {
  angle: number;
  distance: number;
  size: number;
  spin: number;
  phase: number;
  tone: number;
};

type SelectionMorphDust = {
  angle: number;
  distance: number;
  size: number;
  phase: number;
};

type SelectionMorph = {
  startedAt: number;
  point: SharedWishPoint;
  target: Point;
  control: Point;
  petals: SelectionMorphPetal[];
  dust: SelectionMorphDust[];
};

type SceneController = {
  repaint: () => void;
  reportGeometry: () => void;
  triggerBurst: () => void;
  updatePendingWish: () => void;
  updateWishes: () => void;
};

type SharedWishPoint = Point & {
  id: string;
  slotId: string;
  kind: WishKind;
  anchorX: number;
  anchorY: number;
  tangent: number;
  drop: number;
  radius: number;
  visualRadius: number;
  hitRadius: number;
  rotation: number;
  scale: number;
  phase: number;
  tone: number;
  swayDirection: number;
  emphasized: boolean;
};

const DESIGN_WIDTH = 1000;
const DESIGN_HEIGHT = 900;
const WISH_ARRIVAL_MS = 2800;
const TAU = Math.PI * 2;
const WISH_HIT_CELL = 18;
const WISH_SPRITE_DENSITY_LIMIT = 6000;
const WISH_SPRITE_RADIUS_FACTOR = 1.5;
const SELECTION_MORPH_MS = 820;
const GOLDEN_SELECTION_MORPH_MS = SELECTION_MORPH_MS + 500;
const MAX_CANVAS_BACKING_PIXELS = 4_000_000;
const WISH_KIND_COUNT = 4;

const WISH_VISUAL_SOURCES: Record<WishKind, string> = {
  blossom: "/visuals/taoyao-wish-blossom.webp",
  golden: "/visuals/taoyao-wish-golden.png",
  "red-knot": "/visuals/taoyao-wish-red-knot.png",
  lantern: "/visuals/taoyao-wish-lantern.png",
};

type WishVisualSprites = Partial<Record<WishKind, CanvasImageSource>>;

const wishVisualPromises = new Map<
  WishKind,
  Promise<CanvasImageSource | null>
>();

function loadWishVisual(kind: WishKind) {
  const cached = wishVisualPromises.get(kind);
  if (cached) return cached;
  const promise = typeof Image === "undefined"
    ? Promise.resolve(null)
    : new Promise<CanvasImageSource | null>((resolve) => {
      const image = new Image();
      image.decoding = "async";
      image.fetchPriority = "low";
      image.onload = () => {
        if (typeof createImageBitmap !== "function") {
          resolve(image);
          return;
        }
        createImageBitmap(image).then(resolve).catch(() => resolve(image));
      };
      image.onerror = () => resolve(null);
      image.src = WISH_VISUAL_SOURCES[kind];
    });
  wishVisualPromises.set(kind, promise);
  return promise;
}

function hashText(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function normalizeWishKind(kind: WishCanvasItem["kind"]): WishKind {
  return kind === "golden" || kind === "red-knot" || kind === "lantern"
    ? kind
    : "blossom";
}

function layoutSharedWishes(placements: readonly TreeWishPlacement[]) {
  return placements.map((placement): SharedWishPoint => {
    const wish = placement.wish;
    const source = `${wish.seed ?? ""}:${wish.id}`;
    const kind = placement.kind;
    const visualHash = hashText(`${source}:${kind}:visual`);
    const slot = placement.slot;
    const scale = 0.94 + (((visualHash >>> 16) & 0xff) / 0xff) * 0.12;
    const baseRadius = kind === "golden"
      ? 21
      : kind === "blossom"
        ? 17
        : kind === "red-knot"
          ? 12.5
          : 14;
    const radius = baseRadius / WISH_SPRITE_RADIUS_FACTOR;
    const visualRadius = baseRadius * scale;
    const drop = kind === "red-knot"
      ? visualRadius * 1.15
      : kind === "lantern"
        ? visualRadius * 0.92
        : 0;
    const anchorX = slot.x;
    const anchorY = slot.y;
    return {
      id: wish.id,
      slotId: slot.id,
      kind,
      anchorX,
      anchorY,
      tangent: 0,
      drop,
      x: anchorX,
      y: anchorY + drop,
      radius,
      visualRadius,
      hitRadius: Math.max(slot.collisionRadius, visualRadius),
      rotation: kind === "red-knot" || kind === "lantern"
        ? ((((visualHash >>> 2) & 0x3ff) / 0x3ff) - 0.5) * 0.09
        : ((((visualHash >>> 2) & 0x3ff) / 0x3ff) - 0.5) * (Math.PI / 7.5),
      scale,
      phase: (((visualHash >>> 22) & 0x3ff) / 0x3ff) * TAU,
      tone: visualHash % 4,
      swayDirection: visualHash & 1 ? 1 : -1,
      emphasized: true,
    };
  });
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

function createWishBlossomFallbackSprites() {
  const palettes = [
    ["#fffaf3", "#ffd6df", "#ef7da7", "#8e2d5b"],
    ["#fff8ed", "#ffcbd9", "#e96f9d", "#8b2859"],
    ["#fff5f7", "#f9bdd0", "#d95b91", "#77224e"],
    ["#fffbed", "#ffdae4", "#f993b4", "#a93765"],
  ];

  return palettes.map((palette, paletteIndex) => {
    const sprite = document.createElement("canvas");
    sprite.width = 160;
    sprite.height = 160;
    const spriteContext = sprite.getContext("2d");
    if (!spriteContext) return sprite;

    spriteContext.translate(80, 80);
    const aura = spriteContext.createRadialGradient(0, 0, 4, 0, 0, 74);
    aura.addColorStop(0, `${palette[1]}70`);
    aura.addColorStop(0.44, `${palette[2]}25`);
    aura.addColorStop(1, `${palette[2]}00`);
    spriteContext.fillStyle = aura;
    spriteContext.beginPath();
    spriteContext.arc(0, 0, 74, 0, TAU);
    spriteContext.fill();

    const drawPetalRing = (count: number, length: number, width: number, offset: number) => {
      for (let petal = 0; petal < count; petal += 1) {
        spriteContext.save();
        spriteContext.rotate((petal / count) * TAU + offset);
        const gradient = spriteContext.createRadialGradient(0, -9, 2, 0, -length * 0.58, length);
        gradient.addColorStop(0, palette[0]);
        gradient.addColorStop(0.35, palette[1]);
        gradient.addColorStop(0.78, palette[2]);
        gradient.addColorStop(1, palette[3]);
        spriteContext.fillStyle = gradient;
        spriteContext.beginPath();
        spriteContext.moveTo(0, -3);
        spriteContext.bezierCurveTo(width, -length * 0.34, width * 0.82, -length * 0.82, 0, -length);
        spriteContext.bezierCurveTo(-width * 0.82, -length * 0.82, -width, -length * 0.34, 0, -3);
        spriteContext.fill();
        spriteContext.strokeStyle = "rgba(255, 249, 242, .38)";
        spriteContext.lineWidth = 1;
        spriteContext.beginPath();
        spriteContext.moveTo(0, -8);
        spriteContext.quadraticCurveTo(2, -length * 0.48, 0, -length * 0.82);
        spriteContext.stroke();
        spriteContext.restore();
      }
    };

    drawPetalRing(7, 49, 18, paletteIndex * 0.09);
    drawPetalRing(5, 38, 15, paletteIndex * -0.07 + 0.28);

    spriteContext.strokeStyle = "rgba(255, 219, 146, .82)";
    spriteContext.fillStyle = "#fff0b8";
    spriteContext.lineWidth = 0.8;
    for (let stamen = 0; stamen < 14; stamen += 1) {
      const angle = (stamen / 14) * TAU + paletteIndex * 0.11;
      const length = 13 + (stamen % 3) * 2.2;
      const x = Math.cos(angle) * length;
      const y = Math.sin(angle) * length;
      spriteContext.beginPath();
      spriteContext.moveTo(0, 0);
      spriteContext.lineTo(x, y);
      spriteContext.stroke();
      spriteContext.beginPath();
      spriteContext.arc(x, y, 1.4, 0, TAU);
      spriteContext.fill();
    }

    const center = spriteContext.createRadialGradient(-2, -3, 1, 0, 0, 13);
    center.addColorStop(0, "#fffbe9");
    center.addColorStop(0.3, "#ffd87d");
    center.addColorStop(0.72, "#e78689");
    center.addColorStop(1, palette[3]);
    spriteContext.fillStyle = center;
    spriteContext.beginPath();
    spriteContext.arc(0, 0, 12, 0, TAU);
    spriteContext.fill();
    return sprite;
  });
}

function drawWishBlossomSprite(
  context: CanvasRenderingContext2D,
  sprite: CanvasImageSource,
  point: Point,
  visualRadius: number,
  rotation: number,
  alpha = 1,
) {
  const diameter = visualRadius * 2;
  if (diameter <= 0 || alpha <= 0) return;
  context.save();
  context.globalAlpha *= alpha;
  context.translate(point.x, point.y);
  context.rotate(rotation);
  context.drawImage(sprite, -visualRadius, -visualRadius, diameter, diameter);
  context.restore();
}

function drawGoldenVeins(
  context: CanvasRenderingContext2D,
  point: Point,
  visualRadius: number,
  rotation: number,
  alpha: number,
) {
  context.save();
  context.translate(point.x, point.y);
  context.rotate(rotation);
  context.globalAlpha *= alpha;
  context.globalCompositeOperation = "screen";
  context.strokeStyle = "rgba(255, 220, 128, .78)";
  context.lineWidth = Math.max(0.45, visualRadius * 0.055);
  for (let vein = 0; vein < 5; vein += 1) {
    context.save();
    context.rotate((vein / 5) * TAU);
    context.beginPath();
    context.moveTo(0, -visualRadius * 0.08);
    context.quadraticCurveTo(
      visualRadius * 0.16,
      -visualRadius * 0.48,
      0,
      -visualRadius * 0.84,
    );
    context.stroke();
    context.restore();
  }
  context.strokeStyle = "rgba(255, 239, 177, .52)";
  context.beginPath();
  context.arc(0, 0, visualRadius * 0.91, -0.42, 1.02);
  context.stroke();
  context.restore();
}

function drawRedKnotFallback(
  context: CanvasRenderingContext2D,
  centerY: number,
  visualRadius: number,
) {
  const rope = context.createLinearGradient(0, 0, 0, centerY + visualRadius * 1.8);
  rope.addColorStop(0, "#ffb07e");
  rope.addColorStop(0.2, "#b52f40");
  rope.addColorStop(0.76, "#8a1f35");
  rope.addColorStop(1, "#f0a45d");
  context.strokeStyle = rope;
  context.lineWidth = Math.max(1, visualRadius * 0.16);
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(0, 0);
  context.quadraticCurveTo(-visualRadius * 0.16, centerY * 0.44, 0, centerY - visualRadius * 0.7);
  context.stroke();

  context.save();
  context.translate(0, centerY - visualRadius * 0.58);
  context.rotate(Math.PI / 4);
  context.fillStyle = "#b72f44";
  context.strokeStyle = "rgba(255, 193, 118, .72)";
  context.lineWidth = Math.max(0.55, visualRadius * 0.055);
  context.fillRect(-visualRadius * 0.34, -visualRadius * 0.34, visualRadius * 0.68, visualRadius * 0.68);
  context.strokeRect(-visualRadius * 0.34, -visualRadius * 0.34, visualRadius * 0.68, visualRadius * 0.68);
  context.restore();

  context.save();
  context.translate(0, centerY + visualRadius * 0.04);
  context.strokeStyle = "rgba(248, 245, 224, .94)";
  context.lineWidth = Math.max(1.2, visualRadius * 0.16);
  context.shadowColor = "rgba(255, 239, 205, .46)";
  context.shadowBlur = visualRadius * 0.42;
  context.beginPath();
  context.arc(0, 0, visualRadius * 0.43, 0, TAU);
  context.stroke();
  context.shadowBlur = 0;
  context.strokeStyle = "rgba(204, 162, 114, .58)";
  context.lineWidth = Math.max(0.4, visualRadius * 0.045);
  context.beginPath();
  context.arc(0, 0, visualRadius * 0.31, 0, TAU);
  context.stroke();
  context.restore();

  context.strokeStyle = rope;
  context.lineWidth = Math.max(0.55, visualRadius * 0.075);
  for (let tassel = -3; tassel <= 3; tassel += 1) {
    const x = tassel * visualRadius * 0.12;
    context.beginPath();
    context.moveTo(x * 0.4, centerY + visualRadius * 0.48);
    context.quadraticCurveTo(
      x * 1.25,
      centerY + visualRadius * 1.08,
      x,
      centerY + visualRadius * (1.45 + Math.abs(tassel) * 0.035),
    );
    context.stroke();
  }
}

function drawLanternFallback(
  context: CanvasRenderingContext2D,
  centerY: number,
  visualRadius: number,
) {
  context.strokeStyle = "rgba(215, 160, 91, .86)";
  context.lineWidth = Math.max(0.8, visualRadius * 0.09);
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(0, centerY - visualRadius * 0.78);
  context.stroke();

  const body = context.createRadialGradient(
    -visualRadius * 0.2,
    centerY - visualRadius * 0.08,
    visualRadius * 0.06,
    0,
    centerY,
    visualRadius * 1.16,
  );
  body.addColorStop(0, "rgba(255, 247, 193, .98)");
  body.addColorStop(0.34, "rgba(255, 188, 101, .92)");
  body.addColorStop(0.78, "rgba(174, 77, 57, .92)");
  body.addColorStop(1, "rgba(72, 32, 38, .96)");
  context.fillStyle = body;
  context.strokeStyle = "rgba(222, 164, 92, .9)";
  context.lineWidth = Math.max(0.65, visualRadius * 0.075);
  context.beginPath();
  context.moveTo(-visualRadius * 0.72, centerY - visualRadius * 0.62);
  context.quadraticCurveTo(-visualRadius, centerY, -visualRadius * 0.72, centerY + visualRadius * 0.62);
  context.quadraticCurveTo(0, centerY + visualRadius * 0.88, visualRadius * 0.72, centerY + visualRadius * 0.62);
  context.quadraticCurveTo(visualRadius, centerY, visualRadius * 0.72, centerY - visualRadius * 0.62);
  context.quadraticCurveTo(0, centerY - visualRadius * 0.86, -visualRadius * 0.72, centerY - visualRadius * 0.62);
  context.closePath();
  context.fill();
  context.stroke();

  context.fillStyle = "#74413c";
  context.fillRect(-visualRadius * 0.74, centerY - visualRadius * 0.78, visualRadius * 1.48, visualRadius * 0.18);
  context.fillRect(-visualRadius * 0.66, centerY + visualRadius * 0.62, visualRadius * 1.32, visualRadius * 0.18);
  context.strokeStyle = "rgba(255, 218, 139, .48)";
  for (const offset of [-0.38, 0, 0.38]) {
    context.beginPath();
    context.moveTo(visualRadius * offset, centerY - visualRadius * 0.61);
    context.lineTo(visualRadius * offset * 0.82, centerY + visualRadius * 0.61);
    context.stroke();
  }
  context.strokeStyle = "rgba(210, 128, 76, .86)";
  context.beginPath();
  context.moveTo(0, centerY + visualRadius * 0.8);
  context.lineTo(0, centerY + visualRadius * 1.35);
  context.stroke();
}

function drawWishVisual(
  context: CanvasRenderingContext2D,
  sprites: WishVisualSprites,
  fallbackSprites: HTMLCanvasElement[],
  point: SharedWishPoint,
  visualRadius = point.visualRadius,
  rotation = point.rotation,
  alpha = 1,
  sway = 0,
) {
  if (visualRadius <= 0 || alpha <= 0) return;
  if (point.kind === "blossom" || point.kind === "golden") {
    const sprite = sprites[point.kind] ?? sprites.blossom ?? fallbackSprites[point.tone];
    context.save();
    if (point.kind === "golden" && sprites.golden) context.globalCompositeOperation = "screen";
    drawWishBlossomSprite(context, sprite, point, visualRadius, rotation, alpha);
    context.restore();
    if (point.kind === "golden") {
      drawGoldenVeins(context, point, visualRadius, rotation, alpha);
    }
    return;
  }

  const scale = visualRadius / Math.max(0.001, point.visualRadius);
  const centerY = point.drop * scale;
  context.save();
  context.globalAlpha *= alpha;
  context.translate(point.anchorX, point.anchorY);
  context.rotate(rotation + sway);
  const sprite = sprites[point.kind];
  if (sprite) {
    context.globalCompositeOperation = "screen";
    const width = visualRadius * (point.kind === "red-knot" ? 2.55 : 2.7);
    const height = visualRadius * (point.kind === "red-knot" ? 4.25 : 3.45);
    context.drawImage(sprite, -width / 2, centerY - height / 2, width, height);
  } else if (point.kind === "red-knot") {
    drawRedKnotFallback(context, centerY, visualRadius);
  } else {
    drawLanternFallback(context, centerY, visualRadius);
  }
  context.restore();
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
  cinematicBackdrop = false,
  animateWishUpdates = true,
  externalWishOpenTransition = false,
  pendingWish = null,
  previewWish = null,
  totalWishes = wishes.length,
  onWishSelect,
  onPendingWishTarget,
  onTreeWishEvents,
  onSceneGeometry,
}: PeachTreeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const awakenedRef = useRef(awakened);
  const cinematicBackdropRef = useRef(cinematicBackdrop);
  const wishesRef = useRef(wishes);
  const animateWishUpdatesRef = useRef(animateWishUpdates);
  const externalWishOpenTransitionRef = useRef(externalWishOpenTransition);
  const pendingWishRef = useRef(pendingWish);
  const previewWishRef = useRef(previewWish);
  const onWishSelectRef = useRef(onWishSelect);
  const onPendingWishTargetRef = useRef(onPendingWishTarget);
  const onTreeWishEventsRef = useRef(onTreeWishEvents);
  const onSceneGeometryRef = useRef(onSceneGeometry);
  const controllerRef = useRef<SceneController | null>(null);
  const previousBurstTokenRef = useRef(burstToken);
  const sceneMountedRef = useRef(false);

  useEffect(() => {
    awakenedRef.current = awakened;
    controllerRef.current?.repaint();
  }, [awakened]);

  useEffect(() => {
    cinematicBackdropRef.current = cinematicBackdrop;
    controllerRef.current?.repaint();
  }, [cinematicBackdrop]);

  useEffect(() => {
    wishesRef.current = wishes;
    controllerRef.current?.updateWishes();
  }, [wishes]);

  useEffect(() => {
    animateWishUpdatesRef.current = animateWishUpdates;
  }, [animateWishUpdates]);

  useEffect(() => {
    externalWishOpenTransitionRef.current = externalWishOpenTransition;
  }, [externalWishOpenTransition]);

  useEffect(() => {
    pendingWishRef.current = pendingWish;
    controllerRef.current?.updatePendingWish();
  }, [pendingWish]);

  useEffect(() => {
    previewWishRef.current = previewWish;
    controllerRef.current?.updatePendingWish();
  }, [previewWish]);

  useEffect(() => {
    onWishSelectRef.current = onWishSelect;
  }, [onWishSelect]);

  useEffect(() => {
    onPendingWishTargetRef.current = onPendingWishTarget;
    controllerRef.current?.updatePendingWish();
  }, [onPendingWishTarget]);

  useEffect(() => {
    onTreeWishEventsRef.current = onTreeWishEvents;
  }, [onTreeWishEvents]);

  useEffect(() => {
    onSceneGeometryRef.current = onSceneGeometry;
    controllerRef.current?.reportGeometry();
  }, [onSceneGeometry]);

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
    const treeWishManager = new TreeWishManager();

    const { branches, blossoms, motes } = createTreeModel();
    const blossomSprites = createBlossomSprites();
    const wishFallbackSprites = createWishBlossomFallbackSprites();
    const particleRandom = seededRandom(0x626c6f6f);
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const coarsePointerQuery = window.matchMedia("(pointer: coarse)");
    let reducedMotion = motionQuery.matches;
    const wishVisualSprites: WishVisualSprites = {};
    let spriteLoadCancelled = false;
    const requestedWishVisualKinds = new Set<WishKind>();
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
    let emphasizedWishPoints: SharedWishPoint[] = [];
    let maximumSharedWishVisualRadius = 0;
    let pendingWishPoint: SharedWishPoint | null = null;
    let previewWishPoint: SharedWishPoint | null = null;
    let hoveredWishId: string | null = null;
    let hoveredWishPoint: SharedWishPoint | null = null;
    let selectionMorph: SelectionMorph | null = null;
    let reducedSelectionAccent: SharedWishPoint | null = null;
    let lastReportedTarget: WishScreenTarget | null = null;
    let lastReportedGeometry: TreeSceneGeometry | null = null;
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

    const paintSharedWishLayer = () => {
      if (!sharedWishContext) return;
      sharedWishContext.clearRect(0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
      const usesSprites =
        sharedWishPoints.length <= WISH_SPRITE_DENSITY_LIMIT;
      const palettes: Record<WishKind, readonly string[]> = {
        blossom: ["#ffd7e2", "#ffadc5", "#f486ac", "#ffe9e5"],
        golden: ["#ffe6a8", "#ffd168", "#f5b949", "#fff0b9"],
        "red-knot": ["#df5261", "#bf344a", "#f07872", "#a6233e"],
        lantern: ["#ffc67c", "#ef975f", "#ffd994", "#d87250"],
      };
      sharedWishPoints.forEach((point) => {
        if (point.emphasized || selectionMorph?.point.id === point.id) return;
        if (usesSprites) {
          drawWishVisual(
            sharedWishContext,
            wishVisualSprites,
            wishFallbackSprites,
            point,
            point.visualRadius,
            point.rotation,
          );
          return;
        }

        const palette = palettes[point.kind];
        sharedWishContext.fillStyle = palette[point.tone];
        sharedWishContext.beginPath();
        sharedWishContext.arc(
          point.x,
          point.y,
          point.visualRadius,
          0,
          TAU,
        );
        sharedWishContext.fill();
        if (point.visualRadius >= 2.4) {
          sharedWishContext.fillStyle = "rgba(255, 241, 205, .9)";
          sharedWishContext.beginPath();
          sharedWishContext.arc(
            point.x,
            point.y,
            Math.max(0.65, point.visualRadius * 0.25),
            0,
            TAU,
          );
          sharedWishContext.fill();
        }
      });
    };

    const currentSnapshot = () => {
      const pending = pendingWishRef.current;
      const candidates = pending
        ? [pending, ...wishesRef.current.filter((wish) => wish.id !== pending.id)]
        : [...wishesRef.current];
      return candidates.map((wish) => ({
        id: wish.id,
        seed: wish.seed,
        kind: normalizeWishKind(wish.kind),
        createdAt: wish.createdAt,
      }));
    };

    const previewSnapshot = () => {
      const preview = previewWishRef.current;
      if (!preview) return null;
      return [preview, ...wishesRef.current.filter((wish) => wish.id !== preview.id)]
        .map((wish) => ({
          id: wish.id,
          seed: wish.seed,
          kind: normalizeWishKind(wish.kind),
          createdAt: wish.createdAt,
        }));
    };

    const rebuildSharedWishes = (animate = true) => {
      const result = treeWishManager.reconcile(currentSnapshot(), { animate });
      sharedWishPoints = layoutSharedWishes(result.placements);
      const pendingId = pendingWishRef.current?.id;
      pendingWishPoint = pendingId
        ? sharedWishPoints.find((point) => point.id === pendingId) ?? null
        : null;
      const projectedSnapshot = previewSnapshot();
      if (projectedSnapshot) {
        const previewId = previewWishRef.current?.id;
        const projectedPlacement = treeWishManager.preview(projectedSnapshot).placements
          .find((placement) => placement.wishId === previewId);
        previewWishPoint = projectedPlacement
          ? layoutSharedWishes([projectedPlacement])[0] ?? null
          : null;
      } else {
        previewWishPoint = null;
      }
      emphasizedWishPoints = sharedWishPoints.filter((point) => point.emphasized);
      maximumSharedWishVisualRadius = sharedWishPoints.reduce(
        (maximum, point) => Math.max(maximum, point.hitRadius),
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
      paintSharedWishLayer();
      const animatedEvents = result.events.filter((event) =>
        event.type === "arrival" || event.type === "handoff" || event.type === "refill"
      );
      if (animatedEvents.length) onTreeWishEventsRef.current?.(animatedEvents);
    };

    const findWishAt = (clientX: number, clientY: number) => {
      if (!sharedWishPoints.length || sceneScale <= 0) return null;
      const bounds = canvas.getBoundingClientRect();
      const x = (clientX - bounds.left - sceneOffsetX) / sceneScale;
      const y = (clientY - bounds.top - sceneOffsetY) / sceneScale;
      const cellX = Math.floor(x / WISH_HIT_CELL);
      const cellY = Math.floor(y / WISH_HIT_CELL);
      const minimumScreenHitRadius = coarsePointerQuery.matches ? 22 : 10;
      const minimumDesignHitRadius = minimumScreenHitRadius / sceneScale;
      const probeCells = Math.max(
        1,
        Math.ceil(
          Math.max(minimumDesignHitRadius, maximumSharedWishVisualRadius) /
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
            const hitRadius = Math.max(
              minimumDesignHitRadius,
              point.hitRadius,
            );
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
      const pixelBudgetRatio = Math.sqrt(
        MAX_CANVAS_BACKING_PIXELS / (nextWidth * nextHeight),
      );
      const nextRatio = Math.min(
        window.devicePixelRatio || 1,
        nextWidth < 700 ? 1.75 : 2,
        pixelBudgetRatio,
      );
      let nextBackingWidth = Math.max(1, Math.floor(nextWidth * nextRatio));
      let nextBackingHeight = Math.max(1, Math.floor(nextHeight * nextRatio));
      if (nextBackingWidth * nextBackingHeight > MAX_CANVAS_BACKING_PIXELS) {
        if (nextBackingWidth >= nextBackingHeight) {
          nextBackingWidth = Math.max(
            1,
            Math.floor(MAX_CANVAS_BACKING_PIXELS / nextBackingHeight),
          );
        } else {
          nextBackingHeight = Math.max(
            1,
            Math.floor(MAX_CANVAS_BACKING_PIXELS / nextBackingWidth),
          );
        }
      }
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
      canvas.width = nextBackingWidth;
      canvas.height = nextBackingHeight;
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

    const wishScreenTarget = (point: SharedWishPoint): WishScreenTarget => {
      const bounds = canvas.getBoundingClientRect();
      return {
        id: point.id,
        x: bounds.left + sceneOffsetX + point.x * sceneScale,
        y: bounds.top + sceneOffsetY + point.y * sceneScale,
        radius: point.hitRadius * sceneScale,
      };
    };

    const reportSceneGeometry = () => {
      const bounds = canvas.getBoundingClientRect();
      const geometry: TreeSceneGeometry = {
        left: bounds.left + sceneOffsetX,
        top: bounds.top + sceneOffsetY,
        scale: sceneScale,
        width: DESIGN_WIDTH,
        height: DESIGN_HEIGHT,
      };
      if (
        lastReportedGeometry &&
        Math.abs(lastReportedGeometry.left - geometry.left) < 0.1 &&
        Math.abs(lastReportedGeometry.top - geometry.top) < 0.1 &&
        Math.abs(lastReportedGeometry.scale - geometry.scale) < 0.001
      ) return;
      lastReportedGeometry = geometry;
      onSceneGeometryRef.current?.(geometry);
    };

    const reportPendingWishTarget = () => {
      const activeWish = pendingWishRef.current ?? previewWishRef.current;
      if (!activeWish) {
        if (lastReportedTarget) {
          lastReportedTarget = null;
          onPendingWishTargetRef.current?.(null);
        }
        return;
      }
      const point = pendingWishRef.current ? pendingWishPoint : previewWishPoint;
      if (!point) return;
      const target = wishScreenTarget(point);
      if (
        lastReportedTarget?.id === target.id &&
        Math.abs(lastReportedTarget.x - target.x) < 0.1 &&
        Math.abs(lastReportedTarget.y - target.y) < 0.1 &&
        Math.abs(lastReportedTarget.radius - target.radius) < 0.1
      ) return;
      lastReportedTarget = target;
      onPendingWishTargetRef.current?.(target);
    };

    const reportGeometryAndTarget = () => {
      resize();
      updateSceneTransform();
      reportSceneGeometry();
      reportPendingWishTarget();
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
        Object.assign(bloom, point);
      });
    };

    const beginScene = () => {
      context.setTransform(
        canvas.width / cssWidth,
        0,
        0,
        canvas.height / cssHeight,
        0,
        0,
      );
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
        const haloRadius = Math.max(12, bloom.visualRadius * 4.8) * growth;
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
        drawWishVisual(
          context,
          wishVisualSprites,
          wishFallbackSprites,
          bloom,
          bloom.visualRadius * growth * pulse,
          bloom.rotation +
            (reducedMotion
              ? 0
              : Math.sin(time * 0.0007 + bloom.phase) * 0.08),
          growth * fade,
        );
      }
    };

    const drawWishHalo = (
      point: Point,
      radius: number,
      alpha = 1,
    ) => {
      context.save();
      context.globalCompositeOperation = "screen";
      context.globalAlpha *= alpha;
      const halo = context.createRadialGradient(
        point.x,
        point.y,
        Math.max(0.5, radius * 0.08),
        point.x,
        point.y,
        radius,
      );
      halo.addColorStop(0, "rgba(255, 255, 245, .94)");
      halo.addColorStop(0.3, "rgba(255, 228, 162, .56)");
      halo.addColorStop(0.62, "rgba(255, 171, 201, .28)");
      halo.addColorStop(1, "rgba(244, 105, 164, 0)");
      context.fillStyle = halo;
      context.beginPath();
      context.arc(point.x, point.y, radius, 0, TAU);
      context.fill();
      context.restore();
    };

    const drawGoldenDust = (
      point: SharedWishPoint,
      visualRadius: number,
      time: number,
      alpha: number,
    ) => {
      const dustCount = 8 + (point.tone % 5);
      context.save();
      context.globalCompositeOperation = "screen";
      for (let dust = 0; dust < dustCount; dust += 1) {
        const angle = (dust / dustCount) * TAU + point.phase + time * 0.0002 * point.swayDirection;
        const orbit = visualRadius * (1.28 + (dust % 3) * 0.24);
        const twinkle = reducedMotion
          ? 0.62
          : 0.4 + (Math.sin(time * 0.004 + point.phase + dust * 1.73) + 1) * 0.3;
        const x = point.x + Math.cos(angle) * orbit;
        const y = point.y + Math.sin(angle) * orbit * 0.72;
        context.globalAlpha = alpha * twinkle;
        context.fillStyle = dust % 3 === 0 ? "#fff6cf" : "#ffd374";
        context.beginPath();
        context.arc(x, y, Math.max(0.55, visualRadius * (0.045 + (dust % 2) * 0.025)), 0, TAU);
        context.fill();
      }
      context.restore();
    };

    const drawLivingWish = (
      point: SharedWishPoint,
      time: number,
      highlighted: boolean,
      alpha = 1,
    ) => {
      if (selectionMorph?.point.id === point.id) return;
      const minimumRadius = highlighted ? 8 / Math.max(sceneScale, 0.01) : 0;
      let visualRadius = Math.max(point.visualRadius, minimumRadius);
      let rotation = point.rotation;
      let sway = 0;
      if (!reducedMotion) {
        if (point.kind === "blossom") {
          visualRadius *= 1 + Math.sin(time * 0.00105 + point.phase) * 0.02;
          rotation += Math.sin(time * 0.00072 + point.phase) * 0.035;
        } else if (point.kind === "golden") {
          visualRadius *= 1 + Math.sin(time * 0.00135 + point.phase) * 0.025;
          rotation += Math.sin(time * 0.0008 + point.phase) * 0.045;
        } else {
          const swayAmplitude = point.kind === "red-knot" ? 0.045 : 0.032;
          sway = Math.sin(time * 0.00115 + point.phase) * swayAmplitude * point.swayDirection;
        }
      }

      if (highlighted || point.kind === "golden") {
        const haloPulse = reducedMotion ? 1 : 0.92 + Math.sin(time * 0.0017 + point.phase) * 0.08;
        drawWishHalo(
          point,
          Math.max(18 / Math.max(sceneScale, 0.01), visualRadius * (highlighted ? 2.8 : 2.15)) * haloPulse,
          alpha * (highlighted ? 0.92 : 0.34),
        );
      }

      if (point.kind === "lantern") {
        const candle = reducedMotion
          ? 0.72
          : 0.55 + (Math.sin(time * (TAU * 0.8 / 1000) + point.phase) + 1) * 0.18;
        context.save();
        context.globalCompositeOperation = "screen";
        const glowRadius = visualRadius * (2.15 + candle * 0.38);
        const glow = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, glowRadius);
        glow.addColorStop(0, `rgba(255, 245, 183, ${alpha * candle})`);
        glow.addColorStop(0.42, `rgba(255, 166, 83, ${alpha * candle * 0.42})`);
        glow.addColorStop(1, "rgba(226, 83, 63, 0)");
        context.fillStyle = glow;
        context.beginPath();
        context.arc(point.x, point.y, glowRadius, 0, TAU);
        context.fill();
        context.restore();
      }

      drawWishVisual(
        context,
        wishVisualSprites,
        wishFallbackSprites,
        point,
        visualRadius,
        rotation,
        alpha,
        sway,
      );
      if (point.kind === "golden") {
        drawGoldenDust(point, visualRadius, time, alpha);
      }
    };

    const drawSharedWishLayer = (time: number) => {
      if (!sharedWishPoints.length) return;
      context.save();
      context.globalAlpha = 0.9;
      context.globalCompositeOperation = "screen";
      context.drawImage(sharedWishLayer, 0, 0, DESIGN_WIDTH, DESIGN_HEIGHT);
      context.restore();

      const hovered = hoveredWishPoint;
      emphasizedWishPoints.forEach((point) => {
        drawLivingWish(point, time, hovered?.id === point.id);
      });
      if (hovered && !hovered.emphasized) {
        drawLivingWish(hovered, time, true);
      }
    };

    const createSelectionMorph = (
      point: SharedWishPoint,
      startedAt: number,
    ): SelectionMorph => {
      const random = seededRandom(hashText(`${point.id}:selection-morph`));
      const petalCount = cssWidth < 700 ? 16 : 28;
      const dustCount = cssWidth < 700 ? 12 : 20;
      const petals = Array.from(
        { length: petalCount },
        (_, index): SelectionMorphPetal => ({
          angle:
            (index / petalCount) * TAU + (random() - 0.5) * 0.34,
          distance: 42 + random() * 72 + point.visualRadius,
          size: 2.4 + random() * 4,
          spin: (index % 2 ? -1 : 1) * (0.55 + random() * 1.15),
          phase: random() * TAU,
          tone: Math.floor(random() * 4),
        }),
      );
      const dust = Array.from(
        { length: dustCount },
        (_, index): SelectionMorphDust => ({
          angle:
            (index / dustCount) * TAU + (random() - 0.5) * 0.5,
          distance: 30 + random() * 86,
          size: 1.1 + random() * 2.5,
          phase: random() * TAU,
        }),
      );
      const target = { x: DESIGN_WIDTH * 0.5, y: 178 };
      return {
        startedAt,
        point: { ...point },
        target,
        control: {
          x: (point.x + target.x) * 0.5 + (point.x < target.x ? 24 : -24),
          y: Math.min(point.y, target.y) - 68,
        },
        petals,
        dust,
      };
    };

    const drawSelectionOrb = (
      point: Point,
      radius: number,
      alpha: number,
    ) => {
      context.save();
      context.globalCompositeOperation = "screen";
      context.globalAlpha *= alpha;
      const glow = context.createRadialGradient(
        point.x - radius * 0.18,
        point.y - radius * 0.2,
        0,
        point.x,
        point.y,
        radius * 3.1,
      );
      glow.addColorStop(0, "rgba(255, 255, 251, 1)");
      glow.addColorStop(0.2, "rgba(255, 239, 187, .94)");
      glow.addColorStop(0.48, "rgba(255, 177, 207, .52)");
      glow.addColorStop(1, "rgba(239, 105, 169, 0)");
      context.fillStyle = glow;
      context.beginPath();
      context.arc(point.x, point.y, radius * 3.1, 0, TAU);
      context.fill();
      context.fillStyle = "rgba(255, 253, 232, .96)";
      context.beginPath();
      context.arc(point.x, point.y, radius, 0, TAU);
      context.fill();
      context.restore();
    };

    const pointOnSelectionArc = (
      morph: SelectionMorph,
      progress: number,
    ): Point => {
      const inverse = 1 - progress;
      return {
        x:
          inverse * inverse * morph.point.x +
          2 * inverse * progress * morph.control.x +
          progress * progress * morph.target.x,
        y:
          inverse * inverse * morph.point.y +
          2 * inverse * progress * morph.control.y +
          progress * progress * morph.target.y,
      };
    };

    const drawSelectionMorph = (time: number) => {
      const reducedAccent = reducedSelectionAccent;
      if (reducedAccent) {
        const accentRadius = Math.max(
          reducedAccent.visualRadius,
          10 / Math.max(sceneScale, 0.01),
        );
        drawWishHalo(reducedAccent, accentRadius * 2.8, 0.95);
        drawWishVisual(
          context,
          wishVisualSprites,
          wishFallbackSprites,
          reducedAccent,
          accentRadius * 1.08,
          reducedAccent.rotation,
        );
        return;
      }

      const morph = selectionMorph;
      if (!morph) return;
      const morphDuration = morph.point.kind === "golden"
        ? GOLDEN_SELECTION_MORPH_MS
        : SELECTION_MORPH_MS;
      const rawElapsed = time - morph.startedAt;
      if (rawElapsed >= morphDuration) {
        selectionMorph = null;
        paintSharedWishLayer();
        return;
      }
      // Reuse the original choreography while stretching every phase, so the
      // extra half-second remains animated instead of becoming a blank pause.
      const elapsed = rawElapsed * (SELECTION_MORPH_MS / morphDuration);

      const source = morph.point;
      if (elapsed < 90) {
        const press = easeOutCubic(clamp(elapsed / 90));
        const pressRadius = source.visualRadius * (1 - press * 0.22);
        drawWishHalo(source, Math.max(18, source.visualRadius * 2.7), 0.78);
        drawWishVisual(
          context,
          wishVisualSprites,
          wishFallbackSprites,
          source,
          pressRadius,
          source.rotation,
        );
        return;
      }

      if (elapsed <= 550) {
        const spreading = elapsed <= 300;
        const spread = spreading
          ? easeOutCubic(clamp((elapsed - 90) / 210))
          : 1;
        const gather = spreading
          ? 0
          : easeInOutCubic(clamp((elapsed - 300) / 250));
        const radiusFactor = spreading ? spread : 1 - gather;
        const alpha = spreading ? clamp(0.2 + spread) : 1 - gather;
        const turn = spreading ? spread * 0.72 : 0.72 + gather * 2.2;

        context.save();
        context.globalCompositeOperation = "screen";
        const trailRadius = 25 + radiusFactor * 58;
        for (let trail = 0; trail < 3; trail += 1) {
          context.save();
          context.translate(source.x, source.y);
          context.rotate(turn * (trail % 2 ? -0.72 : 0.86) + trail * 1.9);
          context.scale(1, 0.62 + trail * 0.055);
          context.strokeStyle = trail === 2
            ? `rgba(255, 222, 158, ${alpha * 0.38})`
            : `rgba(255, 226, 240, ${alpha * (0.5 - trail * 0.08)})`;
          context.lineWidth = 1.15 + (2 - trail) * 0.28;
          context.lineCap = "round";
          context.beginPath();
          context.arc(
            0,
            0,
            trailRadius * (0.76 + trail * 0.18),
            0.22 + trail * 0.5,
            3.45 + trail * 0.52,
          );
          context.stroke();
          context.restore();
        }
        morph.petals.forEach((petal) => {
          const angle = petal.angle + turn * petal.spin;
          const x = source.x + Math.cos(angle) * petal.distance * radiusFactor;
          const y =
            source.y + Math.sin(angle) * petal.distance * radiusFactor * 0.72;
          drawPetalShape(
            context,
            x,
            y,
            petal.size * (0.82 + Math.sin(spread * Math.PI) * 0.32),
            angle + petal.phase + turn,
            alpha * 0.9,
            petal.tone,
          );
        });
        context.fillStyle = "rgba(255, 243, 205, .92)";
        morph.dust.forEach((dust, dustIndex) => {
          const angle = dust.angle + turn * 1.35 + Math.sin(dust.phase) * 0.18;
          const x = source.x + Math.cos(angle) * dust.distance * radiusFactor;
          const y =
            source.y + Math.sin(angle) * dust.distance * radiusFactor * 0.68;
          context.globalAlpha = alpha *
            (0.42 + (Math.sin(time * 0.012 + dust.phase) + 1) * 0.24);
          context.beginPath();
          context.arc(x, y, dust.size, 0, TAU);
          context.fill();
          if (dustIndex % 4 === 0) {
            const ray = dust.size * 2.8;
            context.strokeStyle = "rgba(255, 248, 220, .82)";
            context.lineWidth = Math.max(0.45, dust.size * 0.34);
            context.beginPath();
            context.moveTo(x - ray, y);
            context.lineTo(x + ray, y);
            context.moveTo(x, y - ray);
            context.lineTo(x, y + ray);
            context.stroke();
          }
        });
        context.restore();

        const soulFade = 1 - clamp((elapsed - 90) / 460) * 0.82;
        drawWishHalo(
          source,
          Math.max(16, source.visualRadius * (2.4 - gather * 0.7)),
          soulFade,
        );
        const collapseRotation = source.rotation + gather * (
          source.kind === "red-knot" || source.kind === "lantern"
            ? 0.38 * source.swayDirection
            : Math.PI * 1.45
        );
        drawWishVisual(
          context,
          wishVisualSprites,
          wishFallbackSprites,
          source,
          source.visualRadius * (1 - gather * 0.58),
          collapseRotation,
          soulFade,
        );
      }

      if (elapsed >= 520) {
        const rawTravel = clamp((elapsed - 520) / 300);
        const travel = easeInOutCubic(rawTravel);
        const formation = easeOutCubic(clamp((elapsed - 520) / 72));
        const bead = pointOnSelectionArc(morph, travel);

        context.save();
        context.globalCompositeOperation = "screen";
        context.strokeStyle = `rgba(255, 226, 168, ${0.2 * (1 - rawTravel)})`;
        context.lineWidth = 1.2;
        context.beginPath();
        context.moveTo(source.x, source.y);
        context.quadraticCurveTo(
          morph.control.x,
          morph.control.y,
          morph.target.x,
          morph.target.y,
        );
        context.stroke();
        context.restore();

        for (let trail = 3; trail >= 1; trail -= 1) {
          const trailProgress = Math.max(0, travel - trail * 0.045);
          const trailPoint = pointOnSelectionArc(morph, trailProgress);
          drawSelectionOrb(
            trailPoint,
            (2.2 + source.visualRadius * 0.12) * formation,
            (0.18 / trail) * formation,
          );
        }
        drawSelectionOrb(
          bead,
          (3.6 + Math.min(4.4, source.visualRadius * 0.28)) * formation,
          formation,
        );
      }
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
      if (didResize) reportGeometryAndTarget();
      beginScene();
      const motion = reducedMotion ? 0 : 1;
      drawGroundMist(time);
      drawCanopyGlow(time);
      drawFallingPetals(time, 0);
      if (!cinematicBackdropRef.current) {
        drawBranchesForLayer(0, time, motion);
        drawBlossomsForLayer(0, time, motion);
        drawTrunk(time, motion);
        drawBranchesForLayer(1, time, motion);
        drawBranchesForLayer(2, time, motion);
        drawBlossomsForLayer(1, time, motion);
        drawBlossomsForLayer(2, time, motion);
      }
      drawSettledBlooms(time);
      drawSharedWishLayer(time);
      drawSelectionMorph(time);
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
      const focus = {
        x: pendingPoint?.x ?? fallbackFocus?.x ?? 535,
        y: pendingPoint?.y ?? fallbackFocus?.y ?? 300,
      };
      const settledPoint: SharedWishPoint = pendingPoint ?? {
        id: "arrival-preview",
        slotId: "arrival-preview",
        kind: "blossom",
        anchorX: focus.x,
        anchorY: focus.y,
        tangent: 0,
        drop: 0,
        x: focus.x,
        y: focus.y,
        radius: 15,
        visualRadius: 15,
        hitRadius: 15,
        rotation: particleRandom() * TAU,
        scale: 1,
        phase: particleRandom() * TAU,
        tone: fallbackFocus?.tone ?? 1,
        swayDirection: 1,
        emphasized: true,
      };
      settledBlooms.push({
        ...settledPoint,
        createdAt: now + WISH_ARRIVAL_MS,
        expiresAt: now + WISH_ARRIVAL_MS + 1600,
        wishId: pendingWishRef.current?.id ?? null,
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

    const requestCurrentWishVisuals = () => {
      const kinds = new Set<WishKind>();
      for (const wish of wishesRef.current) {
        kinds.add(normalizeWishKind(wish.kind));
        if (kinds.size === WISH_KIND_COUNT) break;
      }
      const pending = pendingWishRef.current;
      if (pending) kinds.add(normalizeWishKind(pending.kind));
      const preview = previewWishRef.current;
      if (preview) kinds.add(normalizeWishKind(preview.kind));

      kinds.forEach((kind) => {
        if (wishVisualSprites[kind] || requestedWishVisualKinds.has(kind)) return;
        requestedWishVisualKinds.add(kind);
        void loadWishVisual(kind).then((sprite) => {
          if (spriteLoadCancelled || !sprite) return;
          wishVisualSprites[kind] = sprite;
          paintSharedWishLayer();
          if (reducedMotion) draw(performance.now());
        });
      });
    };

    const updateWishes = () => {
      rebuildSharedWishes(animateWishUpdatesRef.current);
      retargetPendingEffects();
      reportGeometryAndTarget();
      requestCurrentWishVisuals();
      if (reducedMotion) draw(performance.now());
    };

    const updatePendingWish = () => {
      rebuildSharedWishes(animateWishUpdatesRef.current);
      retargetPendingEffects();
      reportGeometryAndTarget();
      requestCurrentWishVisuals();
      if (reducedMotion) draw(performance.now());
    };

    rebuildSharedWishes(false);
    requestCurrentWishVisuals();
    controllerRef.current = {
      repaint,
      reportGeometry: reportGeometryAndTarget,
      triggerBurst,
      updatePendingWish,
      updateWishes,
    };
    sceneMountedRef.current = true;

    const onMotionPreferenceChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      if (reducedMotion) {
        stopAnimation();
        selectionMorph = null;
        paintSharedWishLayer();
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
      const now = performance.now();
      if (selectionMorph) {
        const morphDuration = selectionMorph.point.kind === "golden"
          ? GOLDEN_SELECTION_MORPH_MS
          : SELECTION_MORPH_MS;
        if (now - selectionMorph.startedAt < morphDuration) return;
        selectionMorph = null;
        paintSharedWishLayer();
      }
      const match = findWishAt(event.clientX, event.clientY);
      if (!match) return;
      resize();
      updateSceneTransform();
      const target = wishScreenTarget(match);

      if (reducedMotion) {
        onWishSelectRef.current?.(match.id, canvas, target);
        reducedSelectionAccent = match;
        draw(now);
        reducedSelectionAccent = null;
        return;
      }

      // Golden wishes deliberately layer the original Canvas petal-orbit morph
      // beneath the dedicated gold shockwave overlay. Other kinds stay fully
      // isolated in their own external opening transitions.
      if (externalWishOpenTransitionRef.current && match.kind !== "golden") {
        onWishSelectRef.current?.(match.id, canvas, target);
        return;
      }

      selectionMorph = createSelectionMorph(match, now);
      paintSharedWishLayer();
      onWishSelectRef.current?.(match.id, canvas, target);
      startAnimation();
    };

    const resizeObserver = new ResizeObserver(() => {
      reportGeometryAndTarget();
      if (reducedMotion) draw(performance.now());
    });
    const onViewportChange = () => reportGeometryAndTarget();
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
    reportGeometryAndTarget();
    if (reducedMotion) draw(performance.now());
    else startAnimation();

    return () => {
      spriteLoadCancelled = true;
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
      aria-label={`共享心愿桃树，以 18 个花位、8 个红绳位与 6 个仙灯位轮转呈现心愿，全库共 ${totalWishes} 条。可打开三大灵枢查看完整愿谱。`}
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
