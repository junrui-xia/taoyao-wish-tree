import assert from "node:assert/strict";
import test from "node:test";

import {
  WISH_CEREMONY_DURATION_MS,
  WISH_CEREMONY_TIMELINES,
  wishCeremonyDuration,
  wishCeremonyStateAt,
  wishCeremonyTimeline,
} from "../app/lib/wish-ceremony.ts";

const EXPECTED_TIMELINES = {
  blossom: [
    { phase: "gather", durationMs: 700, startOffsetMs: 0, endOffsetMs: 700 },
    { phase: "fly", durationMs: 1100, startOffsetMs: 700, endOffsetMs: 1800 },
    { phase: "bloom", durationMs: 1000, startOffsetMs: 1800, endOffsetMs: 2800 },
  ],
  golden: [
    { phase: "gather", durationMs: 700, startOffsetMs: 0, endOffsetMs: 700 },
    { phase: "fly", durationMs: 1100, startOffsetMs: 700, endOffsetMs: 1800 },
    { phase: "bloom", durationMs: 1000, startOffsetMs: 1800, endOffsetMs: 2800 },
  ],
  "red-knot": [
    { phase: "weave", durationMs: 700, startOffsetMs: 0, endOffsetMs: 700 },
    { phase: "jade", durationMs: 500, startOffsetMs: 700, endOffsetMs: 1200 },
    { phase: "attach", durationMs: 600, startOffsetMs: 1200, endOffsetMs: 1800 },
  ],
  lantern: [
    { phase: "ignite", durationMs: 600, startOffsetMs: 0, endOffsetMs: 600 },
    { phase: "frame", durationMs: 600, startOffsetMs: 600, endOffsetMs: 1200 },
    { phase: "rise", durationMs: 800, startOffsetMs: 1200, endOffsetMs: 2000 },
  ],
};

const KINDS = Object.keys(EXPECTED_TIMELINES);

test("flower, red-knot, and lantern ceremonies expose exact production timelines", () => {
  for (const kind of KINDS) {
    assert.deepEqual(WISH_CEREMONY_TIMELINES[kind], EXPECTED_TIMELINES[kind]);
  }
  assert.deepEqual(WISH_CEREMONY_DURATION_MS, {
    blossom: 2800,
    golden: 2800,
    "red-knot": 1800,
    lantern: 2000,
  });
  assert.deepEqual(WISH_CEREMONY_TIMELINES.golden, WISH_CEREMONY_TIMELINES.blossom);
});

test("every ceremony is continuous and its duration is derived from its final offset", () => {
  for (const kind of KINDS) {
    const timeline = wishCeremonyTimeline(kind);
    assert.equal(timeline[0].startOffsetMs, 0);
    timeline.forEach((step, index) => {
      assert.ok(step.durationMs > 0);
      assert.equal(step.endOffsetMs - step.startOffsetMs, step.durationMs);
      if (index > 0) assert.equal(step.startOffsetMs, timeline[index - 1].endOffsetMs);
    });
    const finalOffset = timeline.at(-1).endOffsetMs;
    assert.equal(WISH_CEREMONY_DURATION_MS[kind], finalOffset);
    assert.equal(wishCeremonyDuration(kind), finalOffset);
  }
});

test("state selection changes on the exact millisecond boundaries", () => {
  const cases = {
    blossom: [[0, "gather"], [699, "gather"], [700, "fly"], [1799, "fly"], [1800, "bloom"], [2799, "bloom"], [2800, "complete"]],
    golden: [[0, "gather"], [699, "gather"], [700, "fly"], [1799, "fly"], [1800, "bloom"], [2799, "bloom"], [2800, "complete"]],
    "red-knot": [[0, "weave"], [699, "weave"], [700, "jade"], [1199, "jade"], [1200, "attach"], [1799, "attach"], [1800, "complete"]],
    lantern: [[0, "ignite"], [599, "ignite"], [600, "frame"], [1199, "frame"], [1200, "rise"], [1999, "rise"], [2000, "complete"]],
  };

  for (const [kind, boundaries] of Object.entries(cases)) {
    for (const [elapsedMs, expectedState] of boundaries) {
      assert.equal(wishCeremonyStateAt(kind, elapsedMs), expectedState, `${kind} at ${elapsedMs}ms`);
    }
    assert.equal(wishCeremonyStateAt(kind, -1), boundaries[0][1]);
    assert.equal(wishCeremonyStateAt(kind, Number.POSITIVE_INFINITY), "complete");
  }
});

test("reduced motion preserves semantic phase order but settles immediately", () => {
  for (const kind of KINDS) {
    const normal = wishCeremonyTimeline(kind);
    const reduced = wishCeremonyTimeline(kind, true);
    assert.deepEqual(reduced.map((step) => step.phase), normal.map((step) => step.phase));
    assert.ok(reduced.every((step) =>
      step.durationMs === 0 && step.startOffsetMs === 0 && step.endOffsetMs === 0));
    assert.equal(wishCeremonyDuration(kind, true), 0);
    assert.equal(wishCeremonyStateAt(kind, 0, true), "complete");
    assert.equal(wishCeremonyStateAt(kind, 1000, true), "complete");
  }
});
