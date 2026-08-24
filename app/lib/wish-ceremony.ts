import type { WishKind } from "./tree-wish-manager";

export type WishCeremonyPhase =
  | "gather"
  | "fly"
  | "bloom"
  | "weave"
  | "jade"
  | "attach"
  | "ignite"
  | "frame"
  | "rise";

export type WishCeremonyState = WishCeremonyPhase | "complete";

export interface WishCeremonyStep {
  phase: WishCeremonyPhase;
  durationMs: number;
  startOffsetMs: number;
  endOffsetMs: number;
}

const FLOWER_STEPS = [
  ["gather", 700],
  ["fly", 1100],
  ["bloom", 1000],
] as const;

const RED_KNOT_STEPS = [
  ["weave", 700],
  ["jade", 500],
  ["attach", 600],
] as const;

const LANTERN_STEPS = [
  ["ignite", 600],
  ["frame", 600],
  ["rise", 800],
] as const;

function buildTimeline(
  steps: readonly (readonly [WishCeremonyPhase, number])[],
): readonly WishCeremonyStep[] {
  let elapsed = 0;
  return Object.freeze(steps.map(([phase, durationMs]) => {
    const startOffsetMs = elapsed;
    elapsed += durationMs;
    return Object.freeze({ phase, durationMs, startOffsetMs, endOffsetMs: elapsed });
  }));
}

export const WISH_CEREMONY_TIMELINES: Readonly<
  Record<WishKind, readonly WishCeremonyStep[]>
> = Object.freeze({
  blossom: buildTimeline(FLOWER_STEPS),
  golden: buildTimeline(FLOWER_STEPS),
  "red-knot": buildTimeline(RED_KNOT_STEPS),
  lantern: buildTimeline(LANTERN_STEPS),
});

function timelineDuration(timeline: readonly WishCeremonyStep[]): number {
  return timeline.at(-1)?.endOffsetMs ?? 0;
}

export const WISH_CEREMONY_DURATION_MS: Readonly<Record<WishKind, number>> =
  Object.freeze({
    blossom: timelineDuration(WISH_CEREMONY_TIMELINES.blossom),
    golden: timelineDuration(WISH_CEREMONY_TIMELINES.golden),
    "red-knot": timelineDuration(WISH_CEREMONY_TIMELINES["red-knot"]),
    lantern: timelineDuration(WISH_CEREMONY_TIMELINES.lantern),
  });

export function isBlessingCeremonyKind(
  kind: WishKind,
): kind is Extract<WishKind, "red-knot" | "lantern"> {
  return kind === "red-knot" || kind === "lantern";
}

export function wishCeremonyTimeline(
  kind: WishKind,
  reducedMotion = false,
): readonly WishCeremonyStep[] {
  if (!reducedMotion) return WISH_CEREMONY_TIMELINES[kind];
  return Object.freeze(WISH_CEREMONY_TIMELINES[kind].map((step) =>
    Object.freeze({
      ...step,
      durationMs: 0,
      startOffsetMs: 0,
      endOffsetMs: 0,
    })));
}

export function wishCeremonyDuration(
  kind: WishKind,
  reducedMotion = false,
): number {
  return reducedMotion ? 0 : WISH_CEREMONY_DURATION_MS[kind];
}

export function wishCeremonyStateAt(
  kind: WishKind,
  elapsedMs: number,
  reducedMotion = false,
): WishCeremonyState {
  if (reducedMotion) return "complete";
  const elapsed = elapsedMs === Number.POSITIVE_INFINITY
    ? elapsedMs
    : Number.isFinite(elapsedMs)
      ? Math.max(0, elapsedMs)
      : 0;
  return WISH_CEREMONY_TIMELINES[kind]
    .find((step) => elapsed < step.endOffsetMs)?.phase ?? "complete";
}

export function wishCeremonyStartAnnouncement(kind: WishKind): string {
  if (kind === "red-knot") return "结绳寄情，朱砂赤丝正为你编织同心祈愿。";
  if (kind === "lantern") return "引火燃芯，长明仙灯正托起你的愿望。";
  return "心愿已化作信笺，正穿过桃花飞向枝头。";
}

export function wishCeremonyCompletionAnnouncement(kind: WishKind): string {
  if (kind === "red-knot") return "红绳已经系上桃枝，同心祈愿笺也已绘成。";
  if (kind === "lantern") return "长明仙灯已经悬枝点亮，心灯愿笺也已绘成。";
  return "心愿已经抵达共享桃树，并为你生成了心愿签。";
}
