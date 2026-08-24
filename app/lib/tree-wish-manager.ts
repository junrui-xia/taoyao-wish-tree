export type WishKind = "blossom" | "golden" | "red-knot" | "lantern";

export type WishPool = "flower" | "red-knot" | "lantern";

export type SacredRelicId = "flower" | "mirror" | "lantern";

export type TreeWishEventType =
  | "arrival"
  | "handoff"
  | "refill"
  | "departure";

export interface TreeWishSnapshotItem {
  id: string;
  kind: WishKind;
  createdAt?: string | number;
  seed?: number | string;
}

export interface TreeWishSlot {
  id: string;
  pool: WishPool;
  index: number;
  x: number;
  y: number;
  percent: Readonly<{ x: number; y: number }>;
  leftPercent: number;
  topPercent: number;
  core: boolean;
  priority: number;
  collisionRadius: number;
  anchor: "canopy" | "branch-bottom" | "high-branch" | "eave";
}

export interface TreeWishPlacement {
  wishId: string;
  kind: WishKind;
  pool: WishPool;
  wish: TreeWishSnapshotItem;
  slotId: string;
  slot: TreeWishSlot;
}

export interface TreeWishRelocation {
  wishId: string;
  kind: WishKind;
  pool: WishPool;
  from: TreeWishSlot;
  to: TreeWishSlot;
}

export interface TreeWishEvent {
  eventId: string;
  sequence: number;
  type: TreeWishEventType;
  pool: WishPool;
  relicId: SacredRelicId;
  kind: WishKind;
  outgoingKind: WishKind | null;
  incomingKind: WishKind | null;
  outgoing: TreeWishPlacement | null;
  incoming: TreeWishPlacement | null;
  outgoingSlot: TreeWishSlot | null;
  incomingSlot: TreeWishSlot | null;
  slot: TreeWishSlot | null;
  absorbs: boolean;
  goldenDeparture: boolean;
}

export interface TreeWishReconcileOptions {
  animate?: boolean;
}

export interface TreeWishReconcileResult {
  placements: readonly TreeWishPlacement[];
  events: readonly TreeWishEvent[];
  relocations: readonly TreeWishRelocation[];
}

export const TREE_WISH_DESIGN_SPACE = Object.freeze({
  width: 1000,
  height: 900,
});

export const TREE_WISH_SLOT_CAPACITY = Object.freeze({
  flower: 18,
  "red-knot": 8,
  lantern: 6,
});

const POOL_ORDER: readonly WishPool[] = ["flower", "red-knot", "lantern"];

type SlotSeed = readonly [
  x: number,
  y: number,
  core: boolean,
  anchor: TreeWishSlot["anchor"],
];

function makeSlots(
  pool: WishPool,
  collisionRadius: number,
  seeds: readonly SlotSeed[],
): readonly TreeWishSlot[] {
  return Object.freeze(
    seeds.map(([x, y, core, anchor], index) => {
      const leftPercent = Number(((x / TREE_WISH_DESIGN_SPACE.width) * 100).toFixed(4));
      const topPercent = Number(((y / TREE_WISH_DESIGN_SPACE.height) * 100).toFixed(4));
      return Object.freeze({
        id: `${pool}-${String(index + 1).padStart(2, "0")}`,
        pool,
        index,
        x,
        y,
        percent: Object.freeze({ x: leftPercent, y: topPercent }),
        leftPercent,
        topPercent,
        core,
        priority: index,
        collisionRadius,
        anchor,
      });
    }),
  );
}

const FLOWER_SLOT_SEEDS: readonly SlotSeed[] = [
  [470, 120, true, "canopy"],
  [570, 135, true, "canopy"],
  [380, 145, true, "canopy"],
  [510, 205, true, "canopy"],
  [620, 215, true, "canopy"],
  [405, 225, true, "canopy"],
  [270, 105, false, "canopy"],
  [680, 95, false, "canopy"],
  [780, 145, false, "canopy"],
  [220, 190, false, "canopy"],
  [305, 275, false, "canopy"],
  [735, 250, false, "canopy"],
  [780, 315, false, "canopy"],
  [220, 330, false, "canopy"],
  [345, 350, false, "canopy"],
  [500, 320, false, "canopy"],
  [650, 340, false, "canopy"],
  [770, 390, false, "canopy"],
];

const RED_KNOT_SLOT_SEEDS: readonly SlotSeed[] = [
  [260, 430, false, "branch-bottom"],
  [365, 445, false, "branch-bottom"],
  [470, 460, false, "branch-bottom"],
  [575, 475, false, "branch-bottom"],
  [680, 465, false, "branch-bottom"],
  [760, 450, false, "branch-bottom"],
  [730, 520, false, "branch-bottom"],
  [760, 585, false, "branch-bottom"],
];

const LANTERN_SLOT_SEEDS: readonly SlotSeed[] = [
  [730, 40, false, "high-branch"],
  [780, 85, false, "high-branch"],
  [720, 175, false, "high-branch"],
  [780, 215, false, "high-branch"],
  [730, 305, false, "high-branch"],
  [740, 650, false, "eave"],
];

export const TREE_WISH_SLOTS: Readonly<Record<WishPool, readonly TreeWishSlot[]>> =
  Object.freeze({
    flower: makeSlots("flower", 22, FLOWER_SLOT_SEEDS),
    "red-knot": makeSlots("red-knot", 24, RED_KNOT_SLOT_SEEDS),
    lantern: makeSlots("lantern", 27, LANTERN_SLOT_SEEDS),
  });

export function wishPoolForKind(kind: WishKind): WishPool {
  if (kind === "blossom" || kind === "golden") return "flower";
  return kind;
}

export function sacredRelicForWishKind(kind: WishKind): SacredRelicId {
  if (kind === "blossom" || kind === "golden") return "flower";
  return kind === "red-knot" ? "mirror" : "lantern";
}

type IndexedWish = {
  wish: TreeWishSnapshotItem;
  sourceIndex: number;
  timestamp: number | null;
};

function isWishKind(value: unknown): value is WishKind {
  return value === "blossom" ||
    value === "golden" ||
    value === "red-knot" ||
    value === "lantern";
}

function timestampOf(value: TreeWishSnapshotItem["createdAt"]): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.length === 0) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function compareNewest(left: IndexedWish, right: IndexedWish): number {
  if (left.timestamp !== null && right.timestamp !== null) {
    if (left.timestamp !== right.timestamp) return right.timestamp - left.timestamp;
    const idOrder = right.wish.id.localeCompare(left.wish.id);
    if (idOrder !== 0) return idOrder;
  }
  return left.sourceIndex - right.sourceIndex;
}

function normalizeSnapshot(snapshot: readonly TreeWishSnapshotItem[]): IndexedWish[] {
  const ids = new Set<string>();
  const normalized: IndexedWish[] = [];
  snapshot.forEach((candidate, sourceIndex) => {
    if (!candidate || typeof candidate !== "object") {
      throw new TypeError(`Wish snapshot item ${sourceIndex} must be an object.`);
    }
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    if (!id) throw new TypeError(`Wish snapshot item ${sourceIndex} has no id.`);
    if (!isWishKind(candidate.kind)) {
      throw new TypeError(`Wish ${id} has an unsupported kind.`);
    }
    if (ids.has(id)) return;
    ids.add(id);
    const wish = id === candidate.id ? candidate : { ...candidate, id };
    normalized.push({ wish, sourceIndex, timestamp: timestampOf(wish.createdAt) });
  });
  return normalized.sort(compareNewest);
}

function desiredByPool(snapshot: readonly IndexedWish[]): Map<WishPool, IndexedWish[]> {
  const desired = new Map<WishPool, IndexedWish[]>(
    POOL_ORDER.map((pool) => [pool, []]),
  );
  for (const item of snapshot) {
    const pool = wishPoolForKind(item.wish.kind);
    const list = desired.get(pool);
    if (list && list.length < TREE_WISH_SLOT_CAPACITY[pool]) list.push(item);
  }
  return desired;
}

function createPlacement(
  wish: TreeWishSnapshotItem,
  slot: TreeWishSlot,
): TreeWishPlacement {
  return Object.freeze({
    wishId: wish.id,
    kind: wish.kind,
    pool: slot.pool,
    wish,
    slotId: slot.id,
    slot,
  });
}

function sortedPlacements(
  placements: ReadonlyMap<string, TreeWishPlacement>,
): readonly TreeWishPlacement[] {
  return Object.freeze(
    [...placements.values()].sort((left, right) => {
      const poolOrder = POOL_ORDER.indexOf(left.pool) - POOL_ORDER.indexOf(right.pool);
      return poolOrder || left.slot.index - right.slot.index || left.wishId.localeCompare(right.wishId);
    }),
  );
}

function assignPlacements(
  desired: ReadonlyMap<WishPool, readonly IndexedWish[]>,
  previous: ReadonlyMap<string, TreeWishPlacement>,
): {
  placements: Map<string, TreeWishPlacement>;
  relocations: readonly TreeWishRelocation[];
} {
  const placements = new Map<string, TreeWishPlacement>();
  const occupied = new Map<string, string>();
  const desiredItems = POOL_ORDER.flatMap((pool) => desired.get(pool) ?? []);

  for (const item of desiredItems) {
    const oldPlacement = previous.get(item.wish.id);
    const pool = wishPoolForKind(item.wish.kind);
    if (!oldPlacement || oldPlacement.pool !== pool || oldPlacement.slot.pool !== pool) continue;
    const placement = createPlacement(item.wish, oldPlacement.slot);
    placements.set(item.wish.id, placement);
    occupied.set(oldPlacement.slot.id, item.wish.id);
  }

  const move = (wishId: string, target: TreeWishSlot) => {
    const current = placements.get(wishId);
    if (!current) return;
    occupied.delete(current.slot.id);
    placements.set(wishId, createPlacement(current.wish, target));
    occupied.set(target.id, wishId);
  };

  for (const pool of POOL_ORDER) {
    const items = desired.get(pool) ?? [];
    const missing = items.filter((item) => !placements.has(item.wish.id));
    const orderedMissing = pool === "flower"
      ? [
          ...missing.filter((item) => item.wish.kind === "golden"),
          ...missing.filter((item) => item.wish.kind !== "golden"),
        ]
      : missing;
    for (const item of orderedMissing) {
      const slots = TREE_WISH_SLOTS[pool];
      const openSlots = slots.filter((slot) => !occupied.has(slot.id));
      const slot = item.wish.kind === "golden"
        ? openSlots.find((candidate) => candidate.core) ?? openSlots[0]
        : openSlots[0];
      if (!slot) continue;
      placements.set(item.wish.id, createPlacement(item.wish, slot));
      occupied.set(slot.id, item.wish.id);
    }
  }

  const flowerItems = desired.get("flower") ?? [];
  const flowerCoreSlots = TREE_WISH_SLOTS.flower.filter((slot) => slot.core);
  const preferredGoldenIds = flowerItems
    .filter((item) => item.wish.kind === "golden")
    .slice(0, flowerCoreSlots.length)
    .map((item) => item.wish.id);
  const preferredGoldenSet = new Set(preferredGoldenIds);

  for (const goldenId of preferredGoldenIds) {
    const golden = placements.get(goldenId);
    if (!golden || golden.slot.core) continue;
    const target = flowerCoreSlots.find((slot) => {
      const occupantId = occupied.get(slot.id);
      return !occupantId || !preferredGoldenSet.has(occupantId);
    });
    if (!target) continue;
    const occupantId = occupied.get(target.id);
    const formerGoldenSlot = golden.slot;
    if (occupantId) move(occupantId, formerGoldenSlot);
    move(goldenId, target);
  }

  const relocations = Object.freeze(
    [...placements.values()].flatMap((placement): TreeWishRelocation[] => {
      const oldPlacement = previous.get(placement.wishId);
      if (!oldPlacement || oldPlacement.slotId === placement.slotId) return [];
      return [Object.freeze({
        wishId: placement.wishId,
        kind: placement.kind,
        pool: placement.pool,
        from: oldPlacement.slot,
        to: placement.slot,
      })];
    }),
  );

  return { placements, relocations };
}

function projectSnapshot(
  snapshot: readonly TreeWishSnapshotItem[],
  previous: ReadonlyMap<string, TreeWishPlacement>,
) {
  const normalized = normalizeSnapshot(snapshot);
  const desired = desiredByPool(normalized);
  const assignment = assignPlacements(desired, previous);
  return { normalized, assignment };
}

function comparePlacementOldest(
  left: TreeWishPlacement,
  right: TreeWishPlacement,
  rankById: ReadonlyMap<string, number>,
): number {
  const leftRank = rankById.get(left.wishId) ?? Number.MAX_SAFE_INTEGER;
  const rightRank = rankById.get(right.wishId) ?? Number.MAX_SAFE_INTEGER;
  if (leftRank !== rightRank) return rightRank - leftRank;
  return left.wishId.localeCompare(right.wishId);
}

type PendingEvent = Omit<TreeWishEvent, "eventId" | "sequence">;

function pendingEvent(
  type: TreeWishEventType,
  pool: WishPool,
  outgoing: TreeWishPlacement | null,
  incoming: TreeWishPlacement | null,
  absorbs: boolean,
): PendingEvent {
  const kind = outgoing?.kind ?? incoming?.kind ?? (pool === "flower" ? "blossom" : pool);
  const outgoingSlot = outgoing?.slot ?? null;
  const incomingSlot = incoming?.slot ?? null;
  return {
    type,
    pool,
    relicId: sacredRelicForWishKind(kind),
    kind,
    outgoingKind: outgoing?.kind ?? null,
    incomingKind: incoming?.kind ?? null,
    outgoing,
    incoming,
    outgoingSlot,
    incomingSlot,
    slot: incomingSlot ?? outgoingSlot,
    absorbs,
    goldenDeparture: outgoing?.kind === "golden",
  };
}

function buildEvents(
  previous: ReadonlyMap<string, TreeWishPlacement>,
  next: ReadonlyMap<string, TreeWishPlacement>,
  snapshot: readonly IndexedWish[],
  seenBefore: ReadonlySet<string>,
): readonly TreeWishEvent[] {
  const snapshotIds = new Set(snapshot.map((item) => item.wish.id));
  const rankById = new Map(snapshot.map((item, index) => [item.wish.id, index]));
  const outgoingByPool = new Map<WishPool, TreeWishPlacement[]>(
    POOL_ORDER.map((pool) => [pool, []]),
  );
  const incomingByPool = new Map<WishPool, TreeWishPlacement[]>(
    POOL_ORDER.map((pool) => [pool, []]),
  );

  for (const placement of previous.values()) {
    if (!next.has(placement.wishId)) outgoingByPool.get(placement.pool)?.push(placement);
  }
  for (const placement of next.values()) {
    if (!previous.has(placement.wishId)) incomingByPool.get(placement.pool)?.push(placement);
  }

  const events: PendingEvent[] = [];
  for (const pool of POOL_ORDER) {
    const outgoing = outgoingByPool.get(pool) ?? [];
    const incoming = incomingByPool.get(pool) ?? [];
    const overflow = outgoing
      .filter((placement) => snapshotIds.has(placement.wishId))
      .sort((left, right) => comparePlacementOldest(left, right, rankById));
    const deleted = outgoing
      .filter((placement) => !snapshotIds.has(placement.wishId))
      .sort((left, right) => left.wishId.localeCompare(right.wishId));
    const fresh = incoming
      .filter((placement) => !seenBefore.has(placement.wishId))
      .sort((left, right) => comparePlacementOldest(left, right, rankById));
    const refills = incoming
      .filter((placement) => seenBefore.has(placement.wishId))
      .sort((left, right) => comparePlacementOldest(left, right, rankById));

    while (fresh.length && overflow.length) {
      events.push(pendingEvent("handoff", pool, overflow.shift() ?? null, fresh.shift() ?? null, true));
    }
    while (fresh.length) {
      events.push(pendingEvent("arrival", pool, null, fresh.shift() ?? null, false));
    }
    while (refills.length) {
      events.push(pendingEvent("refill", pool, deleted.shift() ?? null, refills.shift() ?? null, false));
    }
    while (overflow.length) {
      events.push(pendingEvent("departure", pool, overflow.shift() ?? null, null, false));
    }
    while (deleted.length) {
      events.push(pendingEvent("departure", pool, deleted.shift() ?? null, null, false));
    }
  }

  events.sort((left, right) => {
    const leftRank = left.incoming ? rankById.get(left.incoming.wishId) : undefined;
    const rightRank = right.incoming ? rankById.get(right.incoming.wishId) : undefined;
    if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) {
      return rightRank - leftRank;
    }
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return (left.outgoing?.wishId ?? "").localeCompare(right.outgoing?.wishId ?? "");
  });

  return Object.freeze(events.map((event, sequence) => {
    const eventId = [
      event.type,
      event.outgoing?.wishId ?? "none",
      event.incoming?.wishId ?? "none",
      event.outgoingSlot?.id ?? "none",
      event.incomingSlot?.id ?? "none",
    ].join(":");
    return Object.freeze({ ...event, eventId, sequence });
  }));
}

export class TreeWishManager {
  private hydrated = false;
  private placementsById = new Map<string, TreeWishPlacement>();
  private seenWishIds = new Set<string>();

  get isHydrated(): boolean {
    return this.hydrated;
  }

  get placements(): readonly TreeWishPlacement[] {
    return sortedPlacements(this.placementsById);
  }

  reset(): void {
    this.hydrated = false;
    this.placementsById = new Map();
    this.seenWishIds = new Set();
  }

  hydrate(snapshot: readonly TreeWishSnapshotItem[]): TreeWishReconcileResult {
    this.reset();
    return this.reconcile(snapshot, { animate: false });
  }

  preview(snapshot: readonly TreeWishSnapshotItem[]): TreeWishReconcileResult {
    const { assignment } = projectSnapshot(snapshot, this.placementsById);
    return Object.freeze({
      placements: sortedPlacements(assignment.placements),
      events: Object.freeze([]) as readonly TreeWishEvent[],
      relocations: assignment.relocations,
    });
  }

  reconcile(
    snapshot: readonly TreeWishSnapshotItem[],
    options: TreeWishReconcileOptions = {},
  ): TreeWishReconcileResult {
    const { normalized, assignment } = projectSnapshot(snapshot, this.placementsById);
    const previous = this.placementsById;
    const seenBefore = new Set(this.seenWishIds);
    const shouldAnimate = this.hydrated && options.animate !== false;
    const events = shouldAnimate
      ? buildEvents(previous, assignment.placements, normalized, seenBefore)
      : Object.freeze([]) as readonly TreeWishEvent[];
    const relocations = shouldAnimate
      ? assignment.relocations
      : Object.freeze([]) as readonly TreeWishRelocation[];

    this.placementsById = assignment.placements;
    normalized.forEach((item) => this.seenWishIds.add(item.wish.id));
    this.hydrated = true;

    return Object.freeze({
      placements: sortedPlacements(this.placementsById),
      events,
      relocations,
    });
  }
}

export default TreeWishManager;
