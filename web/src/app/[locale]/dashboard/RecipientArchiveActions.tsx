import { useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { Archive, RotateCw } from "lucide-react";
import { recipientApi } from "@/lib/api-client";

interface RecipientArchiveActionsProps {
  recipientId: string;
  workspaceId: string;
  isActive: boolean;
  onRefresh: () => void;
}

export function RecipientArchiveActions({ recipientId, workspaceId, isActive, onRefresh }: RecipientArchiveActionsProps) {
  const t = useTranslations("recipients");
  const [busy, setBusy] = useState(false);

  const handleArchive = useCallback(async () => {
    if (!window.confirm(t("confirmArchive"))) return;
    setBusy(true);
    try {
      await recipientApi.archive(workspaceId, recipientId);
      onRefresh();
    } catch {
      alert(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  }, [workspaceId, recipientId, onRefresh, t]);

  const handleReactivate = useCallback(async () => {
    setBusy(true);
    try {
      await recipientApi.reactivate(workspaceId, recipientId);
      onRefresh();
    } catch {
      alert(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  }, [workspaceId, recipientId, onRefresh, t]);

  return (
    <div className="flex gap-2">
      {isActive ? (
        <button
          onClick={handleArchive}
          disabled={busy}
          className="btn-base btn-ghost btn-icon touch-target text-[var(--color-text-muted)] hover:text-[var(--color-error-ink)]"
          title={t("archive")}
        >
          <Archive size={20} />
        </button>
      ) : (
        <button
          onClick={handleReactivate}
          disabled={busy}
          className="btn-base btn-ghost btn-icon touch-target text-[var(--color-accent-ink)]"
          title={t("reactivate")}
        >
          <RotateCw size={20} />
        </button>
      )}
    </div>
  );
}
