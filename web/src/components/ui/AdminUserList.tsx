"use client";

import { useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { Copy, Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { AdminUser, adminApi, APIError } from "@/lib/api-client";
import { BottomSheet } from "@/components/ui/BottomSheet";

// "r•••@contoh.id", "0812 •••• 7890": enough to recognise an applicant
// without spelling their contact details out on a shared screen.
const SHOWN_DIGITS = 4;
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  return domain ? `${local.charAt(0)}•••@${domain}` : email;
}
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length > SHOWN_DIGITS * 2 ? `${digits.slice(0, SHOWN_DIGITS)} •••• ${digits.slice(-SHOWN_DIGITS)}` : phone;
}

interface AdminUserListProps {
  initialUsers: AdminUser[];
}

type Tab = AdminUser["approval_status"];

const TABS: Tab[] = ["pending", "approved", "rejected"];

export function AdminUserList({ initialUsers }: AdminUserListProps) {
  const t = useTranslations("admin");
  const [tab, setTab] = useState<Tab>("pending");
  const [users, setUsers] = useState<AdminUser[]>(initialUsers);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the row mid-request shows a pending state.
  const [busyId, setBusyId] = useState<string | null>(null);
  // Login revamp D2: the temporary password from an admin reset. Shown
  // once, kept only in memory, and cleared when dismissed.
  const [tempPassword, setTempPassword] = useState<{ name: string; value: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // The confirm sheets that replace window.confirm / window.prompt.
  const [rejecting, setRejecting] = useState<AdminUser | null>(null);
  const [reason, setReason] = useState("");
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  // Menunggu ({n}): the pending count, kept while other tabs are open.
  const [pendingCount, setPendingCount] = useState(initialUsers.length);

  const load = useCallback(
    async (status: Tab) => {
      setLoading(true);
      setError(null);
      try {
        const res = await adminApi.listUsers(status);
        setUsers(res.data ?? []);
        if (status === "pending") setPendingCount(res.data?.length ?? 0);
      } catch (err) {
        setError(err instanceof APIError ? err.message : t("errorGeneric"));
      } finally {
        setLoading(false);
      }
    },
    [t]
  );

  const switchTab = (next: Tab) => {
    if (next === tab) return;
    setTab(next);
    void load(next);
  };

  const handleApprove = async (userId: string) => {
    setBusyId(userId);
    setError(null);
    try {
      await adminApi.approve(userId);
      // Drop the row: it no longer belongs in the list being viewed.
      setUsers((prev) => prev.filter((u) => u.id !== userId));
      if (tab === "pending") setPendingCount((n) => Math.max(0, n - 1));
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async () => {
    if (!rejecting) return;
    const userId = rejecting.id;
    setBusyId(userId);
    setError(null);
    try {
      // Reason is optional: an empty one is a valid rejection.
      await adminApi.reject(userId, reason.trim() || undefined);
      setUsers((prev) => prev.filter((u) => u.id !== userId));
      if (tab === "pending") setPendingCount((n) => Math.max(0, n - 1));
      setRejecting(null);
      setReason("");
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
    } finally {
      setBusyId(null);
    }
  };

  const displayName = (u: AdminUser) => u.full_name?.trim() || u.email || u.phone || u.id;

  const handleResetPassword = async () => {
    if (!resetting) return;
    const u = resetting;
    setBusyId(u.id);
    setError(null);
    try {
      const res = await adminApi.resetPassword(u.id);
      if (res.data?.temporary_password) {
        setCopied(false);
        setTempPassword({ name: displayName(u), value: res.data.temporary_password });
      }
      setResetting(null);
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
    } finally {
      setBusyId(null);
    }
  };

  const copyTempPassword = async () => {
    if (!tempPassword) return;
    try {
      await navigator.clipboard.writeText(tempPassword.value);
      setCopied(true);
    } catch {
      // Clipboard can be blocked (non-HTTPS, permissions); the value is on
      // screen to copy by hand.
    }
  };

  // Deterministic formatting: toLocaleString resolves against the runtime's
  // locale/timezone, which differs between the Node server (UTC) and the
  // browser, tripping React's hydration check. Same reasoning as
  // InvitationList and CareTeamList.
  const formatDate = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  };

  const tabLabel = (s: Tab) =>
    s === "pending" ? t("tabPending") : s === "approved" ? t("tabApproved") : t("tabRejected");

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2" role="tablist">
        {TABS.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={tab === s}
            onClick={() => switchTab(s)}
            data-testid={`admin-tab-${s}`}
            className={cn("btn-base touch-target px-4 text-base", tab === s ? "btn-primary" : "btn-secondary")}
          >
            {s === "pending" ? t("tabPendingCount", { count: pendingCount }) : tabLabel(s)}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}

      {tempPassword && (
        <div
          role="status"
          className="mb-4 space-y-3 rounded-lg bg-[var(--color-warning-soft)] p-4 text-[var(--color-warning-ink)]"
        >
          <p className="font-semibold">{t("tempPasswordTitle", { name: tempPassword.name })}</p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="select-all rounded-md bg-[var(--color-surface)] px-3 py-2 font-mono text-lg tracking-wider text-[var(--color-text)]">
              {tempPassword.value}
            </code>
            <button type="button" onClick={copyTempPassword} className="btn-base btn-secondary touch-target px-4">
              {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
              {copied ? t("copied") : t("copy")}
            </button>
          </div>
          <p className="text-base">{t("tempPasswordHelp")}</p>
          <button
            type="button"
            onClick={() => setTempPassword(null)}
            className="btn-base btn-primary touch-target px-4"
          >
            {t("done")}
          </button>
        </div>
      )}

      {loading ? (
        <p className="text-center text-[var(--color-text-muted)]">{t("loading")}</p>
      ) : users.length === 0 ? (
        <p className="card p-6 text-center text-[var(--color-text-muted)]">
          {tab === "pending" ? t("emptyPending") : t("empty")}
        </p>
      ) : (
        <ul className="space-y-3" role="list">
          {users.map((u) => {
            const busy = busyId === u.id;
            return (
              <li
                key={u.id}
                data-testid={`admin-user-${u.id}`}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
              >
                <p className="text-base font-semibold wrap-anywhere text-[var(--color-text)]">
                  {displayName(u)}
                  {u.is_super_admin && (
                    <span className="ml-2 rounded-sm bg-[var(--color-accent-soft)] px-2 text-base font-medium text-[var(--color-accent-ink)]">
                      {t("superAdminBadge")}
                    </span>
                  )}
                </p>
                <p className="text-base wrap-anywhere text-[var(--color-text-muted)]">
                  {[u.email && maskEmail(u.email), u.phone && maskPhone(u.phone)].filter(Boolean).join(" · ")}
                </p>
                <p className="text-base text-[var(--color-text-muted)]">{t("signedUpOn", { date: formatDate(u.created_at) })}</p>
                {u.rejection_reason && (
                  <p className="mt-1 text-base text-[var(--color-error-ink)]">
                    {t("reasonLabel")}: {u.rejection_reason}
                  </p>
                )}

                <div className="mt-3 grid grid-cols-2 gap-3">
                  {u.approval_status !== "approved" && (
                    <button
                      type="button"
                      onClick={() => handleApprove(u.id)}
                      disabled={busy}
                      data-testid={`admin-approve-${u.id}`}
                      className="btn-base btn-primary touch-target text-base"
                    >
                      {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
                      {t("approve")}
                    </button>
                  )}
                  {u.approval_status === "approved" && !u.is_super_admin && (
                    <button
                      type="button"
                      onClick={() => setResetting(u)}
                      disabled={busy}
                      data-testid={`admin-reset-${u.id}`}
                      className="btn-base btn-secondary touch-target px-3 text-base leading-tight"
                    >
                      {t("resetPassword")}
                    </button>
                  )}
                  {u.approval_status !== "rejected" && (
                    <button
                      type="button"
                      onClick={() => {
                        setReason("");
                        setRejecting(u);
                      }}
                      disabled={busy}
                      data-testid={`admin-reject-${u.id}`}
                      className="btn-base btn-secondary touch-target text-base"
                    >
                      {t("reject")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rejecting && (
        <BottomSheet
          open
          onClose={() => busyId !== rejecting.id && setRejecting(null)}
          title={t("rejectTitle", { name: displayName(rejecting) })}
          closeLabel={t("close")}
          footer={
            <div className="grid grid-cols-2 gap-3">
              <button type="button" autoFocus onClick={() => setRejecting(null)} className="btn-base btn-primary touch-target text-base">
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={() => void handleReject()}
                disabled={busyId === rejecting.id}
                data-testid="admin-reject-confirm"
                className="btn-base btn-danger touch-target text-base"
              >
                {busyId === rejecting.id && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
                {t("reject")}
              </button>
            </div>
          }
        >
          <p className="text-base text-[var(--color-text-muted)]">{t("rejectBody", { name: displayName(rejecting) })}</p>
          <label htmlFor="admin-reject-reason" className="mt-4 mb-1 block text-base font-semibold text-[var(--color-text)]">
            {t("reasonOptional")}
          </label>
          <textarea
            id="admin-reject-reason"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("reasonPlaceholder")}
            rows={3}
            data-testid="admin-reject-reason"
            className="w-full rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-4 py-3 text-base text-[var(--color-text)]"
          />
        </BottomSheet>
      )}

      {resetting && (
        <BottomSheet
          open
          onClose={() => busyId !== resetting.id && setResetting(null)}
          title={t("resetTitle", { name: displayName(resetting) })}
          closeLabel={t("close")}
          footer={
            <div className="grid grid-cols-2 gap-3">
              <button type="button" autoFocus onClick={() => setResetting(null)} className="btn-base btn-primary touch-target text-base">
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={() => void handleResetPassword()}
                disabled={busyId === resetting.id}
                data-testid="admin-reset-confirm"
                className="btn-base btn-danger touch-target text-base"
              >
                {busyId === resetting.id && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
                {t("resetConfirm")}
              </button>
            </div>
          }
        >
          <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("confirmReset", { name: displayName(resetting) })}</p>
        </BottomSheet>
      )}
    </div>
  );
}
