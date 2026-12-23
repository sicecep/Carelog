"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { Bell, CalendarCheck, Clock, Lock, Pill, Smartphone, UserRound, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { notificationApi, APIError, type Notification } from "@/lib/api-client";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { formatPlanTime } from "@/lib/medication";

// Icon circle per type, in its status colour (landing-and-account-flows.md
// §4): locked = error, overdue task = warning, new device = info.
const TYPE_STYLE: Record<string, { icon: LucideIcon; tone: string }> = {
  caregiver_pin_locked: { icon: Lock, tone: "bg-[var(--color-error-soft)] text-[var(--color-error-ink)]" },
  task_overdue: { icon: Clock, tone: "bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]" },
  caregiver_new_device: { icon: Smartphone, tone: "bg-[var(--color-contrib-c1-soft)] text-[var(--color-contrib-c1-ink)]" },
  username_changed: { icon: UserRound, tone: "bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]" },
  // Warning, never error: an unrecorded dose is not an emergency (PRD §6.12).
  medication_unrecorded: { icon: Pill, tone: "bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]" },
  medication_not_given: { icon: Pill, tone: "bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]" },
  health_visit_upcoming: { icon: CalendarCheck, tone: "bg-[var(--color-success-soft)] text-[var(--color-success-ink)]" },
};
const FALLBACK_STYLE = { icon: Bell, tone: "bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]" };

const MINUTE_MS = 60_000;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;

/** "5 menit lalu", "kemarin": relative to now, in the app locale. */
function relativeTime(iso: string, locale: string, justNow: string): string {
  const mins = Math.round((Date.parse(iso) - Date.now()) / MINUTE_MS);
  if (Number.isNaN(mins)) return "";
  if (Math.abs(mins) < 1) return justNow;
  const rtf = new Intl.RelativeTimeFormat(locale === "id" ? "id" : "en", { numeric: "auto" });
  if (Math.abs(mins) < HOUR_MIN) return rtf.format(mins, "minute");
  if (Math.abs(mins) < DAY_MIN) return rtf.format(Math.round(mins / HOUR_MIN), "hour");
  return rtf.format(Math.round(mins / DAY_MIN), "day");
}

interface NotificationBellProps {
  workspaceId: string;
  locale: string;
  initial: Notification[];
  initialUnread: number;
}

// CareLog's households are in Indonesia. A fixed zone (not the runtime's)
// keeps the server render and the phone's hydration identical.
const ALERT_TIME_ZONE = "Asia/Jakarta";

/** "08.12" / "8:12 AM" for an RFC 3339 instant; empty when unparseable. */
function formatClock(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ALERT_TIME_ZONE,
  }).format(d);
}

/**
 * In-app notification centre (NOT-002). Fed by the TSK-003 overdue task
 * sweep and the caregiver sign-in alerts (login revamp §5.2, §5.3, §6); the
 * payload is read per type so new producers slot in without changing the
 * panel.
 *
 * Rendered from server-fetched data rather than polling: an overdue alert is
 * not time-critical to the second, and a 15-second poll on every page for
 * every user is real battery cost on the phones this app targets.
 */
export function NotificationBell({
  workspaceId,
  locale,
  initial,
  initialUnread,
}: NotificationBellProps) {
  const t = useTranslations("notifications");
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>(initial);
  const [unread, setUnread] = useState(initialUnread);
  const [, startTransition] = useTransition();

  const markAllRead = () => {
    startTransition(async () => {
      try {
        await notificationApi.markAllRead(workspaceId);
        setItems((prev) =>
          prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() }))
        );
        setUnread(0);
      } catch (err) {
        // A failed mark-read is not worth an error banner over the panel —
        // the badge simply stays, which is the honest state.
        console.error("notifications: mark all read failed", err instanceof APIError ? err.message : err);
      }
    });
  };

  // Renders one notification from its type + payload. Unknown types render
  // their title only, so a notification produced by a newer server version
  // degrades instead of crashing the panel.
  const renderBody = (n: Notification): string | null => {
    if (n.type === "caregiver_new_device") {
      return t("newDeviceBody", {
        name: n.payload.caregiver_name ?? "",
        device: n.payload.device || "?",
        time: formatClock(n.payload.signed_in_at, locale),
      });
    }
    if (n.type === "caregiver_pin_locked") {
      return t("pinLockedBody", { name: n.payload.caregiver_name ?? "" });
    }
    if (n.type === "username_changed") {
      return t("usernameChangedBody", {
        username: n.payload.username ?? "",
        owner: n.payload.changed_by_name || t("someone"),
      });
    }
    if (n.type === "medication_unrecorded" || n.type === "medication_not_given") {
      const values = {
        medicine: n.payload.medicine_name ?? "",
        recipient: n.payload.recipient_name ?? "",
        time: n.payload.due_time ? formatPlanTime(n.payload.due_time, locale) : "",
      };
      return n.type === "medication_unrecorded" ? t("medicationUnrecordedBody", values) : t("medicationNotGivenBody", values);
    }
    if (n.type === "health_visit_upcoming") {
      return t("visitUpcomingBody", { recipient: n.payload.recipient_name ?? "" });
    }
    if (n.type === "task_overdue") {
      const due = n.payload.due_time
        ? `${n.payload.due_date} ${n.payload.due_time}`
        : n.payload.due_date;
      return t("taskOverdueBody", {
        task: n.payload.task_title ?? "",
        recipient: n.payload.recipient_name ?? "",
        due: due ?? "",
      });
    }
    return null;
  };

  const renderTitle = (n: Notification): string => {
    switch (n.type) {
      case "task_overdue":
        return t("taskOverdueTitle");
      case "caregiver_new_device":
        return t("newDeviceTitle");
      case "caregiver_pin_locked":
        return t("pinLockedTitle");
      case "username_changed":
        return t("usernameChangedTitle");
      case "medication_unrecorded":
        return t("medicationUnrecordedTitle");
      case "medication_not_given":
        return t("medicationNotGivenTitle");
      case "health_visit_upcoming":
        return t("visitUpcomingTitle");
      default:
        return n.type;
    }
  };

  // Where tapping an item goes: Tim for caregiver sign-in alerts, the
  // recipient's Tugas for an overdue task, Akun for a renamed username.
  const targetOf = (n: Notification): string | null => {
    switch (n.type) {
      case "caregiver_pin_locked":
      case "caregiver_new_device":
        return `/${locale}/careteam`;
      case "task_overdue":
        return n.payload.recipient_id ? `/${locale}/recipients/${n.payload.recipient_id}?tab=tasks` : null;
      case "medication_unrecorded":
      case "medication_not_given":
        return n.payload.recipient_id ? `/${locale}/recipients/${n.payload.recipient_id}?tab=health` : null;
      case "health_visit_upcoming":
        return n.payload.recipient_id ? `/${locale}/recipients/${n.payload.recipient_id}/health/visits` : null;
      case "username_changed":
        return `/${locale}/settings`;
      default:
        return n.payload.recipient_id ? `/${locale}/recipients/${n.payload.recipient_id}` : null;
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("openAria", { count: unread })}
        aria-expanded={open}
        data-testid="notification-bell"
        className="btn-base btn-secondary btn-icon touch-target relative"
      >
        <Bell size={20} aria-hidden="true" />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-error-ink)] px-1 text-xs font-bold text-[var(--color-text-inverse)]"
          >
            {unread}
          </span>
        )}
      </button>

      {open && (
        <BottomSheet
          open
          onClose={() => setOpen(false)}
          title={t("title")}
          subtitle={unread > 0 ? t("unreadCount", { count: unread }) : undefined}
          closeLabel={t("close")}
        >
          <div className="pb-1" data-testid="notification-sheet">
            {unread > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                data-testid="notification-mark-all"
                className="touch-target -mt-1 mb-2 ml-auto flex items-center rounded-md px-2 text-base font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
              >
                {t("markAllRead")}
              </button>
            )}
            {items.length === 0 ? (
              <p className="py-6 text-center text-base text-[var(--color-text-muted)]">{t("empty")}</p>
            ) : (
              <ul className="space-y-1.5">
                {items.map((n) => {
                  const body = renderBody(n);
                  const href = targetOf(n);
                  const { icon: Icon, tone } = TYPE_STYLE[n.type] ?? FALLBACK_STYLE;
                  const content = (
                    <>
                      <span aria-hidden="true" className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-full", tone)}>
                        <Icon size={20} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-semibold text-[var(--color-text)]">{renderTitle(n)}</span>
                        {body && <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{body}</span>}
                        <span className="block text-base text-[var(--color-text-muted)]">{relativeTime(n.created_at, locale, t("justNow"))}</span>
                      </span>
                      {!n.read_at && (
                        <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                      )}
                    </>
                  );
                  const cls = cn(
                    "flex w-full gap-3 rounded-lg p-3 text-left",
                    n.read_at ? "bg-[var(--color-surface)]" : "bg-[var(--color-accent-soft)]"
                  );
                  return (
                    <li key={n.id} data-testid={`notification-${n.id}`} data-unread={!n.read_at || undefined}>
                      {href ? (
                        <Link href={href} onClick={() => setOpen(false)} className={cn(cls, "hover:bg-[var(--color-surface-hover)]")}>
                          {content}
                        </Link>
                      ) : (
                        <div className={cls}>{content}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </BottomSheet>
      )}
    </>
  );
}
