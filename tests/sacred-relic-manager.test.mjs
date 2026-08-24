import assert from "node:assert/strict";
import test from "node:test";

import {
  SACRED_RELIC_BY_ID,
  SACRED_RELIC_TIMELINE,
  SACRED_RELICS,
  SacredRelicManager,
  sacredRelicEffect,
  sacredRelicForKind,
  sacredRelicTimeline,
} from "../app/lib/sacred-relic-manager.ts";

function queueEvent(eventId, relicId, kind, outgoingKind = kind, incomingKind = kind) {
  const pool = relicId === "mirror" ? "red-knot" : relicId;
  return {
    eventId,
    sequence: 0,
    type: "handoff",
    pool,
    relicId,
    kind: outgoingKind,
    outgoingKind,
    incomingKind,
    outgoing: null,
    incoming: null,
    outgoingSlot: null,
    incomingSlot: null,
    slot: null,
    absorbs: true,
    goldenDeparture: outgoingKind === "golden",
  };
}

test("three sacred relic configs expose stable positions, labels, and accepted kinds", () => {
  assert.equal(SACRED_RELICS.length, 3);
  assert.deepEqual(SACRED_RELICS.map((relic) => relic.id), ["flower", "mirror", "lantern"]);
  assert.deepEqual(SACRED_RELIC_BY_ID.flower.position, { topPercent: 18, leftPercent: 28 });
  assert.deepEqual(SACRED_RELIC_BY_ID.mirror.position, { topPercent: 62, leftPercent: 32 });
  assert.deepEqual(SACRED_RELIC_BY_ID.lantern.position, { topPercent: 22, leftPercent: 72 });
  assert.deepEqual(SACRED_RELIC_BY_ID.flower.accepts, ["blossom", "golden"]);
  assert.deepEqual(SACRED_RELIC_BY_ID.mirror.accepts, ["red-knot"]);
  assert.deepEqual(SACRED_RELIC_BY_ID.lantern.accepts, ["lantern"]);
  assert.equal(SACRED_RELIC_BY_ID.flower.book, "万愿花册");
  assert.equal(SACRED_RELIC_BY_ID.mirror.book, "同心祈愿谱");
  assert.equal(SACRED_RELIC_BY_ID.lantern.book, "长明仙录");
  assert.equal(sacredRelicForKind("blossom").id, "flower");
  assert.equal(sacredRelicForKind("golden").id, "flower");
  assert.equal(sacredRelicForKind("red-knot").id, "mirror");
  assert.equal(sacredRelicForKind("lantern").id, "lantern");
});

test("the normal handoff timeline is exactly 1200ms + 600ms + 1000ms", () => {
  assert.deepEqual(SACRED_RELIC_TIMELINE, {
    leave: 1200,
    absorb: 600,
    arrive: 1000,
    total: 2800,
  });
  assert.deepEqual(sacredRelicTimeline(), [
    { phase: "leave", durationMs: 1200, startOffsetMs: 0, endOffsetMs: 1200 },
    { phase: "absorb", durationMs: 600, startOffsetMs: 1200, endOffsetMs: 1800 },
    { phase: "arrive", durationMs: 1000, startOffsetMs: 1800, endOffsetMs: 2800 },
  ]);
  assert.deepEqual(sacredRelicTimeline(true), [
    { phase: "leave", durationMs: 0, startOffsetMs: 0, endOffsetMs: 0 },
    { phase: "absorb", durationMs: 0, startOffsetMs: 0, endOffsetMs: 0 },
    { phase: "arrive", durationMs: 0, startOffsetMs: 0, endOffsetMs: 0 },
  ]);
});

test("execution preserves strict phase order and planned elapsed time", async () => {
  let clock = 100;
  const waits = [];
  const phaseCalls = [];
  const manager = new SacredRelicManager({
    now: () => clock,
    onPhase(execution) {
      phaseCalls.push({
        phase: execution.phase,
        startedAt: execution.startedAt,
        effect: execution.effect,
      });
    },
    wait(durationMs, phase) {
      waits.push({ phase, durationMs });
      clock += durationMs;
    },
  });

  const event = queueEvent("flower-handoff-1", "flower", "blossom");
  const result = await manager.enqueue(event);

  assert.equal(result.startedAt, 100);
  assert.equal(result.completedAt, 2900);
  assert.equal(result.completedAt - result.startedAt, 2800);
  assert.deepEqual(waits, [
    { phase: "leave", durationMs: 1200 },
    { phase: "absorb", durationMs: 600 },
    { phase: "arrive", durationMs: 1000 },
  ]);
  assert.deepEqual(phaseCalls.map(({ phase, startedAt }) => ({ phase, startedAt })), [
    { phase: "leave", startedAt: 100 },
    { phase: "absorb", startedAt: 1300 },
    { phase: "arrive", startedAt: 1900 },
  ]);
  assert.deepEqual(result.phases.map((phase) => phase.effect), [
    "pink-gold-stream",
    "water-ripple-plus-one",
    "petal-bloom",
  ]);
});

test("an empty-slot arrival blooms directly for 1000ms without a false absorption", async () => {
  let clock = 0;
  const phases = [];
  const event = {
    ...queueEvent("direct-arrival", "flower", "blossom", null, "blossom"),
    type: "arrival",
    kind: "blossom",
    outgoingKind: null,
    absorbs: false,
  };
  const manager = new SacredRelicManager({
    now: () => clock,
    onPhase(execution) {
      phases.push(execution.phase);
    },
    wait(durationMs) {
      clock += durationMs;
    },
  });

  const result = await manager.enqueue(event);
  assert.deepEqual(phases, ["arrive"]);
  assert.equal(result.completedAt - result.startedAt, 1000);
  assert.deepEqual(result.phases.map((phase) => phase.effect), ["petal-bloom"]);
});

test("the queue deduplicates pending and completed events while preserving FIFO order", async () => {
  let clock = 0;
  const starts = [];
  const manager = new SacredRelicManager({
    now: () => clock,
    onPhase(execution) {
      if (execution.phase === "leave") starts.push(execution.event.eventId);
    },
    wait(durationMs) {
      clock += durationMs;
    },
  });
  const flower = queueEvent("event-flower", "flower", "blossom");
  const mirror = queueEvent("event-mirror", "mirror", "red-knot");
  const lantern = queueEvent("event-lantern", "lantern", "lantern");

  const first = manager.enqueue(flower);
  const second = manager.enqueue(mirror);
  const duplicatePending = manager.enqueue(flower);
  const third = manager.enqueue(lantern);
  assert.strictEqual(duplicatePending, first);
  assert.equal(manager.pendingCount, 3);

  const [firstResult, secondResult, duplicateResult, thirdResult] = await Promise.all([
    first,
    second,
    duplicatePending,
    third,
  ]);
  assert.strictEqual(duplicateResult, firstResult);
  assert.deepEqual(starts, ["event-flower", "event-mirror", "event-lantern"]);
  assert.equal(firstResult.startedAt, 0);
  assert.equal(secondResult.startedAt, 2800);
  assert.equal(thirdResult.startedAt, 5600);
  assert.equal(manager.pendingCount, 0);
  assert.equal(manager.isIdle, true);

  const callsBeforeCompletedDuplicate = starts.length;
  const duplicateCompleted = await manager.enqueue(flower);
  assert.strictEqual(duplicateCompleted, firstResult);
  assert.equal(starts.length, callsBeforeCompletedDuplicate);
});

test("each relic selects its dedicated flow and golden departures receive phoenix dawn", () => {
  const ordinary = queueEvent("ordinary", "flower", "blossom");
  const golden = queueEvent("golden", "flower", "golden", "golden", "blossom");
  const redKnot = queueEvent("red", "mirror", "red-knot");
  const lantern = queueEvent("lamp", "lantern", "lantern");

  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.flower, ordinary, "leave"), "pink-gold-stream");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.flower, golden, "leave"), "golden-phoenix-tail");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.flower, golden, "absorb"), "golden-dawn-plus-one");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.mirror, redKnot, "leave"), "red-gold-ribbon-dragon");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.mirror, redKnot, "absorb"), "cinnabar-jade-ripple-plus-one");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.lantern, lantern, "leave"), "warm-firefly-orb");
  assert.equal(sacredRelicEffect(SACRED_RELIC_BY_ID.lantern, lantern, "arrive"), "firefly-scatter");
});

test("reduced motion keeps all semantic phases and settles without elapsed animation time", async () => {
  let clock = 500;
  const waits = [];
  const phases = [];
  const manager = new SacredRelicManager({
    reducedMotion: true,
    now: () => clock,
    onPhase(execution) {
      phases.push(execution.phase);
    },
    wait(durationMs) {
      waits.push(durationMs);
      clock += durationMs;
    },
  });

  const result = await manager.enqueue(queueEvent("reduced", "lantern", "lantern"));
  assert.equal(result.reducedMotion, true);
  assert.deepEqual(phases, ["leave", "absorb", "arrive"]);
  assert.deepEqual(waits, [0, 0, 0]);
  assert.equal(result.startedAt, 500);
  assert.equal(result.completedAt, 500);
  assert.deepEqual(result.phases.map((phase) => phase.durationMs), [0, 0, 0]);
});
