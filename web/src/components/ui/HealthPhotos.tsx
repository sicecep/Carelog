"use client";

// Health photos on doctor visits and vaccine records (docs/design/
// health-records.md §5, mockups 16–21). Saved photos come with signed URLs
// that expire after 15 minutes; photos picked before the record exists wait
// as previews and upload one by one once it is saved.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, CircleAlert, ImageOff, ImagePlus, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { compressPhoto } from "@/lib/photo";
import { healthFilesApi, type FileParent, type HealthFile } from "@/lib/health-files";
import { BottomSheet } from "./BottomSheet";

/** A photo picked but not stored yet. */
export interface PendingPhoto {
  key: string;
  file: File;
  previewUrl: string;
  status: "waiting" | "uploading" | "failed";
  /** health.* message key for a failure. */
  error?: string;
}

// An expired signed URL refreshes the page at most once per page in this
// window, so a link that keeps failing can never loop (Review Focus 1).
const REFRESH_GUARD_MS = 60_000;
const refreshedAt = new Map<string, number>();

/** True (and records it) when this page may refresh for an expired link. */
function claimRefresh(pathname: string): boolean {
  const now = Date.now();
  if (now - (refreshedAt.get(pathname) ?? 0) <= REFRESH_GUARD_MS) return false;
  refreshedAt.set(pathname, now);
  return true;
}

/** "Coba lagi" refreshes on request and restarts the guard window. */
function forceRefresh(pathname: string) {
  refreshedAt.set(pathname, Date.now());
}

// True while a refresh for expired links is in flight, shared by every photo
// strip on the page: a photo failing then waits for the new links instead of
// showing "Foto belum bisa dibuka".
let resigning = false;
const resignListeners = new Set<() => void>();
function setResigning(value: boolean) {
  resigning = value;
  resignListeners.forEach((listener) => listener());
}
function subscribeResigning(listener: () => void) {
  resignListeners.add(listener);
  return () => {
    resignListeners.delete(listener);
  };
}

/**
 * Signed links and their failures. onError refreshes once per guard window
 * for new links; a photo still failing after that is broken.
 */
function useSignedImages() {
  const router = useRouter();
  const pathname = usePathname();
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const owns = useRef(false);
  const waiting = useSyncExternalStore(subscribeResigning, () => resigning, () => false);

  const refresh = useCallback(() => {
    owns.current = true;
    setResigning(true);
    startTransition(() => router.refresh());
  }, [router]);

  useEffect(() => {
    if (!isPending && owns.current) {
      owns.current = false;
      setResigning(false);
    }
  }, [isPending]);
  useEffect(
    () => () => {
      if (owns.current) setResigning(false);
    },
    []
  );

  const onError = (url: string) => {
    if (claimRefresh(pathname)) refresh();
    // Keyed by URL: a refresh brings a new URL, which renders again.
    setBroken((prev) => new Set(prev).add(url));
  };
  const retry = () => {
    forceRefresh(pathname);
    setBroken(new Set());
    refresh();
  };
  /** "waiting" while new links are on their way; "broken" after that. */
  const status = (url: string): "ok" | "waiting" | "broken" => (!broken.has(url) ? "ok" : waiting ? "waiting" : "broken");
  return { onError, retry, status };
}

function uploadError(err: unknown): string {
  if (err instanceof APIError) {
    if (err.code === "health_file_limit") return "photoLimitReached";
    if (err.code === "health_storage_unavailable") return "photoStorageUnavailable";
    if (err.code === "validation_error") return "photoInvalid";
  }
  return "photoUploadFailed";
}

/**
 * Pending photos and their uploads. uploadAll runs one photo at a time, so a
 * record never gets more than the server's limit from one burst, and a
 * failed photo stays with "Coba lagi" instead of being lost.
 */
export function usePendingPhotos(workspaceId: string, recipientId: string) {
  const [pending, setPendingState] = useState<PendingPhoto[]>([]);
  const ref = useRef<PendingPhoto[]>([]);
  const setPending = useCallback((next: (prev: PendingPhoto[]) => PendingPhoto[]) => {
    ref.current = next(ref.current);
    setPendingState(ref.current);
  }, []);

  useEffect(() => () => ref.current.forEach((p) => URL.revokeObjectURL(p.previewUrl)), []);

  const add = useCallback(
    (files: FileList, room: number) => {
      const picked = Array.from(files).slice(0, Math.max(0, room));
      setPending((prev) => [
        ...prev,
        ...picked.map((file) => ({ key: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file), status: "waiting" as const })),
      ]);
    },
    [setPending]
  );

  const remove = useCallback(
    (key: string) =>
      setPending((prev) => {
        const gone = prev.find((p) => p.key === key);
        if (gone) URL.revokeObjectURL(gone.previewUrl);
        return prev.filter((p) => p.key !== key);
      }),
    [setPending]
  );

  // The one upload loop in flight. A pick or "Coba lagi" while it runs only
  // queues photos; the loop takes each photo once, at the moment it starts it,
  // so a photo is never uploaded twice and a removed one never at all.
  const running = useRef<Promise<number> | null>(null);

  /** Uploads every waiting or failed photo; resolves to how many failed. */
  const uploadAll = useCallback(
    (parent: FileParent, onUploaded: (file: HealthFile) => void): Promise<number> => {
      setPending((prev) => prev.map((p) => (p.status === "failed" ? { ...p, status: "waiting", error: undefined } : p)));
      if (running.current) return running.current;
      running.current = (async () => {
        let failed = 0;
        for (let photo = ref.current.find((p) => p.status === "waiting"); photo; photo = ref.current.find((p) => p.status === "waiting")) {
          const key = photo.key;
          setPending((prev) => prev.map((p) => (p.key === key ? { ...p, status: "uploading" } : p)));
          try {
            const blob = await compressPhoto(photo.file);
            const res = await healthFilesApi.upload(workspaceId, recipientId, parent, blob);
            if (!res.data) throw new Error("upload: empty response");
            onUploaded(res.data);
            remove(key);
          } catch (err) {
            failed++;
            const error = uploadError(err);
            setPending((prev) => prev.map((p) => (p.key === key ? { ...p, status: "failed", error } : p)));
          }
        }
        running.current = null;
        return failed;
      })();
      return running.current;
    },
    [workspaceId, recipientId, remove, setPending]
  );

  return { pending, add, remove, uploadAll };
}

interface HealthPhotosProps {
  /** Saved photos, signed URLs. */
  files: HealthFile[];
  /** PHOTO_LIMITS.visit or .vaccination. */
  limit: number;
  /** Owner: may add photos (needs onPick). */
  editable: boolean;
  /** Picked before the record exists, or still uploading. */
  pending?: PendingPhoto[];
  onPick?: (files: FileList) => void;
  /** Owner: deletes a saved photo (after the viewer's confirm step). */
  onRemoveSaved?: (id: string) => Promise<void>;
  onRemovePending?: (key: string) => void;
  onRetry?: () => void;
  /** "Foto resep atau hasil lab". Omit for a bare thumbnail strip (lists). */
  label?: string;
  /** "Tambah foto resep atau hasil lab". */
  addLabel?: string;
  /** Unique per page, for the file input and test IDs. */
  idPrefix: string;
  size?: "md" | "sm";
  /** Show at most this many thumbnails; the last reads "+N" (vaccine rows). */
  maxThumbs?: number;
}

export function HealthPhotos({
  files,
  limit,
  editable,
  pending = [],
  onPick,
  onRemoveSaved,
  onRemovePending,
  onRetry,
  label,
  addLabel,
  idPrefix,
  size = "md",
  maxThumbs,
}: HealthPhotosProps) {
  const t = useTranslations("health");
  const images = useSignedImages();
  // [index, confirming] while the viewer is open.
  const [viewing, setViewing] = useState<{ index: number; confirm: boolean } | null>(null);
  const count = files.length + pending.length;
  const full = count >= limit;
  const failed = pending.filter((p) => p.status === "failed");
  const thumb = size === "md" ? "h-18 w-18" : "h-14 w-14";

  const anyBroken = files.some((f) => images.status(f.url) === "broken");
  const shown = maxThumbs ? files.slice(0, maxThumbs) : files;
  const hidden = files.length - shown.length;

  if (!label && files.length === 0) return null;

  return (
    <div data-testid={`${idPrefix}-photos`}>
      {label && (
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <span className="text-base font-semibold text-[var(--color-text)]">{label}</span>
          {(editable || count > 0) && (
            <span className="shrink-0 text-base text-[var(--color-text-muted)]" data-testid={`${idPrefix}-photo-count`}>
              {t("photosCount", { n: count, max: limit })}
            </span>
          )}
        </div>
      )}

      {count > 0 && (
        <ul className="flex flex-wrap gap-2" data-testid={`${idPrefix}-thumbs`}>
          {shown.map((f, i) => (
            <li key={f.id} className={cn("relative shrink-0", thumb)}>
              <button
                type="button"
                onClick={() => setViewing({ index: i, confirm: false })}
                aria-label={t("photoOpen", { i: i + 1 })}
                data-testid={`${idPrefix}-thumb-${i}`}
                className={cn("block overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)]", thumb)}
              >
                {images.status(f.url) === "broken" ? (
                  <span className="flex h-full w-full items-center justify-center text-[var(--color-text-muted)]" data-testid={`${idPrefix}-thumb-broken`}>
                    <ImageOff size={24} aria-hidden="true" />
                  </span>
                ) : images.status(f.url) === "waiting" ? (
                  // New links are on their way; an empty tile, not a broken image.
                  <span className="block h-full w-full" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived private URLs; next/image would cache them.
                  <img src={f.url} alt="" onError={() => images.onError(f.url)} className="h-full w-full object-cover" />
                )}
                {hidden > 0 && i === shown.length - 1 && (
                  <span className="absolute inset-0 flex items-center justify-center rounded-md bg-[var(--color-overlay)] font-semibold text-[var(--color-text-inverse)]">
                    +{hidden}
                  </span>
                )}
              </button>
              {editable && onRemoveSaved && (
                <RemoveButton label={`${t("photoDelete")} ${i + 1}`} onClick={() => setViewing({ index: i, confirm: true })} />
              )}
            </li>
          ))}
          {pending.map((p, i) => (
            <li key={p.key} className={cn("relative shrink-0", thumb)} data-testid={`${idPrefix}-pending-${p.status}`}>
              <span className={cn("block overflow-hidden rounded-md border border-[var(--color-border)]", thumb)}>
                {/* eslint-disable-next-line @next/next/no-img-element -- blob: preview before upload */}
                <img src={p.previewUrl} alt="" className="h-full w-full object-cover" />
              </span>
              {p.status === "uploading" && (
                <span className="absolute inset-0 flex items-center justify-center rounded-md bg-[var(--color-overlay)] text-[var(--color-text-inverse)]">
                  <Loader2 size={26} aria-label={t("photoUploading")} className="animate-spin" />
                </span>
              )}
              {p.status === "failed" && (
                <span className="absolute inset-0 flex items-center justify-center rounded-md bg-[var(--color-error-soft)] text-[var(--color-error-ink)]">
                  <CircleAlert size={26} aria-label={t("photoFailedTile")} />
                </span>
              )}
              {p.status !== "uploading" && onRemovePending && (
                <RemoveButton label={`${t("photoRemovePending")} ${files.length + i + 1}`} onClick={() => onRemovePending(p.key)} />
              )}
            </li>
          ))}
        </ul>
      )}

      {failed.length > 0 && (
        <div role="alert" className="mt-3 flex items-start gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
          <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p>{failed[0].error && failed[0].error !== "photoUploadFailed" ? t(failed[0].error, { max: limit }) : t("photosFailed", { n: failed.length })}</p>
            {onRetry && (
              <button type="button" onClick={onRetry} data-testid={`${idPrefix}-retry`} className="touch-target -ml-1 inline-flex items-center gap-2 px-1 font-semibold underline">
                <RefreshCw size={20} aria-hidden="true" />
                {t("retry")}
              </button>
            )}
          </div>
        </div>
      )}

      {anyBroken && (
        <div className="mt-3 flex items-center gap-3 text-base" data-testid={`${idPrefix}-broken`}>
          <span className="min-w-0 flex-1 font-semibold text-[var(--color-text)]">{t("photoBroken")}</span>
          <button type="button" onClick={images.retry} className="btn-base btn-secondary touch-target shrink-0 text-base">
            <RefreshCw size={20} aria-hidden="true" />
            {t("retry")}
          </button>
        </div>
      )}

      {editable && onPick && addLabel && (
        <>
          <input
            id={`${idPrefix}-photo-input`}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            disabled={full}
            onChange={(e) => {
              if (e.target.files) onPick(e.target.files);
              // Allow picking the same file again after removing it.
              e.target.value = "";
            }}
          />
          <label
            htmlFor={`${idPrefix}-photo-input`}
            aria-disabled={full}
            data-testid={`${idPrefix}-photo-add`}
            className={cn(
              "btn-base btn-secondary touch-target mt-3 w-full cursor-pointer text-base",
              full && "cursor-not-allowed border-dashed opacity-60"
            )}
          >
            <ImagePlus size={20} aria-hidden="true" />
            <span>{full ? t("photosMax", { max: limit }) : addLabel}</span>
          </label>
        </>
      )}

      {viewing && files[viewing.index] && (
        <PhotoViewer
          files={files}
          images={images}
          index={viewing.index}
          confirm={viewing.confirm}
          onConfirm={(confirm) => setViewing({ ...viewing, confirm })}
          onIndex={(index) => setViewing({ index, confirm: false })}
          onClose={() => setViewing(null)}
          onDelete={
            onRemoveSaved
              ? async (id) => {
                  await onRemoveSaved(id);
                  setViewing(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  // 48px hit area around a 28px dot, overlapping the thumbnail's corner.
  return (
    <button type="button" aria-label={label} onClick={onClick} className="absolute -top-3 -right-3 flex h-12 w-12 items-center justify-center rounded-full">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--color-text)] text-[var(--color-surface)] shadow-[var(--shadow-xs)]">
        <X size={16} aria-hidden="true" />
      </span>
    </button>
  );
}

/** Full-height viewer (mockup 19). Delete is the owner's, behind a confirm. */
function PhotoViewer({
  files,
  images,
  index,
  confirm,
  onConfirm,
  onIndex,
  onClose,
  onDelete,
}: {
  files: HealthFile[];
  images: ReturnType<typeof useSignedImages>;
  index: number;
  confirm: boolean;
  onConfirm: (confirm: boolean) => void;
  onIndex: (index: number) => void;
  onClose: () => void;
  onDelete?: (id: string) => Promise<void>;
}) {
  const t = useTranslations("health");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const file = files[index];

  const remove = async () => {
    if (!onDelete) return;
    setBusy(true);
    setFailed(false);
    try {
      await onDelete(file.id);
    } catch {
      setFailed(true);
      onConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  const footer = !onDelete ? undefined : confirm ? (
    <div className="space-y-3" data-testid="photo-delete-confirm-step">
      <p className="text-base font-semibold text-[var(--color-text)]">{t("photoDeleteTitle")}</p>
      <p className="text-base text-[var(--color-text-muted)]">{t("photoDeleteBody")}</p>
      <div className="grid grid-cols-1 gap-3">
        <button type="button" autoFocus onClick={() => onConfirm(false)} data-testid="photo-delete-cancel" className="btn-base btn-primary touch-target text-base">
          {t("cancel")}
        </button>
        <button
          type="button"
          onClick={() => void remove()}
          disabled={busy}
          aria-busy={busy}
          data-testid="photo-delete-confirm"
          className="btn-base btn-danger touch-target text-base"
        >
          {busy ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : <Trash2 size={20} aria-hidden="true" />}
          {t("photoDelete")}
        </button>
      </div>
    </div>
  ) : (
    <button type="button" onClick={() => onConfirm(true)} data-testid="photo-delete" className="btn-base btn-secondary touch-target w-full text-base">
      <Trash2 size={20} aria-hidden="true" />
      {t("photoDelete")}
    </button>
  );

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={t("photoViewerTitle", { i: index + 1, n: files.length })}
      closeLabel={t("close")}
      className="h-[92dvh]"
      footer={footer}
    >
      <div className="flex h-full min-h-[50dvh] flex-col items-center justify-center gap-3 pb-3" data-testid="photo-viewer">
        {failed && (
          <p role="alert" className="w-full rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            {t("deleteFailed")}
          </p>
        )}
        {images.status(file.url) === "broken" ? (
          <div className="flex w-full flex-1 flex-col items-center justify-center gap-3 text-center" data-testid="photo-viewer-broken">
            <ImageOff size={36} aria-hidden="true" className="text-[var(--color-text-muted)]" />
            <p className="text-base font-semibold text-[var(--color-text)]">{t("photoBroken")}</p>
            <button type="button" onClick={images.retry} className="btn-base btn-secondary touch-target text-base">
              <RefreshCw size={20} aria-hidden="true" />
              {t("retry")}
            </button>
          </div>
        ) : images.status(file.url) === "waiting" ? (
          <Loader2 size={32} aria-hidden="true" className="flex-1 animate-spin text-[var(--color-text-muted)]" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived private URL
          <img
            src={file.url}
            alt={t("photoViewerTitle", { i: index + 1, n: files.length })}
            onError={() => images.onError(file.url)}
            className="max-h-full min-h-0 w-full flex-1 rounded-md object-contain"
          />
        )}
        {files.length > 1 && (
          <div className="grid w-full grid-cols-2 gap-3">
            <button
              type="button"
              disabled={index === 0}
              onClick={() => onIndex(index - 1)}
              data-testid="photo-prev"
              className="btn-base btn-ghost touch-target px-3 text-base disabled:opacity-40"
            >
              <ChevronLeft size={22} aria-hidden="true" className="shrink-0" />
              {t("photoPrev")}
            </button>
            <button
              type="button"
              disabled={index === files.length - 1}
              onClick={() => onIndex(index + 1)}
              data-testid="photo-next"
              className="btn-base btn-ghost touch-target px-3 text-base disabled:opacity-40"
            >
              {t("photoNext")}
              <ChevronRight size={22} aria-hidden="true" className="shrink-0" />
            </button>
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
