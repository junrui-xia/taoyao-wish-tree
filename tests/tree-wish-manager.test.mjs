import assert from "node:assert/strict";
import test from "node:test";

import {
  TREE_WISH_DESIGN_SPACE,
  TREE_WISH_SLOT_CAPACITY,
  TREE_WISH_SLOTS,
  TreeWishManager,
  sacredRelicForWishKind,
  wishPoolForKind,
} from "../app/lib/tree-wish-manager.ts";

function wish(id, kind = "blossom", ordinal = Number(id.match(/\d+/)?.[0] ?? 0)) {
  return {
    id,
    kind,
    createdAt: new Date(Date.UTC(2026, 7, 24, 0, ordinal)).toISOString(),
    seed: ordinal,
  };
}

function ids(prefix, count, kind = "blossom", start = 1) {
  return Array.from({ length: count }, (_, index) =>
    wish(`${prefix}${String(index + start).padStart(2, "0")}`, kind, index + start));
}

function group(result, pool) {
  return result.placements.filter((placement) => placement.pool === pool);
}

test("the fixed 18/8/6 slot catalog is responsive, bounded, and collision-free", () => {
  assert.deepEqual(TREE_WISH_SLOT_CAPACITY, {
    flower: 18,
    "red-knot": 8,
    lantern: 6,
  });
  assert.equal(TREE_WISH_SLOTS.flower.length, 18);
  assert.equal(TREE_WISH_SLOTS["red-knot"].length, 8);
  assert.equal(TREE_WISH_SLOTS.lantern.length, 6);

  const slots = Object.values(TREE_WISH_SLOTS).flat();
  assert.equal(new Set(slots.map((slot) => slot.id)).size, 32);
  assert.equal(TREE_WISH_SLOTS.flower.filter((slot) => slot.core).length, 6);
  assert.ok(TREE_WISH_SLOTS["red-knot"].every((slot) => slot.anchor === "branch-bottom"));
  assert.equal(TREE_WISH_SLOTS.lantern.at(-1).anchor, "eave");

  for (const slot of slots) {
    assert.ok(slot.x >= 0 && slot.x <= TREE_WISH_DESIGN_SPACE.width);
    assert.ok(slot.y >= 0 && slot.y <= TREE_WISH_DESIGN_SPACE.height);
    assert.equal(slot.percent.x, slot.leftPercent);
    assert.equal(slot.percent.y, slot.topPercent);
    assert.ok(slot.leftPercent >= 0 && slot.leftPercent <= 100);
    assert.ok(slot.topPercent >= 0 && slot.topPercent <= 100);
  }

  for (let leftIndex = 0; leftIndex < slots.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < slots.length; rightIndex += 1) {
      const left = slots[leftIndex];
      const right = slots[rightIndex];
      const distance = Math.hypot(left.x - right.x, left.y - right.y);
      assert.ok(
        distance >= left.collisionRadius + right.collisionRadius,
        `${left.id} overlaps ${right.id}: ${distance.toFixed(2)}`,
      );
    }
  }
});

test("first reconciliation silently hydrates only the newest capacity of every pool", () => {
  const manager = new TreeWishManager();
  const flowers = [
    ...ids("b", 18, "blossom"),
    ...ids("g", 5, "golden", 30),
  ];
  const redKnots = ids("r", 11, "red-knot", 50);
  const lanterns = ids("l", 9, "lantern", 70);
  const result = manager.reconcile([...flowers, ...redKnots, ...lanterns]);

  assert.equal(manager.isHydrated, true);
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.relocations, []);
  assert.equal(group(result, "flower").length, 18);
  assert.equal(group(result, "red-knot").length, 8);
  assert.equal(group(result, "lantern").length, 6);
  assert.equal(new Set(result.placements.map((placement) => placement.slotId)).size, 32);

  const visibleGold = group(result, "flower").filter((placement) => placement.kind === "golden");
  assert.equal(visibleGold.length, 5);
  assert.ok(visibleGold.every((placement) => placement.slot.core));
  assert.ok(!result.placements.some((placement) => placement.wishId === "b01"));
  assert.ok(!result.placements.some((placement) => placement.wishId === "r50"));
  assert.ok(!result.placements.some((placement) => placement.wishId === "l70"));
});

test("a full flower pool performs FIFO handoff into the exact vacated slot", () => {
  const manager = new TreeWishManager();
  const blossoms = ids("b", 18);
  const redKnot = wish("r01", "red-knot", 1);
  const hydrated = manager.reconcile([...blossoms, redKnot]);
  const oldestPlacement = hydrated.placements.find((placement) => placement.wishId === "b01");
  const redSlot = hydrated.placements.find((placement) => placement.wishId === "r01")?.slotId;
  assert.ok(oldestPlacement);

  const newest = wish("b19", "blossom", 19);
  const result = manager.reconcile([...blossoms, newest, redKnot]);

  assert.equal(result.events.length, 1);
  const [event] = result.events;
  assert.equal(event.type, "handoff");
  assert.equal(event.absorbs, true);
  assert.equal(event.relicId, "flower");
  assert.equal(event.outgoing?.wishId, "b01");
  assert.equal(event.incoming?.wishId, "b19");
  assert.equal(event.outgoingSlot?.id, oldestPlacement.slotId);
  assert.equal(event.incomingSlot?.id, oldestPlacement.slotId);
  assert.equal(event.slot?.id, oldestPlacement.slotId);
  assert.ok(!result.placements.some((placement) => placement.wishId === "b01"));
  assert.ok(result.placements.some((placement) => placement.wishId === "b19"));
  assert.equal(result.placements.find((placement) => placement.wishId === "r01")?.slotId, redSlot);

  const idempotent = manager.reconcile([...blossoms, newest, redKnot]);
  assert.deepEqual(idempotent.events, []);
  assert.deepEqual(idempotent.relocations, []);
});

test("preview leaves a cold manager unhydrated and does not consume unseen wishes", () => {
  const manager = new TreeWishManager();
  const snapshot = ids("b", 3);

  const preview = manager.preview(snapshot);

  assert.equal(manager.isHydrated, false);
  assert.deepEqual(manager.placements, []);
  assert.deepEqual(preview.events, []);

  const hydrated = manager.reconcile(snapshot);
  assert.deepEqual(hydrated.events, []);
  assert.deepEqual(
    hydrated.placements.map((placement) => [placement.wishId, placement.slotId]),
    preview.placements.map((placement) => [placement.wishId, placement.slotId]),
  );
});

test("preview matches a later full-pool commit without replacing the live oldest wish", () => {
  const manager = new TreeWishManager();
  const blossoms = ids("b", 18);
  const hydrated = manager.reconcile(blossoms);
  const oldestPlacement = hydrated.placements.find((placement) => placement.wishId === "b01");
  assert.ok(oldestPlacement);

  const liveBefore = manager.placements.map((placement) => [placement.wishId, placement.slotId]);
  const golden = wish("g19", "golden", 19);
  const nextSnapshot = [...blossoms, golden];
  const preview = manager.preview(nextSnapshot);

  assert.equal(manager.isHydrated, true);
  assert.deepEqual(manager.placements.map((placement) => [placement.wishId, placement.slotId]), liveBefore);
  assert.ok(manager.placements.some((placement) => placement.wishId === "b01"));
  assert.ok(!preview.placements.some((placement) => placement.wishId === "b01"));
  assert.equal(preview.placements.find((placement) => placement.wishId === "g19")?.slot.core, true);
  assert.equal(preview.relocations.length, 1);
  assert.deepEqual(preview.events, []);

  const committed = manager.reconcile(nextSnapshot);
  assert.equal(committed.events.length, 1);
  assert.equal(committed.events[0].type, "handoff");
  assert.equal(committed.events[0].outgoing?.wishId, "b01");
  assert.equal(committed.events[0].incoming?.wishId, "g19");
  assert.deepEqual(
    committed.placements.map((placement) => [placement.wishId, placement.slotId]),
    preview.placements.map((placement) => [placement.wishId, placement.slotId]),
  );
  assert.deepEqual(
    committed.relocations.map((relocation) => [relocation.wishId, relocation.from.id, relocation.to.id]),
    preview.relocations.map((relocation) => [relocation.wishId, relocation.from.id, relocation.to.id]),
  );
});

test("golden wishes keep FIFO membership while preempting the best core slot", () => {
  const manager = new TreeWishManager();
  const blossoms = ids("b", 18);
  manager.reconcile(blossoms);

  const golden = wish("g19", "golden", 19);
  const result = manager.reconcile([...blossoms, golden]);
  const [event] = result.events;

  assert.equal(event.type, "handoff");
  assert.equal(event.outgoing?.wishId, "b01", "golden priority must not bypass FIFO");
  assert.equal(event.incoming?.wishId, "g19");
  assert.equal(event.incomingSlot?.core, true);
  assert.equal(event.incomingSlot?.priority, 0);
  assert.equal(event.goldenDeparture, false);
  assert.equal(result.relocations.length, 1);
  assert.equal(result.relocations[0].to.id, event.outgoingSlot?.id);
  assert.equal(result.relocations[0].from.id, event.incomingSlot?.id);
  assert.equal(result.relocations[0].kind, "blossom");

  const nextBlossom = wish("b20", "blossom", 20);
  const next = manager.reconcile([...blossoms, golden, nextBlossom]);
  assert.equal(next.events[0].outgoing?.wishId, "b02");
  assert.equal(next.events[0].incoming?.wishId, "b20");
  assert.equal(next.placements.find((placement) => placement.wishId === "g19")?.slot.core, true);
});

test("multiple external arrivals are emitted oldest-first and handed off without gaps", () => {
  const manager = new TreeWishManager();
  const oldestFirst = ids("b", 18).map(({ id, kind, seed }) => ({ id, kind, seed }));
  const newestFirst = [...oldestFirst].reverse();
  manager.reconcile(newestFirst);

  const b19 = { id: "b19", kind: "blossom", seed: 19 };
  const b20 = { id: "b20", kind: "blossom", seed: 20 };
  const result = manager.reconcile([b20, b19, ...newestFirst]);

  assert.deepEqual(result.events.map((event) => event.incoming?.wishId), ["b19", "b20"]);
  assert.deepEqual(result.events.map((event) => event.outgoing?.wishId), ["b01", "b02"]);
  for (const event of result.events) {
    assert.equal(event.type, "handoff");
    assert.equal(event.outgoingSlot?.id, event.incomingSlot?.id);
  }
  assert.equal(group(result, "flower").length, 18);
});

test("FIFO replacement is isolated to the matching kind pool", () => {
  const manager = new TreeWishManager();
  const blossoms = ids("b", 4);
  const redKnots = ids("r", 8, "red-knot", 30);
  const lanterns = ids("l", 6, "lantern", 60);
  const hydrated = manager.reconcile([...blossoms, ...redKnots, ...lanterns]);
  const unaffected = new Map(
    hydrated.placements
      .filter((placement) => placement.pool !== "red-knot")
      .map((placement) => [placement.wishId, placement.slotId]),
  );

  const nextRedKnot = wish("r39", "red-knot", 39);
  const result = manager.reconcile([...blossoms, ...redKnots, nextRedKnot, ...lanterns]);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].relicId, "mirror");
  assert.equal(result.events[0].outgoing?.wishId, "r30");
  assert.equal(result.events[0].incoming?.wishId, "r39");
  for (const [wishId, slotId] of unaffected) {
    assert.equal(result.placements.find((placement) => placement.wishId === wishId)?.slotId, slotId);
  }
});

test("red-knot and lantern previews commit one FIFO handoff and never replay it", () => {
  const scenarios = [
    {
      kind: "red-knot",
      pool: "red-knot",
      relicId: "mirror",
      prefix: "r",
      capacity: 8,
      incomingId: "r09",
    },
    {
      kind: "lantern",
      pool: "lantern",
      relicId: "lantern",
      prefix: "l",
      capacity: 6,
      incomingId: "l07",
    },
  ];

  for (const scenario of scenarios) {
    const manager = new TreeWishManager();
    const residentWishes = ids(scenario.prefix, scenario.capacity, scenario.kind);
    const hydrated = manager.reconcile(residentWishes);
    const oldestId = `${scenario.prefix}01`;
    const oldestPlacement = hydrated.placements.find((placement) => placement.wishId === oldestId);
    assert.ok(oldestPlacement, `${scenario.kind} oldest placement should exist`);
    const liveBefore = manager.placements.map((placement) => [placement.wishId, placement.slotId]);
    const incomingWish = wish(scenario.incomingId, scenario.kind, scenario.capacity + 1);
    const nextSnapshot = [...residentWishes, incomingWish];

    const firstPreview = manager.preview(nextSnapshot);
    const secondPreview = manager.preview(nextSnapshot);
    assert.deepEqual(manager.placements.map((placement) => [placement.wishId, placement.slotId]), liveBefore);
    assert.ok(manager.placements.some((placement) => placement.wishId === oldestId));
    assert.ok(!manager.placements.some((placement) => placement.wishId === scenario.incomingId));
    assert.deepEqual(firstPreview.events, []);
    assert.deepEqual(secondPreview.events, []);
    assert.deepEqual(
      secondPreview.placements.map((placement) => [placement.wishId, placement.slotId]),
      firstPreview.placements.map((placement) => [placement.wishId, placement.slotId]),
    );
    assert.ok(!firstPreview.placements.some((placement) => placement.wishId === oldestId));
    assert.equal(
      firstPreview.placements.find((placement) => placement.wishId === scenario.incomingId)?.slotId,
      oldestPlacement.slotId,
    );

    const committed = manager.reconcile(nextSnapshot);
    assert.equal(committed.events.length, 1);
    const [event] = committed.events;
    assert.equal(event.type, "handoff");
    assert.equal(event.pool, scenario.pool);
    assert.equal(event.relicId, scenario.relicId);
    assert.equal(event.outgoing?.wishId, oldestId);
    assert.equal(event.incoming?.wishId, scenario.incomingId);
    assert.equal(event.outgoingSlot?.id, oldestPlacement.slotId);
    assert.equal(event.incomingSlot?.id, oldestPlacement.slotId);
    assert.deepEqual(
      committed.placements.map((placement) => [placement.wishId, placement.slotId]),
      firstPreview.placements.map((placement) => [placement.wishId, placement.slotId]),
    );

    const repeated = manager.reconcile(nextSnapshot);
    assert.deepEqual(repeated.events, []);
    assert.deepEqual(repeated.relocations, []);
    assert.deepEqual(
      repeated.placements.map((placement) => [placement.wishId, placement.slotId]),
      committed.placements.map((placement) => [placement.wishId, placement.slotId]),
    );
  }
});

test("animate false commits a snapshot without replaying it later", () => {
  const manager = new TreeWishManager();
  manager.reconcile(ids("b", 2));
  const silentlyAdded = [...ids("b", 2), wish("b03", "blossom", 3)];
  const silent = manager.reconcile(silentlyAdded, { animate: false });
  assert.deepEqual(silent.events, []);
  assert.ok(silent.placements.some((placement) => placement.wishId === "b03"));
  assert.deepEqual(manager.reconcile(silentlyAdded).events, []);
});

test("kind routing remains a stable public integration contract", () => {
  assert.equal(wishPoolForKind("blossom"), "flower");
  assert.equal(wishPoolForKind("golden"), "flower");
  assert.equal(wishPoolForKind("red-knot"), "red-knot");
  assert.equal(wishPoolForKind("lantern"), "lantern");
  assert.equal(sacredRelicForWishKind("blossom"), "flower");
  assert.equal(sacredRelicForWishKind("golden"), "flower");
  assert.equal(sacredRelicForWishKind("red-knot"), "mirror");
  assert.equal(sacredRelicForWishKind("lantern"), "lantern");
});
