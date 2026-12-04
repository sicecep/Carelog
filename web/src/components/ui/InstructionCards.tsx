"use client";

// "Instruksi untuk pengasuh" on the owner's Profil tab
// (docs/design/recipient-page.md §3): two read cards, the standing
// instruction (OWN-004) and today's note (OWN-005), each edited in a sheet.
// Caregivers and viewers read both on the Linimasa banner.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Clock, Loader2, Pin } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, APIError } from "@/lib/api-client";
import { BottomSheet } from "./BottomSheet";

type Kind = "standing" | "daily";

// Server limits (service.UpsertParentNote).
const MAX: Record<Kind, number> = { standing: 1000, daily: 500 };
// The counter appears from 80% of the limit, like the logging note.
const COUNTER_FROM = 0.8;

export function InstructionCards({
  recipientId,
  workspaceId,
  standing,
  daily,
}: {
  recipientId: string;
  workspaceId: string;
  standing: string;
  daily: string;
}) {
  const t = useTranslations("instructions");
  const [editing, setEditing] = useState<Kind | null>(null);
  const text: Record<Kind, string> = { standing, daily };

  const card = (kind: Kind) => {
    const has = text[kind] !== "";
    const Icon = kind === "standing" ? Pin : Clock;
    return (
      <div
        data-testid={`instruction-card-${kind}`}
        className={cn(
          "flex items-start gap-3 rounded-lg py-3 pr-1 pl-4",
          kind === "standing"
            ? "bg-[var(--color-lavender-soft)] text-[var(--color-lavender-ink)]"
            : "border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-text)]"
        )}
      >
        <Icon
          size={20}
          aria-hidden="true"
          className={cn("mt-0.5 shrink-0", kind === "daily" && "text-[var(--color-text-muted)]")}
        />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{t(`${kind}Title`)}</p>
          <p
            className={cn(
              "text-base whitespace-pre-line wrap-anywhere",
              !has && "text-[var(--color-text-muted)]"
            )}
          >
            {has ? text[kind] : t(`${kind}Empty`)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditing(kind)}
          data-testid={`instruction-edit-${kind}`}
          className={cn(
            "touch-target shrink-0 rounded-full px-3 text-base font-semibold",
            kind === "standing" ? "text-[var(--color-lavender-ink)]" : "text-[var(--color-accent)]"
          )}
        >
          {has ? t("edit") : t("add")}
        </button>
      </div>
    );
  };

  return (
    <section aria-labelledby="instructions-heading" className="space-y-2.5">
      <h2 id="instructions-heading" className="text-lg font-semibold text-[var(--color-text)]">
        {t("heading")}
      </h2>
      {card("standing")}
      {card("daily")}
      {editing && (
        <InstructionSheet
          key={editing}
          kind={editing}
          initial={text[editing]}
          recipientId={recipientId}
          workspaceId={workspaceId}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}

function InstructionSheet({
  kind,
  initial,
  recipientId,
  workspaceId,
  onClose,
}: {
  kind: Kind;
  initial: string;
  recipientId: string;
  workspaceId: string;
  onClose: () => void;
}) {
  const t = useTranslations("instructions");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = kind === "standing" ? Pin : Clock;

  const save = async (content: string) => {
    setSaving(true);
    setError(null);
    try {
      await api.post(
        `/api/v1/recipients/${recipientId}/notes`,
        {
          note_type: kind,
          content,
          // Daily notes are keyed by the server's (UTC) day, which is what
          // the notes list reads back.
          ...(kind === "daily" ? { note_date: new Date().toISOString().slice(0, 10) } : {}),
        },
        { "X-Workspace-ID": workspaceId }
      );
      toast.success(content ? t("savedToast") : t("clearedToast"));
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("saveFailed"));
      setSaving(false);
    }
  };

  const trimmed = value.trim();
  return (
    <BottomSheet
      open
      onClose={() => !saving && onClose()}
      preventDismiss={value !== initial}
      title={t(`${kind}Title`)}
      subtitle={t(`${kind}Hint`)}
      leading={
        <span
          aria-hidden="true"
          className={cn(
            "flex h-12 w-12 shrink-0 items-center justify-center rounded-md",
            kind === "standing"
              ? "bg-[var(--color-lavender-soft)] text-[var(--color-lavender-ink)]"
              : "bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
          )}
        >
          <Icon size={24} />
        </span>
      }
      footer={
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => void save(trimmed)}
            disabled={saving || trimmed === initial}
            aria-busy={saving}
            data-testid="instruction-save"
            className="btn-base btn-primary touch-target w-full text-base disabled:opacity-50"
          >
            {saving && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("save")}
          </button>
          {initial !== "" && (
            <button
              type="button"
              onClick={() => void save("")}
              disabled={saving}
              data-testid="instruction-clear"
              className="touch-target w-full text-base font-semibold text-[var(--color-error-ink)]"
            >
              {t(`${kind}Clear`)}
            </button>
          )}
        </div>
      }
      closeLabel={tCommon("close")}
    >
      <label htmlFor={`instruction-${kind}`} className="sr-only">
        {t(`${kind}Title`)}
      </label>
      <textarea
        id={`instruction-${kind}`}
        autoFocus
        rows={kind === "standing" ? 5 : 3}
        maxLength={MAX[kind]}
        value={value}
        disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t(`${kind}Placeholder`)}
        className="input-base h-auto! w-full resize-none py-3!"
      />
      {value.length >= MAX[kind] * COUNTER_FROM && (
        <p className="mt-1 text-right text-base tabular-nums text-[var(--color-text-muted)]">
          {value.length}/{MAX[kind]}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}
