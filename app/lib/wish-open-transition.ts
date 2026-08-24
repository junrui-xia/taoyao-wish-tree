import type { WishKind } from "./tree-wish-manager";

export type WishOpenTransitionTarget = {
  x: number;
  y: number;
};

export type WishOpenTransitionSpec = {
  durationMs: number;
  desktopParticleCount: number;
  mobileParticleCount: number;
  trackCount: number;
  vignetteDurationMs: number;
  brightness: number;
};

export type WishOpenParticleMotion = {
  angleDeg: number;
  distancePx: number;
  delayMs: number;
  sizePx: number;
  travelXPx: number;
  travelYPx: number;
  curveXPx: number;
  curveYPx: number;
};

export const WISH_OPEN_TRANSITION_SPECS: Readonly<Record<WishKind, WishOpenTransitionSpec>> =
  Object.freeze({
    blossom: Object.freeze({
      durationMs: 520,
      desktopParticleCount: 8,
      mobileParticleCount: 6,
      trackCount: 0,
      vignetteDurationMs: 0,
      brightness: 1,
    }),
    golden: Object.freeze({
      durationMs: 1_420,
      desktopParticleCount: 24,
      mobileParticleCount: 20,
      trackCount: 0,
      vignetteDurationMs: 450,
      brightness: 1,
    }),
    "red-knot": Object.freeze({
      durationMs: 680,
      desktopParticleCount: 0,
      mobileParticleCount: 0,
      trackCount: 2,
      vignetteDurationMs: 0,
      brightness: 1,
    }),
    lantern: Object.freeze({
      durationMs: 700,
      desktopParticleCount: 12,
      mobileParticleCount: 10,
      trackCount: 0,
      vignetteDurationMs: 0,
      brightness: 1.8,
    }),
  });

export function wishOpenTransitionSpec(
  kind: WishKind,
  options: { compact?: boolean; reducedMotion?: boolean } = {},
): WishOpenTransitionSpec {
  const base = WISH_OPEN_TRANSITION_SPECS[kind];
  if (!options.compact && !options.reducedMotion) return base;
  return Object.freeze({
    ...base,
    durationMs: options.reducedMotion ? 0 : base.durationMs,
    desktopParticleCount: options.reducedMotion
      ? 0
      : options.compact
        ? base.mobileParticleCount
        : base.desktopParticleCount,
    mobileParticleCount: options.reducedMotion ? 0 : base.mobileParticleCount,
  });
}

export function wishOpenTransitionDuration(
  kind: WishKind,
  reducedMotion = false,
): number {
  return reducedMotion ? 0 : WISH_OPEN_TRANSITION_SPECS[kind].durationMs;
}

export function normalizeWishOpenTarget(
  target: WishOpenTransitionTarget,
  fallback: WishOpenTransitionTarget = { x: 0, y: 0 },
): WishOpenTransitionTarget {
  return {
    x: Number.isFinite(target.x) ? target.x : fallback.x,
    y: Number.isFinite(target.y) ? target.y : fallback.y,
  };
}

export function wishOpenParticleMotion(
  kind: Extract<WishKind, "blossom" | "golden" | "lantern">,
  index: number,
): WishOpenParticleMotion {
  const spec = WISH_OPEN_TRANSITION_SPECS[kind];
  const safeIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  const count = Math.max(1, spec.desktopParticleCount);
  const angleOffset = kind === "golden" ? 9 : kind === "lantern" ? -12 : 0;
  const distanceBase = kind === "golden" ? 102 : kind === "lantern" ? 58 : 54;
  const distanceStep = kind === "golden" ? 15 : kind === "lantern" ? 9 : 12;
  const sizeBase = kind === "golden" ? 3 : kind === "lantern" ? 3 : 7;
  const angleDeg = Number((((360 / count) * safeIndex + angleOffset + (safeIndex % 3) * 4).toFixed(3)));
  const distancePx = distanceBase + (safeIndex % 5) * distanceStep;
  const angleRadians = (angleDeg * Math.PI) / 180;
  const travelXPx = kind === "blossom"
    ? Math.round(((safeIndex - (count - 1) / 2) / Math.max(1, count - 1)) * 112 + (safeIndex % 2 ? 8 : -8))
    : kind === "lantern"
      ? Math.round(Math.cos(angleRadians) * (30 + (safeIndex % 4) * 9))
      : Math.round(Math.cos(angleRadians) * distancePx);
  const travelYPx = kind === "blossom"
    ? 50 + (safeIndex % 4) * 13
    : kind === "lantern"
      ? -(56 + (safeIndex % 5) * 12)
      : Math.round(Math.sin(angleRadians) * distancePx);
  const curveXPx = kind === "lantern"
    ? Math.round(travelXPx * -.62)
    : Math.round(travelXPx * .46 + (safeIndex % 2 ? 7 : -7));
  const curveYPx = Math.round(travelYPx * .42);
  return Object.freeze({
    angleDeg,
    distancePx,
    delayMs: (safeIndex % 7) * (kind === "golden" ? 16 : 22),
    sizePx: sizeBase + (safeIndex % (kind === "blossom" ? 3 : 4)),
    travelXPx,
    travelYPx,
    curveXPx,
    curveYPx,
  });
}

export function shouldAttemptWishOpenAudio({
  kind,
  muted,
  userActivated,
}: {
  kind: WishKind;
  muted: boolean;
  userActivated: boolean;
}): boolean {
  return (kind === "golden" || kind === "red-knot") && !muted && userActivated;
}
