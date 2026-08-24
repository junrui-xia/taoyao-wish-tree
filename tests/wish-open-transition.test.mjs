import assert from "node:assert/strict";
import test from "node:test";

import {
  WISH_OPEN_TRANSITION_SPECS,
  normalizeWishOpenTarget,
  shouldAttemptWishOpenAudio,
  wishOpenParticleMotion,
  wishOpenTransitionDuration,
  wishOpenTransitionSpec,
} from "../app/lib/wish-open-transition.ts";

const KINDS = ["blossom", "golden", "red-knot", "lantern"];

test("each wish kind exposes its own bounded opening transition", () => {
  assert.deepEqual(WISH_OPEN_TRANSITION_SPECS.blossom, {
    durationMs: 520,
    desktopParticleCount: 8,
    mobileParticleCount: 6,
    trackCount: 0,
    vignetteDurationMs: 0,
    brightness: 1,
  });
  assert.equal(WISH_OPEN_TRANSITION_SPECS.golden.durationMs, 1_420);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.golden.desktopParticleCount, 24);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.golden.mobileParticleCount, 20);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.golden.vignetteDurationMs, 450);
  assert.equal(WISH_OPEN_TRANSITION_SPECS["red-knot"].trackCount, 2);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.lantern.desktopParticleCount, 12);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.lantern.mobileParticleCount, 10);
  assert.equal(WISH_OPEN_TRANSITION_SPECS.lantern.brightness, 1.8);
  for (const kind of KINDS) assert.ok(Object.isFrozen(WISH_OPEN_TRANSITION_SPECS[kind]));
});

test("compact and reduced-motion projections preserve hard limits", () => {
  assert.equal(wishOpenTransitionSpec("blossom", { compact: true }).desktopParticleCount, 6);
  assert.equal(wishOpenTransitionSpec("golden", { compact: true }).desktopParticleCount, 20);
  assert.equal(wishOpenTransitionSpec("lantern", { compact: true }).desktopParticleCount, 10);
  for (const kind of KINDS) {
    const reduced = wishOpenTransitionSpec(kind, { reducedMotion: true });
    assert.equal(reduced.durationMs, 0);
    assert.equal(reduced.desktopParticleCount, 0);
    assert.equal(reduced.mobileParticleCount, 0);
    assert.equal(wishOpenTransitionDuration(kind, true), 0);
    assert.equal(wishOpenTransitionDuration(kind), WISH_OPEN_TRANSITION_SPECS[kind].durationMs);
  }
});

test("particle motion is deterministic, finite, and outward-bound", () => {
  for (const kind of ["blossom", "golden", "lantern"]) {
    const count = WISH_OPEN_TRANSITION_SPECS[kind].desktopParticleCount;
    for (let index = 0; index < count; index += 1) {
      const first = wishOpenParticleMotion(kind, index);
      const second = wishOpenParticleMotion(kind, index);
      assert.deepEqual(first, second);
      assert.ok(Number.isFinite(first.angleDeg));
      assert.ok(first.distancePx >= 50 && first.distancePx <= 180);
      assert.ok(first.delayMs >= 0 && first.delayMs <= 132);
      assert.ok(first.sizePx >= 3 && first.sizePx <= 9);
    }
  }
  for (let index = 0; index < WISH_OPEN_TRANSITION_SPECS.blossom.desktopParticleCount; index += 1) {
    assert.ok(wishOpenParticleMotion("blossom", index).travelYPx > 0, "petals retain a downward fall");
  }
  for (let index = 0; index < WISH_OPEN_TRANSITION_SPECS.lantern.desktopParticleCount; index += 1) {
    const motion = wishOpenParticleMotion("lantern", index);
    assert.ok(motion.travelYPx < 0, "fireflies rise");
    assert.equal(Math.sign(motion.curveXPx), Math.sign(motion.travelXPx) * -1, "fireflies bend across their upward path");
  }
});

test("the extended golden particles remain animated until the modal handoff", () => {
  const delays = Array.from(
    { length: WISH_OPEN_TRANSITION_SPECS.golden.desktopParticleCount },
    (_, index) => wishOpenParticleMotion("golden", index).delayMs,
  );
  const visualTailMs = 200 + 1_120 + Math.max(...delays);
  assert.equal(visualTailMs, 1_416);
  assert.ok(visualTailMs <= WISH_OPEN_TRANSITION_SPECS.golden.durationMs);
  assert.ok(WISH_OPEN_TRANSITION_SPECS.golden.durationMs - visualTailMs <= 16);
});

test("invalid targets fall back without changing valid screen coordinates", () => {
  assert.deepEqual(normalizeWishOpenTarget({ x: 128.5, y: 256 }), { x: 128.5, y: 256 });
  assert.deepEqual(
    normalizeWishOpenTarget({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: 12, y: 34 }),
    { x: 12, y: 34 },
  );
});

test("audio is gated by kind, mute state, and active user interaction", () => {
  for (const kind of ["golden", "red-knot"]) {
    assert.equal(shouldAttemptWishOpenAudio({ kind, muted: false, userActivated: true }), true);
    assert.equal(shouldAttemptWishOpenAudio({ kind, muted: true, userActivated: true }), false);
    assert.equal(shouldAttemptWishOpenAudio({ kind, muted: false, userActivated: false }), false);
  }
  assert.equal(shouldAttemptWishOpenAudio({ kind: "blossom", muted: false, userActivated: true }), false);
  assert.equal(shouldAttemptWishOpenAudio({ kind: "lantern", muted: false, userActivated: true }), false);
});
