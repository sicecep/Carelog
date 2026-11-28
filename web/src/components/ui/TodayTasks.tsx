"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, TriangleAlert } from "lucide-react";
import { taskApi, type Task } from "@/lib/api-client";

/** An open task as Hari Ini shows it; the server works out the labels. */
export interface TodayTask {
  task: Task;
  /** "14.00", "Hari ini" or "Sel, 2 Des · 09.00", in the workspace timezone. */
  dueLabel: string;
  overdue: boolean;
}

interface TodayTasksProps {
  workspaceId: string;
  /** Open tasks, overdue first, then by due time. */
  tasks: TodayTask[];
  /** "Semua": where the full task list lives. */
  allHref: string;
  /** Owner home: "Tugas (n)" (workspace tasks) instead of "Tugas saya (n)". */
  owner?: boolean;
}

// The home screen shows the most urgent few; "Semua" has the rest.
const VISIBLE_TASKS = 3;

/**
 * "Tugas saya (n)" on the caregiver Hari Ini (spec §1.9, §4): above today's
 * entries so overdue work is seen without scrolling. A 56px circle marks a
 * task done in place, and the toast offers "Urungkan" (the API reopens a done
 * task as todo).
 */
export function TodayTasks({ workspaceId, tasks, allHref, owner = false }: TodayTasksProps) {
  const t = useTranslations("tasks");
  const [list, setList] = useState<TodayTask[]>(tasks);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const restore = (item: TodayTask, index: number) =>
    setList((prev) => {
      if (prev.some((x) => x.task.id === item.task.id)) return prev;
      const next = [...prev];
      next.splice(Math.min(index, next.length), 0, item);
      return next;
    });

  const undo = (item: TodayTask, index: number) => {
    startTransition(async () => {
      try {
        await taskApi.updateStatus(workspaceId, item.task.id, "todo");
        restore({ ...item, task: { ...item.task, status: "todo" } }, index);
      } catch {
        setError(t("errorGeneric"));
      }
    });
  };

  const complete = (item: TodayTask) => {
    setError(null);
    const index = list.findIndex((x) => x.task.id === item.task.id);
    // Optimistic: the row leaves at once so the list doesn't lag the tap.
    setList((prev) => prev.filter((x) => x.task.id !== item.task.id));
    startTransition(async () => {
      try {
        await taskApi.updateStatus(workspaceId, item.task.id, "done");
        toast.success(t("completedToast"), {
          action: { label: t("undo"), onClick: () => undo(item, index) },
        });
      } catch {
        restore(item, index);
        setError(t("errorGeneric"));
      }
    });
  };

  return (
    <section aria-labelledby="home-tasks-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="home-tasks-heading" className="text-xl font-semibold text-[var(--color-text)]">
          {t(owner ? "homeOwnerTitleCount" : "homeTitleCount", { count: list.length })}
        </h2>
        <Link
          href={allHref}
          className="touch-target inline-flex items-center px-2 text-base font-medium text-[var(--color-accent)]"
        >
          {t("homeAll")}
        </Link>
      </div>

      {list.length === 0 ? (
        <p className="card text-base text-[var(--color-text-muted)]">{t("homeEmpty")}</p>
      ) : (
        <ul className="space-y-3">
          {list.slice(0, VISIBLE_TASKS).map((item) => (
            <li key={item.task.id} className="card flex items-center gap-3 p-3!">
              <button
                type="button"
                onClick={() => complete(item)}
                disabled={pending}
                aria-label={t("completeAria", { title: item.task.title })}
                data-testid={`home-task-done-${item.task.id}`}
                className="group touch-target flex shrink-0 items-center justify-center rounded-full"
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--color-border-control)] text-transparent transition-colors group-hover:border-[var(--color-accent)] group-hover:text-[var(--color-accent)]"
                >
                  <Check size={18} />
                </span>
              </button>
              <div className="min-w-0 flex-1">
                <p className="text-base font-semibold wrap-anywhere text-[var(--color-text)]">
                  {item.task.title}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-base text-[var(--color-text-muted)]">
                  <span className="tabular-nums">
                    {[item.task.recipient_name, item.dueLabel].filter(Boolean).join(" · ")}
                  </span>
                  {item.overdue && (
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--color-error-ink)]">
                      <TriangleAlert size={16} aria-hidden="true" />
                      {t("overdue")}
                    </span>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </section>
  );
}
