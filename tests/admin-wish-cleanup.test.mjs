import assert from "node:assert/strict";
import test from "node:test";

import {
  ADMIN_WISH_CLEANUP_ALL_LABEL,
  ADMIN_WISH_CLEANUP_KINDS,
  ADMIN_WISH_CLEANUP_KIND_LABELS,
  createAdminWishCleanupPlan,
  describeAdminWishCleanupPlan,
  describeAdminWishCleanupScope,
  isAdminWishCleanupKind,
  normalizeAdminWishCleanupDeletedCount,
} from "../app/lib/admin-wish-cleanup.ts";

test("the cleanup contract exposes exactly four independent wish kinds", () => {
  assert.deepEqual(ADMIN_WISH_CLEANUP_KINDS, [
    "blossom",
    "golden",
    "red-knot",
    "lantern",
  ]);
  assert.deepEqual(ADMIN_WISH_CLEANUP_KIND_LABELS, {
    blossom: "微光桃花",
    golden: "金辉心愿",
    "red-knot": "祈福红绳",
    lantern: "长明仙灯",
  });
  assert.equal(isAdminWishCleanupKind("lantern"), true);
  assert.equal(isAdminWishCleanupKind("all"), false);
  assert.equal(isAdminWishCleanupKind(null), false);
});

test("a cleanup plan trims and freezes the target and preserves a concrete kind", () => {
  const plan = createAdminWishCleanupPlan("  Alice_01  ", "red-knot");

  assert.deepEqual(plan, {
    targetUsername: "Alice_01",
    kind: "red-knot",
  });
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(
    describeAdminWishCleanupPlan(plan),
    "用户“Alice_01”的祈福红绳",
  );
});

test("null is the explicit all-four-types operation", () => {
  const plan = createAdminWishCleanupPlan("user666", null);

  assert.equal(describeAdminWishCleanupScope(null), ADMIN_WISH_CLEANUP_ALL_LABEL);
  assert.match(describeAdminWishCleanupPlan(plan), /全部四类/);
  for (const label of Object.values(ADMIN_WISH_CLEANUP_KIND_LABELS)) {
    assert.match(ADMIN_WISH_CLEANUP_ALL_LABEL, new RegExp(label));
  }
});

test("invalid targets and runtime-invalid kinds cannot form destructive plans", () => {
  assert.throws(
    () => createAdminWishCleanupPlan("", "blossom"),
    /有效用户名/,
  );
  assert.throws(
    () => createAdminWishCleanupPlan("ab", "blossom"),
    /有效用户名/,
  );
  assert.throws(
    () => createAdminWishCleanupPlan("bad user", "blossom"),
    /有效用户名/,
  );
  assert.throws(
    () => createAdminWishCleanupPlan("valid-user", "all"),
    /有效的心愿类型/,
  );
});

test("deleted counts accept only non-negative safe integers", () => {
  assert.equal(normalizeAdminWishCleanupDeletedCount(0), 0);
  assert.equal(normalizeAdminWishCleanupDeletedCount(1234), 1234);

  for (const invalid of [-1, 1.5, "2", Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => normalizeAdminWishCleanupDeletedCount(invalid),
      /有效删除数/,
    );
  }
});
