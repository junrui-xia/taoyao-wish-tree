export const ADMIN_WISH_CLEANUP_KINDS = [
  "blossom",
  "golden",
  "red-knot",
  "lantern",
] as const;

export type AdminWishCleanupKind = (typeof ADMIN_WISH_CLEANUP_KINDS)[number];

export type AdminWishCleanupPlan = Readonly<{
  targetUsername: string;
  kind: AdminWishCleanupKind | null;
}>;

export const ADMIN_WISH_CLEANUP_KIND_LABELS: Readonly<
  Record<AdminWishCleanupKind, string>
> = Object.freeze({
  blossom: "微光桃花",
  golden: "金辉心愿",
  "red-knot": "祈福红绳",
  lantern: "长明仙灯",
});

export const ADMIN_WISH_CLEANUP_ALL_LABEL =
  "全部四类（微光桃花、金辉心愿、祈福红绳、长明仙灯）";

const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,23}$/;
const VALID_KINDS = new Set<string>(ADMIN_WISH_CLEANUP_KINDS);

export function normalizeAdminWishCleanupTarget(value: string): string {
  return value.trim();
}

export function isAdminWishCleanupKind(
  value: unknown,
): value is AdminWishCleanupKind {
  return typeof value === "string" && VALID_KINDS.has(value);
}

export function createAdminWishCleanupPlan(
  targetUsername: string,
  kind: AdminWishCleanupKind | null,
): AdminWishCleanupPlan {
  const normalizedTarget = normalizeAdminWishCleanupTarget(targetUsername);

  if (!USERNAME_PATTERN.test(normalizedTarget)) {
    throw new Error("请输入 3—24 位有效用户名（字母、数字、横线或下划线）。");
  }

  if (kind !== null && !isAdminWishCleanupKind(kind)) {
    throw new Error("请选择有效的心愿类型。");
  }

  return Object.freeze({
    targetUsername: normalizedTarget,
    kind,
  });
}

export function describeAdminWishCleanupScope(
  kind: AdminWishCleanupKind | null,
): string {
  return kind === null
    ? ADMIN_WISH_CLEANUP_ALL_LABEL
    : ADMIN_WISH_CLEANUP_KIND_LABELS[kind];
}

export function describeAdminWishCleanupPlan(
  plan: AdminWishCleanupPlan,
): string {
  return `用户“${plan.targetUsername}”的${describeAdminWishCleanupScope(plan.kind)}`;
}

export function normalizeAdminWishCleanupDeletedCount(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error("清理接口未返回有效删除数，请核对服务器状态。");
  }

  return Number(value);
}
