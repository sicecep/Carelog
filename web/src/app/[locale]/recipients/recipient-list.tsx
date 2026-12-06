"use client";

// Terawat cards (docs/design/terawat.md §1, variant A): one card per active
// recipient, the card body a link to the recipient page, and a separate "⋯"
// for owners (Buka profil, Atur pengasuh, Arsipkan with a confirm step).
// Archived profiles sit in a collapsed group with "Pulihkan".

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Archive, ChevronDown, Ellipsis, Loader2, RotateCw, TriangleAlert, UserRound, UsersRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, recipientApi, type IncidentSeverity } from "@/lib/api-client";
import { RecipientAvatar } from "@/components/ui/RecipientAvatar";
import { BottomSheet } from "@/components/ui/BottomSheet";

export interface RecipientCardData {
  id: string;
  name: string;
  /** Profile photo on the media host; absent when not set. */
  photoUrl?: string;
  /** "Anak · 3 tahun". */
  subtitle: string;
  /** "Bersama Sari & Ani", or "Belum ada pengasuh". */
  carers: string;
  /** Today: open incidents win over the entry count. */
  status:
    | { kind: "incident"; count: number; severity: IncidentSeverity }
    | { kind: "entries"; count: number; last: string }
    | { kind: "none" };
}

export interface ArchivedCardData {
  id: string;
  name: string;
  photoUrl?: string;
  subtitle: string;
  /** "2 Nov". */
  archivedOn: string;
}

const SEVERITY_TAG: Record<IncidentSeverity, string> = {
  low: "bg-sev-low-soft text-sev-low-ink",
  medium: "bg-sev-medium-soft text-sev-medium-ink",
  high: "bg-sev-high-soft text-sev-high-ink",
  emergency: "bg-sev-emergency text-white",
};

export function RecipientList({
  locale,
  workspaceId,
  active,
  archived,
  canManage,
  atLimit,
}: {
  locale: string;
  workspaceId: string;
  active: RecipientCardData[];
  archived: ArchivedCardData[];
  /** Owner: the "⋯" menu, archive and restore. */
  canManage: boolean;
  /** Active profiles fill the plan: "Pulihkan" explains instead of failing. */
  atLimit: boolean;
}) {
  const t = useTranslations("terawat");
  const [menu, setMenu] = useState<RecipientCardData | null>(null);
  const [confirming, setConfirming] = useState<RecipientCardData | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  return (
    <>
      <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3" data-testid="recipient-list">
        {active.map((r) => (
          <li
            key={r.id}
            data-testid={`recipient-card-${r.id}`}
            className="flex items-start gap-1 rounded-lg border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface)] py-3 pr-1 pl-3"
          >
            <Link href={`/${locale}/recipients/${r.id}`} className="flex min-w-0 flex-1 gap-3 rounded-md">
              <RecipientAvatar
                name={r.name}
                photoUrl={r.photoUrl}
                className="h-14 w-14 rounded-md"
                initialClassName="bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-xl font-bold text-[var(--color-highlight-ink)]"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-heading text-lg leading-snug font-bold wrap-anywhere text-[var(--color-text)]">
                  {r.name}
                </span>
                {r.subtitle && <span className="block text-base text-[var(--color-text-muted)]">{r.subtitle}</span>}
                <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{r.carers}</span>
                <span className="mt-1 block text-base" data-testid="recipient-status">
                  {r.status.kind === "incident" ? (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-sm px-2 font-semibold",
                        SEVERITY_TAG[r.status.severity]
                      )}
                    >
                      <TriangleAlert size={16} aria-hidden="true" />
                      {t("openIncidents", { count: r.status.count })}
                    </span>
                  ) : r.status.kind === "entries" ? (
                    <span className="text-[var(--color-text)]">
                      {t("entriesToday", { count: r.status.count, last: r.status.last })}
                    </span>
                  ) : (
                    <span className="text-[var(--color-text-muted)]">{t("noEntriesToday")}</span>
                  )}
                </span>
              </span>
            </Link>
            {canManage && (
              <button
                type="button"
                onClick={() => setMenu(r)}
                aria-label={t("menuAria", { name: r.name })}
                data-testid={`recipient-menu-${r.id}`}
                className="touch-target flex shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
              >
                <Ellipsis size={24} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>

      {archived.length > 0 && (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            aria-controls="recipients-archived"
            data-testid="archived-toggle"
            className="touch-target flex w-full items-center justify-between rounded-md px-1 text-left font-semibold text-[var(--color-text)]"
          >
            {t("archivedTitle", { count: archived.length })}
            <ChevronDown size={22} aria-hidden="true" className={cn("shrink-0 transition-transform", showArchived && "rotate-180")} />
          </button>
          {showArchived && (
            <div id="recipients-archived" className="mt-2">
              <ul className="space-y-3">
                {archived.map((r) => (
                  <ArchivedCard key={r.id} recipient={r} workspaceId={workspaceId} canManage={canManage} atLimit={atLimit} />
                ))}
              </ul>
              {canManage && <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("restoreNote")}</p>}
            </div>
          )}
        </div>
      )}

      {menu && (
        <BottomSheet
          open
          onClose={() => setMenu(null)}
          title={menu.name}
          subtitle={menu.subtitle || undefined}
          closeLabel={t("close")}
        >
          <ul className="pb-1" data-testid="recipient-menu">
            <li>
              <Link
                href={`/${locale}/recipients/${menu.id}`}
                className="flex min-h-14 items-center gap-3 rounded-md px-2 font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]"
              >
                <UserRound size={22} aria-hidden="true" />
                {t("openProfile")}
              </Link>
            </li>
            <li>
              <Link
                href={`/${locale}/recipients/${menu.id}?tab=profile`}
                className="flex min-h-14 items-center gap-3 rounded-md px-2 font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]"
              >
                <UsersRound size={22} aria-hidden="true" />
                {t("manageCarers")}
              </Link>
            </li>
            <li>
              <button
                type="button"
                onClick={() => {
                  setConfirming(menu);
                  setMenu(null);
                }}
                data-testid="recipient-archive"
                className="flex min-h-14 w-full items-center gap-3 rounded-md px-2 text-left font-semibold text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
              >
                <Archive size={22} aria-hidden="true" />
                {t("archive")}
              </button>
            </li>
          </ul>
        </BottomSheet>
      )}

      {confirming && (
        <ArchiveConfirm recipient={confirming} workspaceId={workspaceId} onClose={() => setConfirming(null)} />
      )}
    </>
  );
}

// DESIGN.md §8.6 alert dialog, as a sheet: "Batal" focused first, the danger
// action on the right. Replaces window.confirm.
function ArchiveConfirm({
  recipient,
  workspaceId,
  onClose,
}: {
  recipient: RecipientCardData;
  workspaceId: string;
  onClose: () => void;
}) {
  const t = useTranslations("terawat");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const archive = async () => {
    setBusy(true);
    setError(null);
    try {
      await recipientApi.archive(workspaceId, recipient.id);
      toast.success(t("archivedToast", { name: recipient.name }));
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("errorGeneric"));
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={() => !busy && onClose()}
      title={t("archiveTitle", { name: recipient.name })}
      closeLabel={t("close")}
      footer={
        <div className="grid grid-cols-2 gap-3">
          <button type="button" autoFocus onClick={onClose} disabled={busy} className="btn-base btn-primary touch-target text-base">
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={() => void archive()}
            disabled={busy}
            aria-busy={busy}
            data-testid="recipient-archive-confirm"
            className="btn-base btn-danger touch-target text-base"
          >
            {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("archive")}
          </button>
        </div>
      }
    >
      <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("archiveBody", { name: recipient.name })}</p>
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}

function ArchivedCard({
  recipient,
  workspaceId,
  canManage,
  atLimit,
}: {
  recipient: ArchivedCardData;
  workspaceId: string;
  canManage: boolean;
  atLimit: boolean;
}) {
  const t = useTranslations("terawat");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = async () => {
    // At the plan limit the API would refuse: say why instead of failing.
    if (atLimit) {
      setError(t("restoreAtLimit"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recipientApi.reactivate(workspaceId, recipient.id);
      toast.success(t("restoredToast", { name: recipient.name }));
      router.refresh();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("errorGeneric"));
      setBusy(false);
    }
  };

  return (
    <li
      data-testid={`archived-card-${recipient.id}`}
      className="rounded-lg border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface-hover)] p-3"
    >
      <div className="flex gap-3">
        <RecipientAvatar
          name={recipient.name}
          photoUrl={recipient.photoUrl}
          className="h-14 w-14 rounded-md"
          initialClassName="bg-[var(--color-border)] font-heading text-xl font-bold text-[var(--color-text-muted)]"
        />
        <div className="min-w-0 flex-1">
          <p className="font-heading text-lg leading-snug font-bold wrap-anywhere text-[var(--color-text)]">{recipient.name}</p>
          {recipient.subtitle && <p className="text-base text-[var(--color-text-muted)]">{recipient.subtitle}</p>}
          <span className="mt-1 inline-flex rounded-sm bg-[var(--color-border)] px-2 text-base font-medium text-[var(--color-text-muted)]">
            {t("archivedOn", { date: recipient.archivedOn })}
          </span>
        </div>
      </div>
      {canManage && (
        <button
          type="button"
          onClick={() => void restore()}
          disabled={busy}
          aria-busy={busy}
          data-testid={`restore-${recipient.id}`}
          className="btn-base btn-secondary touch-target mt-3 w-full text-base"
        >
          {busy ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : <RotateCw size={20} aria-hidden="true" />}
          {t("restore")}
        </button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </li>
  );
}
