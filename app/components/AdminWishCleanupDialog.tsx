"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

import {
  ADMIN_WISH_CLEANUP_ALL_LABEL,
  ADMIN_WISH_CLEANUP_KINDS,
  ADMIN_WISH_CLEANUP_KIND_LABELS,
  createAdminWishCleanupPlan,
  describeAdminWishCleanupPlan,
  normalizeAdminWishCleanupDeletedCount,
  normalizeAdminWishCleanupTarget,
  type AdminWishCleanupKind,
  type AdminWishCleanupPlan,
} from "@/app/lib/admin-wish-cleanup";

import styles from "./AdminWishCleanupDialog.module.css";

type CleanupResult = Readonly<{
  deleted: number;
  description: string;
}>;

export type AdminWishCleanupDialogProps = {
  /** Parent must mount this dialog only for the authenticated `admin + admin` user. */
  initialTargetUsername?: string;
  knownUsernames?: readonly string[];
  onClose: () => void;
  onDelete: (
    targetUsername: string,
    kind: AdminWishCleanupKind | null,
  ) => Promise<number>;
};

const SCOPE_DETAILS: Readonly<Record<AdminWishCleanupKind, string>> = {
  blossom: "仅清理该账号的普通桃花心愿",
  golden: "仅清理该账号的付费金辉心愿",
  "red-knot": "仅清理该账号的祈福红绳",
  lantern: "仅清理该账号的长明仙灯",
};

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "批量清理失败，请稍后重试。";
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => !element.hasAttribute("hidden"));
}

type AdminWishCleanupDialogSessionProps = Omit<
  AdminWishCleanupDialogProps,
  "initialTargetUsername"
> & {
  initialTargetUsername: string;
};

export default function AdminWishCleanupDialog(
  props: AdminWishCleanupDialogProps,
) {
  const initialTargetUsername = normalizeAdminWishCleanupTarget(
    props.initialTargetUsername ?? "",
  );

  return (
    <AdminWishCleanupDialogSession
      key={initialTargetUsername}
      {...props}
      initialTargetUsername={initialTargetUsername}
    />
  );
}

function AdminWishCleanupDialogSession({
  initialTargetUsername,
  knownUsernames = [],
  onClose,
  onDelete,
}: AdminWishCleanupDialogSessionProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const targetInputRef = useRef<HTMLInputElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  const datalistId = useId();
  const titleId = useId();
  const descriptionId = useId();
  const statusId = useId();

  const [targetUsername, setTargetUsername] = useState(initialTargetUsername);
  const [kind, setKind] = useState<AdminWishCleanupKind | null>("blossom");
  const [plan, setPlan] = useState<AdminWishCleanupPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CleanupResult | null>(null);

  const usernameSuggestions = useMemo(() => {
    const suggestions = new Map<string, string>();
    for (const candidate of knownUsernames) {
      if (typeof candidate !== "string") continue;
      const normalized = normalizeAdminWishCleanupTarget(candidate);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (!suggestions.has(key)) suggestions.set(key, normalized);
    }
    return [...suggestions.values()].sort((left, right) =>
      left.localeCompare(right, "en", { sensitivity: "base" }),
    );
  }, [knownUsernames]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => targetInputRef.current?.focus());
    const handleDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!inFlightRef.current) onCloseRef.current();
        return;
      }

      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = focusableElements(dialogRef.current);
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialogRef.current.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleDocumentKeyDown);

    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", handleDocumentKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) {
        window.requestAnimationFrame(() => previousFocus.focus());
      }
    };
  }, []);

  useEffect(() => {
    if (!plan) return;
    const frame = window.requestAnimationFrame(() => confirmButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [plan]);

  const closeDialog = () => {
    if (!inFlightRef.current) onClose();
  };

  const prepareConfirmation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setResult(null);

    try {
      setPlan(createAdminWishCleanupPlan(targetUsername, kind));
    } catch (nextError) {
      setError(errorMessage(nextError));
      targetInputRef.current?.focus();
    }
  };

  const returnToSelection = () => {
    if (inFlightRef.current) return;
    setPlan(null);
    setError("");
    window.requestAnimationFrame(() => targetInputRef.current?.focus());
  };

  const runCleanup = async () => {
    if (!plan || inFlightRef.current) return;

    inFlightRef.current = true;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setBusy(true);
    setError("");
    setResult(null);

    try {
      const deleted = normalizeAdminWishCleanupDeletedCount(
        await onDelete(plan.targetUsername, plan.kind),
      );
      if (!mountedRef.current || requestIdRef.current !== requestId) return;

      setResult({
        deleted,
        description: describeAdminWishCleanupPlan(plan),
      });
      setPlan(null);
    } catch (nextError) {
      if (!mountedRef.current || requestIdRef.current !== requestId) return;
      setError(errorMessage(nextError));
    } finally {
      if (mountedRef.current && requestIdRef.current === requestId) {
        inFlightRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <div className={styles.backdrop}>
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy}
        tabIndex={-1}
      >
        <button
          className={styles.closeButton}
          type="button"
          aria-label="关闭批量清理对话框"
          disabled={busy}
          onClick={closeDialog}
        >
          <span aria-hidden="true">×</span>
        </button>

        <header className={styles.header}>
          <p className={styles.eyebrow}>ADMIN · WISH ARCHIVE</p>
          <h2 className={styles.title} id={titleId}>心愿批量清理</h2>
          <p className={styles.description} id={descriptionId}>
            按账号与圣物类型清理常驻记录。单条心愿仍请在原有心愿详情中删除。
          </p>
        </header>

        {plan ? (
          <section className={styles.confirmation} aria-label="二次确认">
            <div className={styles.confirmationCard}>
              <p className={styles.confirmationLabel}>即将永久清理</p>
              <p className={styles.confirmationText}>
                {describeAdminWishCleanupPlan(plan)}
              </p>
              <p className={styles.confirmationWarning}>
                此操作会删除上述范围内的全部匹配心愿，且无法撤销；不会影响其他账号或其他类型。
              </p>
            </div>

            {error ? <p className={styles.error} role="alert">{error}</p> : null}

            <div className={styles.actions}>
              <button
                className={styles.button}
                type="button"
                disabled={busy}
                onClick={returnToSelection}
              >
                返回核对
              </button>
              <button
                ref={confirmButtonRef}
                className={styles.dangerButton}
                type="button"
                disabled={busy}
                aria-describedby={descriptionId}
                onClick={runCleanup}
              >
                {busy ? (
                  <span className={styles.busyText}>正在清理</span>
                ) : "确认永久清理"}
              </button>
            </div>
          </section>
        ) : (
          <form className={styles.form} onSubmit={prepareConfirmation}>
            <div>
              <label className={styles.fieldLabel} htmlFor={`${datalistId}-target`}>
                目标用户名
              </label>
              <input
                ref={targetInputRef}
                className={styles.input}
                id={`${datalistId}-target`}
                name="cleanup-target"
                type="text"
                value={targetUsername}
                list={usernameSuggestions.length > 0 ? datalistId : undefined}
                autoComplete="off"
                minLength={3}
                maxLength={24}
                pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,23}"
                placeholder="输入或选择账号"
                aria-describedby={`${datalistId}-hint`}
                disabled={busy}
                required
                onChange={(event) => setTargetUsername(event.target.value)}
              />
              {usernameSuggestions.length > 0 ? (
                <datalist id={datalistId}>
                  {usernameSuggestions.map((username) => (
                    <option key={username.toLowerCase()} value={username} />
                  ))}
                </datalist>
              ) : null}
              <p className={styles.hint} id={`${datalistId}-hint`}>
                用户名匹配不区分大小写；提交前请再次核对目标账号。
              </p>
            </div>

            <fieldset className={styles.scopeFieldset} disabled={busy}>
              <legend className={styles.legend}>清理范围</legend>
              <div className={styles.scopeGrid}>
                {ADMIN_WISH_CLEANUP_KINDS.map((scopeKind) => (
                  <label
                    className={styles.scopeChoice}
                    key={scopeKind}
                    aria-label={`${ADMIN_WISH_CLEANUP_KIND_LABELS[scopeKind]}：${SCOPE_DETAILS[scopeKind]}`}
                  >
                    <input
                      className={styles.radio}
                      type="radio"
                      name="cleanup-kind"
                      value={scopeKind}
                      checked={kind === scopeKind}
                      onChange={() => setKind(scopeKind)}
                    />
                    <span className={styles.scopeCopy}>
                      <span className={styles.scopeName}>
                        {ADMIN_WISH_CLEANUP_KIND_LABELS[scopeKind]}
                      </span>
                      <span className={styles.scopeDetail}>{SCOPE_DETAILS[scopeKind]}</span>
                    </span>
                  </label>
                ))}

                <label
                  className={`${styles.scopeChoice} ${styles.scopeChoiceAll}`}
                  aria-label="全部四类：一次清理该账号的全部四类心愿"
                >
                  <input
                    className={styles.radio}
                    type="radio"
                    name="cleanup-kind"
                    value="all"
                    checked={kind === null}
                    onChange={() => setKind(null)}
                  />
                  <span className={styles.scopeCopy}>
                    <span className={styles.scopeName}>{ADMIN_WISH_CLEANUP_ALL_LABEL}</span>
                    <span className={styles.scopeDetail}>一次清理该账号的全部四类心愿</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <p className={styles.notice}>
              下一步只会展示确认范围；再次确认后才会调用清理接口。
            </p>

            <div id={statusId} aria-live="polite" aria-atomic="true">
              {result ? (
                <p className={styles.result} role="status">
                  已完成：{result.description}，共删除 {result.deleted.toLocaleString("zh-CN")} 条。
                </p>
              ) : null}
              {error ? <p className={styles.error} role="alert">{error}</p> : null}
            </div>

            <div className={styles.actions}>
              <button className={styles.button} type="button" onClick={closeDialog}>
                取消
              </button>
              <button className={styles.dangerButton} type="submit">
                核对清理范围
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
