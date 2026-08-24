import type {
  SacredRelicId,
  TreeWishEvent,
  WishKind,
} from "./tree-wish-manager";

export type SacredRelicPhase = "leave" | "absorb" | "arrive";

export interface SacredRelicConfig {
  id: SacredRelicId;
  name: string;
  epithet: string;
  book: string;
  accepts: readonly WishKind[];
  position: Readonly<{ topPercent: number; leftPercent: number }>;
  effects: Readonly<{
    leave: string;
    absorb: string;
    arrive: string;
    goldenLeave?: string;
    goldenAbsorb?: string;
  }>;
}

export interface SacredRelicTimelineStep {
  phase: SacredRelicPhase;
  durationMs: number;
  startOffsetMs: number;
  endOffsetMs: number;
}

export interface SacredRelicPhaseExecution extends SacredRelicTimelineStep {
  event: TreeWishEvent;
  relic: SacredRelicConfig;
  effect: string;
  startedAt: number;
}

export interface SacredRelicRunResult {
  eventId: string;
  relicId: SacredRelicId;
  startedAt: number;
  completedAt: number;
  reducedMotion: boolean;
  phases: readonly SacredRelicPhaseExecution[];
}

export interface SacredRelicManagerOptions {
  reducedMotion?: boolean | (() => boolean);
  now?: () => number;
  wait?: (
    durationMs: number,
    phase: SacredRelicPhase,
    event: TreeWishEvent,
  ) => void | Promise<void>;
  onPhase?: (execution: SacredRelicPhaseExecution) => void | Promise<void>;
  dedupeLimit?: number;
}

function freezeRelic(config: SacredRelicConfig): SacredRelicConfig {
  return Object.freeze({
    ...config,
    accepts: Object.freeze([...config.accepts]),
    position: Object.freeze({ ...config.position }),
    effects: Object.freeze({ ...config.effects }),
  });
}

export const SACRED_RELICS: readonly SacredRelicConfig[] = Object.freeze([
  freezeRelic({
    id: "flower",
    name: "万愿灵花",
    epithet: "碧落瑶华",
    book: "万愿花册",
    accepts: ["blossom", "golden"],
    position: { topPercent: 18, leftPercent: 28 },
    effects: {
      leave: "pink-gold-stream",
      absorb: "water-ripple-plus-one",
      arrive: "petal-bloom",
      goldenLeave: "golden-phoenix-tail",
      goldenAbsorb: "golden-dawn-plus-one",
    },
  }),
  freezeRelic({
    id: "mirror",
    name: "同心古鉴",
    epithet: "赤丝绕玉",
    book: "同心祈愿谱",
    accepts: ["red-knot"],
    position: { topPercent: 62, leftPercent: 32 },
    effects: {
      leave: "red-gold-ribbon-dragon",
      absorb: "cinnabar-jade-ripple-plus-one",
      arrive: "red-ribbon-unfurl",
    },
  }),
  freezeRelic({
    id: "lantern",
    name: "悬月琉璃盏",
    epithet: "燃灯万家",
    book: "长明仙录",
    accepts: ["lantern"],
    position: { topPercent: 22, leftPercent: 72 },
    effects: {
      leave: "warm-firefly-orb",
      absorb: "lantern-flare-plus-one",
      arrive: "firefly-scatter",
    },
  }),
]);

export const SACRED_RELIC_BY_ID: Readonly<Record<SacredRelicId, SacredRelicConfig>> =
  Object.freeze({
    flower: SACRED_RELICS[0],
    mirror: SACRED_RELICS[1],
    lantern: SACRED_RELICS[2],
  });

export const SACRED_RELIC_TIMELINE = Object.freeze({
  leave: 1200,
  absorb: 600,
  arrive: 1000,
  total: 2800,
});

export function sacredRelicForKind(kind: WishKind): SacredRelicConfig {
  if (kind === "blossom" || kind === "golden") return SACRED_RELIC_BY_ID.flower;
  return kind === "red-knot" ? SACRED_RELIC_BY_ID.mirror : SACRED_RELIC_BY_ID.lantern;
}

export function sacredRelicTimeline(
  reducedMotion = false,
): readonly SacredRelicTimelineStep[] {
  const durations = reducedMotion
    ? [0, 0, 0]
    : [
        SACRED_RELIC_TIMELINE.leave,
        SACRED_RELIC_TIMELINE.absorb,
        SACRED_RELIC_TIMELINE.arrive,
      ];
  const phases: readonly SacredRelicPhase[] = ["leave", "absorb", "arrive"];
  let offset = 0;
  return Object.freeze(phases.map((phase, index) => {
    const durationMs = durations[index];
    const step = Object.freeze({
      phase,
      durationMs,
      startOffsetMs: offset,
      endOffsetMs: offset + durationMs,
    });
    offset += durationMs;
    return step;
  }));
}

export function sacredRelicEffect(
  relic: SacredRelicConfig,
  event: TreeWishEvent,
  phase: SacredRelicPhase,
): string {
  const departingKind = event.outgoingKind ?? event.kind;
  if (phase === "leave" && departingKind === "golden" && relic.effects.goldenLeave) {
    return relic.effects.goldenLeave;
  }
  if (phase === "absorb" && departingKind === "golden" && relic.effects.goldenAbsorb) {
    return relic.effects.goldenAbsorb;
  }
  return relic.effects[phase];
}

function defaultWait(durationMs: number): Promise<void> {
  if (durationMs <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

function eventKey(event: TreeWishEvent): string {
  if (event.eventId) return event.eventId;
  return [
    event.type,
    event.outgoing?.wishId ?? "none",
    event.incoming?.wishId ?? "none",
    event.outgoingSlot?.id ?? "none",
    event.incomingSlot?.id ?? "none",
  ].join(":");
}

export class SacredRelicManager {
  private reducedMotionSetting: boolean | (() => boolean);
  private readonly now: () => number;
  private readonly wait: NonNullable<SacredRelicManagerOptions["wait"]>;
  private readonly onPhase: SacredRelicManagerOptions["onPhase"];
  private readonly dedupeLimit: number;
  private tail: Promise<void> = Promise.resolve();
  private pending = new Map<string, Promise<SacredRelicRunResult>>();
  private completed = new Map<string, SacredRelicRunResult>();

  constructor(options: SacredRelicManagerOptions = {}) {
    this.reducedMotionSetting = options.reducedMotion ?? false;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? defaultWait;
    this.onPhase = options.onPhase;
    this.dedupeLimit = Number.isSafeInteger(options.dedupeLimit) && Number(options.dedupeLimit) > 0
      ? Number(options.dedupeLimit)
      : 1024;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get isIdle(): boolean {
    return this.pending.size === 0;
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.reducedMotionSetting = reducedMotion;
  }

  clearDedupe(): void {
    this.completed.clear();
  }

  async waitForIdle(): Promise<void> {
    await this.tail;
  }

  enqueue(event: TreeWishEvent): Promise<SacredRelicRunResult> {
    const key = eventKey(event);
    const pendingResult = this.pending.get(key);
    if (pendingResult) return pendingResult;
    const completedResult = this.completed.get(key);
    if (completedResult) return Promise.resolve(completedResult);

    const run = this.tail.then(() => this.runEvent(event));
    this.pending.set(key, run);
    this.tail = run.then(
      (result) => {
        this.pending.delete(key);
        this.rememberCompleted(key, result);
      },
      () => {
        this.pending.delete(key);
      },
    );
    return run;
  }

  enqueueAll(events: readonly TreeWishEvent[]): Promise<readonly SacredRelicRunResult[]> {
    return Promise.all(events.map((event) => this.enqueue(event)));
  }

  private usesReducedMotion(): boolean {
    return typeof this.reducedMotionSetting === "function"
      ? this.reducedMotionSetting()
      : this.reducedMotionSetting;
  }

  private rememberCompleted(key: string, result: SacredRelicRunResult): void {
    this.completed.set(key, result);
    while (this.completed.size > this.dedupeLimit) {
      const oldestKey = this.completed.keys().next().value;
      if (typeof oldestKey !== "string") break;
      this.completed.delete(oldestKey);
    }
  }

  private async runEvent(event: TreeWishEvent): Promise<SacredRelicRunResult> {
    const relic = SACRED_RELIC_BY_ID[event.relicId];
    if (!relic) throw new TypeError(`Unknown sacred relic: ${String(event.relicId)}`);
    const reducedMotion = this.usesReducedMotion();
    const timeline = event.absorbs
      ? sacredRelicTimeline(reducedMotion)
      : Object.freeze([Object.freeze({
          phase: "arrive" as const,
          durationMs: reducedMotion ? 0 : SACRED_RELIC_TIMELINE.arrive,
          startOffsetMs: 0,
          endOffsetMs: reducedMotion ? 0 : SACRED_RELIC_TIMELINE.arrive,
        })]);
    const startedAt = this.now();
    const phases: SacredRelicPhaseExecution[] = [];

    for (const step of timeline) {
      const execution = Object.freeze({
        ...step,
        event,
        relic,
        effect: sacredRelicEffect(relic, event, step.phase),
        startedAt: this.now(),
      });
      phases.push(execution);
      await this.onPhase?.(execution);
      await this.wait(step.durationMs, step.phase, event);
    }

    return Object.freeze({
      eventId: eventKey(event),
      relicId: relic.id,
      startedAt,
      completedAt: this.now(),
      reducedMotion,
      phases: Object.freeze(phases),
    });
  }
}

export default SacredRelicManager;
