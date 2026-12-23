// Private health photos on doctor visits and vaccine records (PRD §6.12
// HRC-003 (6), HRC-004; RFC §21.5–21.6). The API answers with signed URLs
// that expire after 15 minutes; the stored path never reaches the client.

import { api } from "./api-client";

export interface HealthFile {
  id: string;
  /** Signed, short-lived. Never store or share it. */
  url: string;
  expires_at: string;
}

/** Photos per record, mirrored from internal/service/health_files.go. */
export const PHOTO_LIMITS = { visit: 10, vaccination: 5 } as const;

/** The record a photo belongs to: exactly one ID. */
export interface FileParent {
  visitId?: string;
  vaccinationId?: string;
}

const base = (recipientId: string) => `/api/v1/recipients/${recipientId}/health`;

/**
 * A sheet's photos: the record's saved files (re-signed on every refresh),
 * plus ones uploaded in the sheet that the record does not list yet, minus
 * ones deleted in the sheet.
 */
export function mergeFiles(saved: HealthFile[], uploaded: HealthFile[], deleted: string[]): HealthFile[] {
  const known = new Set(saved.map((f) => f.id));
  return [...saved, ...uploaded.filter((f) => !known.has(f.id))].filter((f) => !deleted.includes(f.id));
}

export const healthFilesApi = {
  /** Compress first (lib/photo.ts); the server caps a photo at 5MB. */
  upload: (workspaceId: string, recipientId: string, parent: FileParent, photo: Blob) => {
    const form = new FormData();
    form.append("photo", photo, "photo.jpg");
    const path = parent.visitId ? `visits/${parent.visitId}` : `vaccinations/${parent.vaccinationId}`;
    return api.upload<HealthFile>(`${base(recipientId)}/${path}/files`, form, { "X-Workspace-ID": workspaceId });
  },

  remove: (workspaceId: string, recipientId: string, fileId: string) =>
    api.delete<null>(`${base(recipientId)}/files/${fileId}`, { "X-Workspace-ID": workspaceId }),
};
