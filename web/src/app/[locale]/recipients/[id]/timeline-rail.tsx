"use client";

/* eslint-disable @next/next/no-img-element -- uploaded photos are remote
   storage URLs (per-deployment host); next/image would require every
   deployment to preconfigure remotePatterns for no optimization win. */

// The recipient Linimasa rail (docs/design/recipient-page.md §2, variant B):
// the day's entries, incidents and shift check-ins on one chronological rail,
// grouped Pagi / Siang / Sore / Malam. Tapping an entry opens its detail
// sheet; its author can change or delete it on the day it was logged.

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, ClipboardList, Clock, Info, Loader2, OctagonAlert, Pencil, Trash2, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { VITAL_SPECS, type LogCategory, type Module } from "@/lib/constants.generated";
import {
  APIError,
  incidentApi,
  recipientApi,
  type Incident,
  type IncidentSeverity,
  type ReportEntry,
  type ShiftRow,
} from "@/lib/api-client";
import { formatClock } from "@/lib/format-time";
import { formatVitalMeasurement } from "@/lib/vitals";
import { firstName } from "@/lib/today";
import { buildTimeline, itemAuthor, itemKey, summaryRows, type TimelineGroup, type TimelineItem } from "@/lib/timeline";
import { CONTRIBUTOR_INK, type ContributorTone } from "@/lib/contributors";
import { categoryStyle } from "@/components/ui/CategoryIcon";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { LoggingSheet } from "@/components/ui/LoggingSheet";
import { WhatsAppIcon } from "@/components/ui/WhatsAppIcon";
import { buildWhatsAppShareUrl } from "@/components/ui/IncidentSheet";
import { doseEntryInfo } from "@/lib/medication";

// Severity on the rail (DESIGN.md §2.3): soft circle with a 2px ring, the
// card border in the level's colour; emergency is solid.
const SEVERITY: Record<
  IncidentSeverity,
  { icon: typeof TriangleAlert; dot: string; card: string; title: string }
> = {
  low: {
    icon: Info,
    dot: "bg-sev-low-soft text-sev-low-ink ring-2 ring-sev-low",
    card: "border-sev-low",
    title: "text-sev-low-ink",
  },
  medium: {
    icon: TriangleAlert,
    dot: "bg-sev-medium-soft text-sev-medium-ink ring-2 ring-sev-medium",
    card: "border-sev-medium",
    title: "text-sev-medium-ink",
  },
  high: {
    icon: CircleAlert,
    dot: "bg-sev-high-soft text-sev-high-ink ring-2 ring-sev-high",
    card: "border-sev-high",
    title: "text-sev-high-ink",
  },
  emergency: {
    icon: OctagonAlert,
    dot: "bg-sev-emergency text-white ring-2 ring-sev-emergency",
    card: "border-sev-emergency",
    title: "text-sev-emergency",
  },
};

export interface TimelineRailProps {
  entries: ReportEntry[];
  incidents: Incident[];
  shifts: ShiftRow[];
  /** Workspace IANA zone: times are the household's wall clock. */
  timezone: string;
  viewerId: string;
  /** Contributor colour per user id (lib/contributors). */
  tones: Record<string, ContributorTone>;
  /** Workspace role per user id, for "{Name} · Pengasuh" on incidents. */
  roles: Record<string, string>;
  isOwner: boolean;
  /** The viewed day is today: only today's entries can be changed. */
  isToday: boolean;
  /** Owner or caregiver: may change their own entries. */
  canWrite: boolean;
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  modules: readonly Module[];
}

export function TimelineRail(props: TimelineRailProps) {
  const { entries, incidents, shifts, timezone, viewerId, tones, roles, isOwner, isToday, canWrite } = props;
  const locale = useLocale();
  const t = useTranslations("timeline");
  const tCategories = useTranslations("reports.categories");
  const tSubcategories = useTranslations("logging.subcategories");
  const tIncidents = useTranslations("incidents");
  const tSheet = useTranslations("incidentsheet");
  const router = useRouter();

  const groups = useMemo(() => buildTimeline(entries, incidents, shifts, timezone), [entries, incidents, shifts, timezone]);
  const [openEntry, setOpenEntry] = useState<ReportEntry | null>(null);
  const [editing, setEditing] = useState<{ entry: ReportEntry; key: number } | null>(null);

  const clock = (iso: string) => formatClock(iso, locale, timezone);
  const roleLabel = (role: string | undefined) => (role === "owner" ? t("roleOwner") : t("roleCaregiver"));
  const who = (userId: string, name: string | undefined, role: string | undefined) =>
    userId === viewerId ? t("you") : `${firstName(name) || t("someone")} · ${roleLabel(role)}`;
  const inkOf = (userId: string, role?: string) =>
    CONTRIBUTOR_INK[tones[userId] ?? (role === "owner" ? "owner" : "c5")];
  const entryTitle = (e: ReportEntry) => {
    // A recorded dose is titled by its medicine (PRD §6.12).
    const dose = doseEntryInfo(e);
    if (dose?.name) return dose.name;
    return e.subcategory ? tSubcategories(`${e.category}.${e.subcategory}` as Parameters<typeof tSubcategories>[0]) : tCategories(e.category);
  };
  const lastGroup = groups[groups.length - 1];
  const lastKey = lastGroup ? itemKey(lastGroup.items[lastGroup.items.length - 1]) : "";

  const renderItem = (item: TimelineItem) => {
    const last = itemKey(item) === lastKey;
    const author = itemAuthor(item);
    let dot: React.ReactNode;
    let body: React.ReactNode;

    if (item.kind === "summary") {
      // "Ringkasan akhir hari": the ticks one person filed together, folded
      // into rows ("Camilan ×2"), no per-row time (summary-sheet.md §2).
      body = (
        <div
          data-testid="timeline-summary-group"
          className="rounded-md border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-1"
        >
          <ul>
            {summaryRows(item.entries).map(({ entry: e, count }) => {
              const style = categoryStyle(e.category);
              const title = e.category === "note" ? e.value_text ?? tCategories("note") : entryTitle(e);
              return (
                <li key={e.id} className="border-b border-[var(--color-border)] last:border-b-0">
                  <button
                    type="button"
                    onClick={() => setOpenEntry(e)}
                    data-testid={`timeline-entry-${e.id}`}
                    className="flex min-h-14 w-full items-center gap-2.5 py-1.5 text-left"
                  >
                    <span aria-hidden="true" className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${style.soft} ${style.ink}`}>
                      <style.icon size={16} />
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 wrap-anywhere",
                        e.category === "note" ? "text-[var(--color-text-muted)]" : "font-semibold text-[var(--color-text)]"
                      )}
                    >
                      {count > 1 ? t("times", { label: title, count }) : title}
                    </span>
                    <span className="shrink-0 rounded-sm bg-[var(--color-info-soft)] px-2 text-base font-medium text-[var(--color-info-ink)]">
                      {t("summaryBadge")}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className={cn("pb-1 text-base wrap-anywhere", inkOf(author, item.entries[0].contributor_role))}>
            {who(author, item.entries[0].contributor_name, item.entries[0].contributor_role)}
          </p>
        </div>
      );
    } else if (item.kind === "entry") {
      const e = item.entry;
      const style = categoryStyle(e.category);
      dot = (
        <span className={`flex h-10 w-10 items-center justify-center rounded-full ${style.soft} ${style.ink}`}>
          <style.icon size={20} aria-hidden="true" />
        </span>
      );
      body = (
        <button
          type="button"
          onClick={() => setOpenEntry(e)}
          data-testid={`timeline-entry-${e.id}`}
          className="-m-2 block w-[calc(100%+1rem)] rounded-md p-2 text-left hover:bg-[var(--color-surface-hover)]"
        >
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--color-text)]">{entryTitle(e)}</span>
            {/* DESIGN.md §8.4: an end-of-day fill reads as a summary, not a live log. */}
            {e.is_summary && (
              <span className="rounded-sm bg-[var(--color-info-soft)] px-2 text-base font-medium text-[var(--color-info-ink)]">
                {t("summaryBadge")}
              </span>
            )}
          </span>
          <EntryDetail entry={e} />
          {e.photo_urls.length > 0 && (
            <span className="mt-2 flex flex-wrap gap-2">
              {e.photo_urls.map((url) => (
                <img
                  key={url}
                  src={url}
                  alt=""
                  loading="lazy"
                  className="h-14 w-14 rounded-md border border-[var(--color-border)] bg-[var(--color-accent-soft)] object-cover"
                />
              ))}
            </span>
          )}
          <span className={cn("mt-0.5 block text-base wrap-anywhere", inkOf(author, e.contributor_role))}>
            {who(author, e.contributor_name, e.contributor_role)}
          </span>
        </button>
      );
    } else if (item.kind === "incident") {
      const inc = item.incident;
      const sev = SEVERITY[inc.severity];
      const urgent = inc.severity === "high" || inc.severity === "emergency";
      dot = (
        <span className={`flex h-10 w-10 items-center justify-center rounded-full ${sev.dot}`}>
          <sev.icon size={20} aria-hidden="true" />
        </span>
      );
      body = (
        <div className={`rounded-md border-2 bg-[var(--color-surface)] p-3 ${sev.card}`} data-testid={`timeline-incident-${inc.id}`}>
          <p className={`font-semibold ${sev.title}`}>
            {t("incidentTitle", {
              level: tSheet(`severity.${inc.severity}.label`),
              type: tIncidents(`types.${inc.type}`),
            })}
          </p>
          <p className="mt-1 text-base wrap-anywhere text-[var(--color-text)]">{inc.description}</p>
          {inc.photo_urls.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2" data-testid="incident-photos">
              {inc.photo_urls.map((url) => (
                <li key={url}>
                  <a href={url} target="_blank" rel="noopener noreferrer" className="block">
                    <img
                      src={url}
                      alt=""
                      loading="lazy"
                      className="h-14 w-14 rounded-md border border-[var(--color-border)] bg-[var(--color-accent-soft)] object-cover"
                    />
                  </a>
                </li>
              ))}
            </ul>
          )}
          <p className={cn("mt-1 text-base wrap-anywhere", inkOf(author, roles[author]))}>
            {who(author, inc.reporter_name, roles[author])}
            {!inc.acknowledged_at && ` · ${t("notAcknowledged")}`}
          </p>
          {/* INC-003: owners re-share urgent incidents to the family group. */}
          {urgent && isOwner && (
            <a
              href={buildWhatsAppShareUrl(
                tSheet("shareMessage", {
                  type: tIncidents(`types.${inc.type}`),
                  severity: tIncidents(`severities.${inc.severity}`),
                  description: inc.description,
                  action: inc.action_taken || "-",
                })
              )}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-base touch-target mt-3 w-full bg-[var(--color-whatsapp)] text-base font-semibold text-[var(--color-whatsapp-ink)] hover:bg-[var(--color-whatsapp-hover)]"
            >
              <WhatsAppIcon size={22} aria-hidden="true" />
              <span>{tSheet("shareWhatsApp")}</span>
            </a>
          )}
          {/* INC-ACK: owner-only acknowledgement, PRD §6.5 P1. */}
          {isOwner && <AckButton incident={inc} workspaceId={props.workspaceId} />}
        </div>
      );
    } else {
      const shift = item.shift;
      const end = item.kind === "shiftEnd";
      dot = (
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]">
          <Clock size={20} aria-hidden="true" />
        </span>
      );
      body = (
        <div data-testid={`timeline-${item.kind}-${shift.id}`}>
          <p className="font-semibold text-[var(--color-text)]">{end ? t("shiftEnd") : t("shiftStart")}</p>
          {end && shift.handoff_note && (
            <p className="text-base wrap-anywhere text-[var(--color-text-muted)]">“{shift.handoff_note}”</p>
          )}
          <p className={cn("text-base wrap-anywhere", inkOf(author, "caregiver"))}>
            {who(author, shift.caregiver_name, "caregiver")}
          </p>
        </div>
      );
    }

    // A summary has no per-row times, so its card takes the rail's full width
    // (rows at 360px would otherwise wrap letter by letter).
    if (item.kind === "summary") {
      return (
        <li key={itemKey(item)} className="relative pb-4">
          {body}
        </li>
      );
    }

    return (
      <li key={itemKey(item)} className="relative grid grid-cols-[2.75rem_2.5rem_minmax(0,1fr)] gap-x-2.5 pb-4">
        {/* The rail: a 2px line from under this circle to the next one. */}
        {!last && (
          <span aria-hidden="true" className="absolute top-11 bottom-0 left-[73px] w-0.5 bg-[var(--color-border)]" />
        )}
        <span className="pt-2 text-right text-base tabular-nums text-[var(--color-text-muted)]">
          {clock(item.at)}
        </span>
        <span className="relative">{dot}</span>
        <div className="min-w-0">{body}</div>
      </li>
    );
  };

  const groupLabel = (g: TimelineGroup) =>
    g.period === "summary" ? t("summaryGroup", { time: clock(g.items[0].at) }) : t(`period.${g.period}`);

  const canChange = (e: ReportEntry) => canWrite && isToday && e.contributor_id === viewerId;

  return (
    <>
      <div data-testid="timeline-rail">
        {groups.map((g, gi) => (
          <section key={`${g.period}-${gi}`} aria-label={groupLabel(g)}>
            <h3
              className={cn(
                "mt-2 mb-2 text-base font-semibold tracking-wide text-[var(--color-text-muted)] uppercase",
                g.period === "summary" ? "flex items-center gap-2" : "ml-[104px]"
              )}
            >
              {g.period === "summary" && <ClipboardList size={18} aria-hidden="true" className="shrink-0" />}
              {groupLabel(g)}
            </h3>
            <ul>{g.items.map(renderItem)}</ul>
          </section>
        ))}
      </div>

      {openEntry && (
        <EntrySheet
          entry={openEntry}
          title={entryTitle(openEntry)}
          time={clock(openEntry.occurred_at)}
          loggedBy={who(openEntry.contributor_id, openEntry.contributor_name, openEntry.contributor_role)}
          loggedByClass={inkOf(openEntry.contributor_id, openEntry.contributor_role)}
          canEdit={canChange(openEntry) && !openEntry.is_summary && !doseEntryInfo(openEntry)}
          canDelete={canChange(openEntry)}
          workspaceId={props.workspaceId}
          recipientId={props.recipientId}
          onClose={() => setOpenEntry(null)}
          onEdit={() => {
            setEditing((prev) => ({ entry: openEntry, key: (prev?.key ?? 0) + 1 }));
            setOpenEntry(null);
          }}
          onDeleted={() => {
            setOpenEntry(null);
            router.refresh();
          }}
        />
      )}

      {editing && (
        <LoggingSheet
          key={editing.key}
          open
          onClose={() => setEditing(null)}
          recipientId={props.recipientId}
          recipientName={props.recipientName}
          workspaceId={props.workspaceId}
          modules={props.modules}
          editEntry={editing.entry}
          onLogged={() => router.refresh()}
        />
      )}
    </>
  );
}

/** The entry's note, measurement or summary count, under its title. */
function EntryDetail({ entry }: { entry: ReportEntry }) {
  const tHealth = useTranslations("health");
  const dose = doseEntryInfo(entry);
  const measurement =
    entry.value_json && entry.subcategory && VITAL_SPECS[entry.subcategory]
      ? formatVitalMeasurement(entry.subcategory, entry.value_json)
      : "";
  return (
    <>
      {dose && (
        <span className="block text-base text-[var(--color-text)]" data-testid="timeline-dose-detail">
          {[dose.dose, tHealth(`doseStatus.${dose.status}`)].filter(Boolean).join(" · ")}
        </span>
      )}
      {measurement && (
        <span className="block text-base font-semibold tabular-nums text-[var(--color-text)]">{measurement}</span>
      )}
      {entry.value_number !== undefined && entry.value_number !== null && (
        <span className="block text-base font-semibold tabular-nums text-[var(--color-text)]">×{entry.value_number}</span>
      )}
      {entry.value_text && (
        <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{entry.value_text}</span>
      )}
    </>
  );
}

function EntrySheet({
  entry,
  title,
  time,
  loggedBy,
  loggedByClass,
  canEdit,
  canDelete,
  workspaceId,
  recipientId,
  onClose,
  onEdit,
  onDeleted,
}: {
  entry: ReportEntry;
  title: string;
  time: string;
  loggedBy: string;
  loggedByClass: string;
  canEdit: boolean;
  canDelete: boolean;
  workspaceId: string;
  recipientId: string;
  onClose: () => void;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("timeline");
  const tCommon = useTranslations("common");
  const tCategories = useTranslations("reports.categories");
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const style = categoryStyle(entry.category);

  const remove = useCallback(async () => {
    setDeleting(true);
    setError(null);
    try {
      await recipientApi.deleteEntry(workspaceId, recipientId, entry.id);
      toast.success(t("deletedToast", { what: title }));
      onDeleted();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("deleteFailed"));
      setDeleting(false);
    }
  }, [workspaceId, recipientId, entry.id, t, title, onDeleted]);

  const footer = confirming ? (
    <div className="grid grid-cols-2 gap-3">
      <button
        type="button"
        autoFocus
        onClick={() => setConfirming(false)}
        disabled={deleting}
        className="btn-base btn-secondary touch-target text-base"
      >
        {tCommon("cancel")}
      </button>
      <button
        type="button"
        onClick={() => void remove()}
        disabled={deleting}
        aria-busy={deleting}
        data-testid="entry-delete-confirm"
        className="btn-base btn-danger touch-target text-base"
      >
        {deleting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        {t("delete")}
      </button>
    </div>
  ) : canEdit || canDelete ? (
    <div className="grid grid-cols-2 gap-3">
      {canEdit ? (
        <button
          type="button"
          onClick={onEdit}
          data-testid="entry-edit"
          className="btn-base btn-secondary touch-target text-base"
        >
          <Pencil size={20} aria-hidden="true" />
          {t("edit")}
        </button>
      ) : (
        <span />
      )}
      <button
        type="button"
        onClick={() => setConfirming(true)}
        data-testid="entry-delete"
        className="btn-base touch-target border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
      >
        <Trash2 size={20} aria-hidden="true" />
        {t("delete")}
      </button>
    </div>
  ) : (
    <button type="button" onClick={onClose} className="btn-base btn-secondary touch-target w-full text-base">
      {tCommon("close")}
    </button>
  );

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={confirming ? t("deleteTitle") : title}
      subtitle={confirming ? undefined : `${tCategories(entry.category as LogCategory)} · ${time}`}
      leading={
        confirming ? undefined : (
          <span
            aria-hidden="true"
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-md ${style.soft} ${style.ink}`}
          >
            <style.icon size={24} />
          </span>
        )
      }
      footer={footer}
      closeLabel={tCommon("close")}
    >
      <div className="space-y-3 pb-1" data-testid="entry-sheet">
        {confirming ? (
          <p className="text-base text-[var(--color-text-muted)]">{t("deleteBody", { what: title, time })}</p>
        ) : (
          <>
            <p className="text-base">
              <EntryDetail entry={entry} />
            </p>
            {entry.photo_urls.length > 0 && (
              <ul className="grid grid-cols-2 gap-2">
                {entry.photo_urls.map((url) => (
                  <li key={url}>
                    <a href={url} target="_blank" rel="noopener noreferrer" className="block">
                      <img
                        src={url}
                        alt=""
                        className="aspect-square w-full rounded-md border border-[var(--color-border)] bg-[var(--color-accent-soft)] object-cover"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <p className={cn("text-base", loggedByClass)}>{t("loggedBy", { who: loggedBy })}</p>
          </>
        )}
        {error && (
          <p role="alert" className="text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </div>
    </BottomSheet>
  );
}

// INC-ACK (PRD §6.5): owner-only acknowledge with an optional comment, inline
// in the incident card.
function AckButton({ incident, workspaceId }: { incident: Incident; workspaceId: string }) {
  const t = useTranslations("incidents");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const acknowledge = useCallback(async () => {
    setSubmitting(true);
    setError(null);
    try {
      await incidentApi.acknowledge(workspaceId, incident.id, { comment: comment.trim() || undefined });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("ackErrorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }, [comment, workspaceId, incident.id, router, t]);

  if (incident.acknowledged_at) {
    return (
      <div className="mt-3 flex items-start gap-2 rounded-md bg-[var(--color-accent-soft)] px-3 py-2 text-base text-[var(--color-accent-ink)]">
        <CircleCheck size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div>
          <p className="font-semibold">{t("acknowledged")}</p>
          {incident.ack_comment && <p className="mt-0.5">{incident.ack_comment}</p>}
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn-base btn-secondary touch-target mt-3 w-full text-base"
      >
        <CircleCheck size={20} aria-hidden="true" />
        <span>{t("acknowledge")}</span>
      </button>
    );
  }

  return (
    <div className="mt-3 space-y-2">
      <textarea
        rows={2}
        maxLength={500}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder={t("ackCommentPlaceholder")}
        className="input-base h-auto! w-full resize-none py-3!"
      />
      {error && (
        <p role="alert" className="text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setOpen(false)} className="btn-base btn-secondary touch-target text-base">
          {t("ackCancel")}
        </button>
        <button
          type="button"
          onClick={acknowledge}
          disabled={submitting}
          className="btn-base btn-primary touch-target text-base disabled:opacity-50"
        >
          {submitting ? t("ackSubmitting") : t("acknowledge")}
        </button>
      </div>
    </div>
  );
}
