"use client";

// The recipient Tugas tab (docs/design/recipient-page.md §4; OWN-006,
// TSK-001, TSK-002). "Belum selesai (n)", overdue first; a 56px circle marks
// a task done with "Urungkan" (decided 2026-12-04, like Hari Ini); a row
// opens the task sheet; "Selesai minggu ini (n)" expands in place. Owners
// add, edit and delete tasks; the assignee (or an owner) changes status.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, ChevronDown, ClipboardList, Loader2, Pencil, Play, Plus, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, taskApi, type AssignedCaregiver, type Task, type TaskInput } from "@/lib/api-client";
import { firstName } from "@/lib/today";
import { shiftDay } from "@/lib/day";
import type { DoneTask, OpenTask } from "@/lib/tasks";
import { BottomSheet } from "./BottomSheet";
import { CHIP, CHIP_ON } from "./sheet-fields";

// Server limits (service task validation).
const TITLE_MAX = 100;
const DESCRIPTION_MAX = 500;

export interface RecipientTasksProps {
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  /** Owner: add, edit and delete. */
  canManage: boolean;
  viewerId: string;
  /** Today in the workspace timezone, YYYY-MM-DD (the form's "Hari ini"). */
  today: string;
  open: OpenTask[];
  done: DoneTask[];
  /** People with access to this recipient: the assignee choices. */
  assignable: AssignedCaregiver[];
  /** user id → full name, for "dibuat oleh …". */
  names: Record<string, string>;
}

export function RecipientTasks(props: RecipientTasksProps) {
  const { canManage, viewerId, open, done } = props;
  const t = useTranslations("tasks");
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [showDone, setShowDone] = useState(false);
  const [detail, setDetail] = useState<{ task: Task; dueLabel?: string; overdue?: boolean } | null>(null);
  const [form, setForm] = useState<{ task?: Task; key: number } | null>(null);
  const [pending, startTransition] = useTransition();

  const nameOf = (userId?: string) =>
    !userId ? t("unassigned") : userId === viewerId ? t("you") : firstName(props.names[userId]) || t("someone");
  const canAdvance = (task: Task) => canManage || (!!task.assigned_to && task.assigned_to === viewerId);
  const visibleOpen = open.filter((o) => !hidden.has(o.task.id));

  // The circle: done at once, "Urungkan" reopens it (the API reopens a done
  // task as todo).
  const complete = (task: Task) => {
    setHidden((prev) => new Set(prev).add(task.id));
    startTransition(async () => {
      try {
        await taskApi.updateStatus(props.workspaceId, task.id, "done");
        toast.success(t("completedToast"), {
          action: {
            label: t("undo"),
            onClick: () =>
              void taskApi.updateStatus(props.workspaceId, task.id, "todo").then(() => {
                setHidden((prev) => {
                  const next = new Set(prev);
                  next.delete(task.id);
                  return next;
                });
                router.refresh();
              }),
          },
        });
        router.refresh();
      } catch {
        setHidden((prev) => {
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
        toast.error(t("errorGeneric"));
      }
    });
  };

  const row = (task: Task, meta: string, opts: { overdue?: boolean; dueLabel?: string; isDone?: boolean }) => {
    const advance = canAdvance(task) && !opts.isDone;
    return (
      <li
        key={task.id}
        data-testid={`task-row-${task.id}`}
        className="flex items-center gap-1 rounded-lg border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface)] py-1.5 pr-3"
      >
        {advance ? (
          <button
            type="button"
            onClick={() => complete(task)}
            disabled={pending}
            aria-label={t("completeAria", { title: task.title })}
            data-testid={`task-done-${task.id}`}
            className="group touch-target flex shrink-0 items-center justify-center rounded-full"
          >
            <StatusCircle status={task.status} />
          </button>
        ) : (
          <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center">
            <StatusCircle status={task.status} muted={!opts.isDone} />
          </span>
        )}
        <button
          type="button"
          onClick={() => setDetail({ task, dueLabel: opts.dueLabel, overdue: opts.overdue })}
          data-testid={`task-open-${task.id}`}
          className="min-h-14 min-w-0 flex-1 rounded-md py-1 text-left"
        >
          <span
            className={cn(
              "block font-semibold wrap-anywhere",
              opts.isDone ? "text-[var(--color-text-muted)] line-through" : "text-[var(--color-text)]"
            )}
          >
            {task.title}
          </span>
          <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{meta}</span>
          <StatusTag status={task.status} overdue={opts.overdue} />
        </button>
      </li>
    );
  };

  return (
    <section aria-labelledby="tasks-open-heading" className="space-y-3" data-testid="recipient-tasks">
      {open.length === 0 && done.length === 0 ? (
        <div className="card text-center" data-testid="tasks-empty">
          <ClipboardList size={40} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
          <p className="font-semibold text-[var(--color-text)]">{t("empty")}</p>
          {canManage && (
            <button
              type="button"
              onClick={() => setForm({ key: Date.now() })}
              data-testid="task-add"
              className="btn-base btn-secondary touch-target mt-3 w-full text-base"
            >
              <Plus size={20} aria-hidden="true" />
              {t("add")}
            </button>
          )}
        </div>
      ) : (
        <>
          {canManage && (
            <button
              type="button"
              onClick={() => setForm({ key: Date.now() })}
              data-testid="task-add"
              className="btn-base btn-secondary touch-target w-full text-base"
            >
              <Plus size={20} aria-hidden="true" />
              {t("add")}
            </button>
          )}

          <h2 id="tasks-open-heading" className="text-lg font-semibold text-[var(--color-text)]">
            {t("openTitle", { count: visibleOpen.length })}
          </h2>
          {visibleOpen.length === 0 ? (
            <p className="text-base text-[var(--color-text-muted)]">{t("allDone")}</p>
          ) : (
            <ul className="space-y-2" data-testid="tasks-open">
              {visibleOpen.map(({ task, dueLabel, overdue }) =>
                row(task, `${dueLabel} · ${nameOf(task.assigned_to)}`, { overdue, dueLabel })
              )}
            </ul>
          )}

          {done.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowDone((v) => !v)}
                aria-expanded={showDone}
                aria-controls="tasks-done"
                data-testid="tasks-done-toggle"
                className="touch-target flex w-full items-center justify-between rounded-md px-1 text-left text-lg font-semibold text-[var(--color-text)]"
              >
                {t("doneTitle", { count: done.length })}
                <ChevronDown
                  size={22}
                  aria-hidden="true"
                  className={cn("shrink-0 transition-transform", showDone && "rotate-180")}
                />
              </button>
              {showDone && (
                <ul id="tasks-done" className="mt-1 space-y-2">
                  {done.map(({ task, doneLabel }) =>
                    row(task, t("doneMeta", { day: doneLabel, name: nameOf(task.completed_by ?? task.assigned_to) }), {
                      isDone: true,
                    })
                  )}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {detail && (
        <TaskSheet
          {...props}
          task={detail.task}
          dueLabel={detail.dueLabel}
          overdue={detail.overdue}
          canAdvance={canAdvance(detail.task)}
          assigneeName={nameOf(detail.task.assigned_to)}
          creatorName={nameOf(detail.task.created_by)}
          onClose={() => setDetail(null)}
          onEdit={() => {
            setForm({ task: detail.task, key: Date.now() });
            setDetail(null);
          }}
        />
      )}
      {form && <TaskFormSheet key={form.key} {...props} task={form.task} onClose={() => setForm(null)} />}
    </section>
  );
}

function StatusCircle({ status, muted }: { status: Task["status"]; muted?: boolean }) {
  if (status === "done") {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-text-inverse)]">
        <Check size={18} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-full border-2 text-transparent transition-colors",
        muted
          ? "border-dashed border-[var(--color-border-control)] opacity-60"
          : "border-[var(--color-border-control)] group-hover:border-[var(--color-accent)] group-hover:text-[var(--color-accent)]",
        status === "in_progress" && "border-[var(--color-info)] bg-[var(--color-info-soft)]"
      )}
    >
      {status === "in_progress" ? (
        <span className="h-3 w-3 rounded-full bg-[var(--color-info)]" />
      ) : (
        <Check size={18} aria-hidden="true" />
      )}
    </span>
  );
}

function StatusTag({ status, overdue }: { status: Task["status"]; overdue?: boolean }) {
  const t = useTranslations("tasks");
  if (overdue && status !== "done") {
    return (
      <span className="mt-0.5 inline-flex items-center gap-1 rounded-sm bg-[var(--color-error-soft)] px-2 text-base font-semibold text-[var(--color-error-ink)]">
        <TriangleAlert size={16} aria-hidden="true" />
        {t("overdue")}
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="mt-0.5 inline-flex rounded-sm bg-[var(--color-info-soft)] px-2 text-base font-semibold text-[var(--color-info-ink)]">
        {t("statusInProgress")}
      </span>
    );
  }
  return null;
}

function TaskSheet({
  task,
  dueLabel,
  overdue,
  canAdvance,
  canManage,
  assigneeName,
  creatorName,
  recipientId,
  recipientName,
  workspaceId,
  onClose,
  onEdit,
}: RecipientTasksProps & {
  task: Task;
  dueLabel?: string;
  overdue?: boolean;
  canAdvance: boolean;
  assigneeName: string;
  creatorName: string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const t = useTranslations("tasks");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, toastKey: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      toast.success(t(toastKey));
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("errorGeneric"));
      setBusy(false);
    }
  };
  const setStatus = (status: Task["status"], toastKey: string) =>
    void run(() => taskApi.updateStatus(workspaceId, task.id, status), toastKey);

  const footer = confirming ? (
    <div className="grid grid-cols-2 gap-3">
      <button type="button" autoFocus onClick={() => setConfirming(false)} disabled={busy} className="btn-base btn-secondary touch-target text-base">
        {tCommon("cancel")}
      </button>
      <button
        type="button"
        onClick={() => void run(() => taskApi.remove(workspaceId, recipientId, task.id), "deletedToast")}
        disabled={busy}
        data-testid="task-delete-confirm"
        className="btn-base btn-danger touch-target text-base"
      >
        {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        {t("delete")}
      </button>
    </div>
  ) : (
    <div className="grid gap-2.5">
      {canAdvance && task.status !== "done" && (
        <button
          type="button"
          onClick={() => setStatus("done", "completedToast")}
          disabled={busy}
          data-testid="task-mark-done"
          className="btn-base btn-primary touch-target text-base"
        >
          <Check size={20} aria-hidden="true" />
          {t("markDone")}
        </button>
      )}
      {canAdvance && task.status === "todo" && (
        <button
          type="button"
          onClick={() => setStatus("in_progress", "startedToast")}
          disabled={busy}
          data-testid="task-start"
          className="btn-base btn-secondary touch-target text-base"
        >
          <Play size={20} aria-hidden="true" />
          {t("start")}
        </button>
      )}
      {canAdvance && task.status === "done" && (
        <button
          type="button"
          onClick={() => setStatus("todo", "reopenedToast")}
          disabled={busy}
          data-testid="task-reopen"
          className="btn-base btn-secondary touch-target text-base"
        >
          <RotateCcw size={20} aria-hidden="true" />
          {t("reopen")}
        </button>
      )}
      {canManage && (
        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" onClick={onEdit} disabled={busy} data-testid="task-edit" className="btn-base btn-secondary touch-target text-base">
            <Pencil size={20} aria-hidden="true" />
            {t("edit")}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={busy}
            data-testid="task-delete"
            className="btn-base touch-target border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
          >
            <Trash2 size={20} aria-hidden="true" />
            {t("delete")}
          </button>
        </div>
      )}
      {!canAdvance && !canManage && (
        <button type="button" onClick={onClose} className="btn-base btn-secondary touch-target text-base">
          {tCommon("close")}
        </button>
      )}
    </div>
  );

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={confirming ? t("deleteTitle") : task.title}
      subtitle={confirming ? undefined : t("forRecipient", { name: recipientName })}
      footer={footer}
      closeLabel={tCommon("close")}
    >
      <div className="space-y-2 pb-1 text-base" data-testid="task-sheet">
        {confirming ? (
          <p className="text-[var(--color-text-muted)]">{t("deleteBody", { title: task.title })}</p>
        ) : (
          <>
            <StatusTag status={task.status} overdue={overdue} />
            {task.description && <p className="whitespace-pre-line wrap-anywhere text-[var(--color-text)]">{task.description}</p>}
            {dueLabel && <p className="text-[var(--color-text-muted)]">{t("dueLine", { due: dueLabel })}</p>}
            <p className="text-[var(--color-text-muted)]">{t("whoLine", { assignee: assigneeName, creator: creatorName })}</p>
          </>
        )}
        {error && (
          <p role="alert" className="text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </div>
    </BottomSheet>
  );
}

type When = "today" | "tomorrow" | "pick";

function TaskFormSheet({
  task,
  recipientId,
  recipientName,
  workspaceId,
  today,
  assignable,
  viewerId,
  onClose,
}: RecipientTasksProps & { task?: Task; onClose: () => void }) {
  const t = useTranslations("tasks");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const tomorrow = shiftDay(today, 1);
  const initialDate = task?.due_date ?? today;
  const [title, setTitle] = useState(task?.title ?? "");
  const [assignee, setAssignee] = useState(task?.assigned_to ?? "");
  const [when, setWhen] = useState<When>(initialDate === today ? "today" : initialDate === tomorrow ? "tomorrow" : "pick");
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(task?.due_time ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dueDate = when === "today" ? today : when === "tomorrow" ? tomorrow : date;
  const canSave = title.trim() !== "" && dueDate !== "";

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    // Empty optional fields go as undefined: the API rejects "" as a malformed UUID/time.
    const body: TaskInput = {
      title: title.trim(),
      due_date: dueDate,
      description: description.trim() || undefined,
      assigned_to: assignee || undefined,
      due_time: time || undefined,
    };
    try {
      if (task) await taskApi.update(workspaceId, recipientId, task.id, body);
      else await taskApi.create(workspaceId, recipientId, body);
      toast.success(t(task ? "updatedToast" : "createdToast"));
      router.refresh();
      onClose();
    } catch (err) {
      setError(
        err instanceof APIError && err.code === "invalid_assignee"
          ? t("errorAssignee")
          : err instanceof APIError && err.status < 500
            ? err.message
            : t("errorGeneric")
      );
      setSaving(false);
    }
  };

  const chip = (on: boolean, label: string, onClick: () => void, testId: string) => (
    <button
      key={testId}
      type="button"
      onClick={onClick}
      aria-pressed={on}
      data-testid={testId}
      className={cn(CHIP, "w-auto px-4", on && CHIP_ON)}
    >
      {on && <Check size={18} aria-hidden="true" />}
      {label}
    </button>
  );
  const label = "mb-2 block text-base font-semibold text-[var(--color-text)]";

  return (
    <BottomSheet
      open
      onClose={() => !saving && onClose()}
      preventDismiss={title !== (task?.title ?? "") || description !== (task?.description ?? "")}
      title={task ? t("editTitle") : t("addTitle")}
      subtitle={t("forRecipient", { name: recipientName })}
      closeLabel={tCommon("close")}
      footer={
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canSave || saving}
          aria-busy={saving}
          data-testid="task-save"
          className="btn-base btn-primary touch-target w-full text-base disabled:opacity-50"
        >
          {saving && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("saveTask")}
        </button>
      }
    >
      <div className="space-y-4 pb-1">
        <div>
          <label htmlFor="task-title" className={label}>
            {t("fieldTitle")}
          </label>
          <input
            id="task-title"
            type="text"
            maxLength={TITLE_MAX}
            value={title}
            disabled={saving}
            placeholder={t("fieldTitlePlaceholder")}
            onChange={(e) => setTitle(e.target.value)}
            className="input-base w-full"
          />
        </div>

        <fieldset>
          <legend className={label}>{t("fieldAssignee")}</legend>
          <div className="flex flex-wrap gap-2">
            {assignable.map((c) =>
              chip(
                assignee === c.user_id,
                c.user_id === viewerId ? t("you") : firstName(c.full_name) || c.email,
                () => setAssignee(c.user_id),
                `task-assignee-${c.user_id}`
              )
            )}
            {chip(assignee === "", t("fieldAssigneeNobody"), () => setAssignee(""), "task-assignee-none")}
          </div>
        </fieldset>

        <fieldset>
          <legend className={label}>{t("fieldWhen")}</legend>
          <div className="flex flex-wrap gap-2">
            {chip(when === "today", t("today"), () => setWhen("today"), "task-when-today")}
            {chip(when === "tomorrow", t("tomorrow"), () => setWhen("tomorrow"), "task-when-tomorrow")}
            {chip(when === "pick", t("pickDate"), () => setWhen("pick"), "task-when-pick")}
          </div>
          {when === "pick" && (
            <>
              <label htmlFor="task-due-date" className="sr-only">
                {t("fieldDueDate")}
              </label>
              <input
                id="task-due-date"
                type="date"
                value={date}
                min={today}
                onChange={(e) => setDate(e.target.value)}
                className="input-base mt-2 w-full"
              />
            </>
          )}
        </fieldset>

        <div>
          <label htmlFor="task-due-time" className={label}>
            {t("fieldDueTime")}
          </label>
          <input
            id="task-due-time"
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="input-base w-full"
          />
        </div>

        <div>
          <label htmlFor="task-description" className={label}>
            {t("fieldDescription")}
          </label>
          <textarea
            id="task-description"
            rows={3}
            maxLength={DESCRIPTION_MAX}
            value={description}
            placeholder={t("fieldDescriptionPlaceholder")}
            onChange={(e) => setDescription(e.target.value)}
            className="input-base h-auto! w-full resize-none py-3!"
          />
        </div>

        {error && (
          <p role="alert" className="text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </div>
    </BottomSheet>
  );
}
