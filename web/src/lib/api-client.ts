// API client for talking to the Go backend.
// All paths are proxied through /api/* to the backend running on :8080.

import type { CareType, Gender, Module, LogCategory, TaskStatus, NotificationType } from "./constants.generated";
import type { LogSubcategory } from "./log-subcategories";

// Paths are proxied through /api/* to the Go backend by next.config.ts
// rewrites. In the browser a relative base is correct — the request resolves
// against whatever origin loaded the page (critical when accessed via
// Tailscale IP or from a phone, where "localhost" would resolve to the
// device itself). But this module also runs server-side (Server Components
// call it during SSR), and Node's fetch cannot resolve a relative URL — there
// is no window.location to anchor it to, so it throws
// "Failed to parse URL from /api/v1/...". Server-side calls need an absolute
// origin; API_INTERNAL_URL lets that differ from the public-facing API base
// (e.g. talking to the Go container directly instead of bouncing back out
// through Tailscale).
const API_BASE =
  typeof window === "undefined"
    ? process.env.API_INTERNAL_URL || process.env.API_PROXY_TARGET || "http://localhost:8080"
    : "";

export interface Envelope<T> {
  data: T | null;
  error: { code: string; message: string; status: number; details?: Record<string, unknown> } | null;
  meta: { page: number; page_size: number; total: number } | null;
}

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<Envelope<T>> {
  const isForm = options.body instanceof FormData;
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      // FormData must NOT carry a JSON content-type — the browser sets the
      // multipart boundary itself. A hand-set header breaks the upload.
      ...(isForm ? {} : { "Content-Type": "application/json" }),
      ...(options.headers || {}),
    },
    credentials: "include", // include cookies for auth
  });

  // 204 No Content (e.g. DELETE a task) has no body to parse.
  if (res.status === 204) return { data: null, error: null, meta: null };

  const data: Envelope<T> = await res.json();

  if (!res.ok && data.error) {
    throw new APIError(data.error);
  }

  return data;
}

export class APIError extends Error {
  code: string;
  status: number;
  /** Values for wording the message, e.g. who recorded a dose first. */
  details?: Record<string, unknown>;

  constructor(err: { code: string; message: string; status: number; details?: Record<string, unknown> }) {
    super(err.message);
    this.name = "APIError";
    this.code = err.code;
    this.status = err.status;
    this.details = err.details;
  }
}

export const api = {
  get: <T>(path: string, headers?: Record<string, string>) =>
    request<T>(path, { method: "GET", headers }),
  post: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body), headers }),
  patch: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body), headers }),
  put: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
    request<T>(path, { method: "PUT", body: JSON.stringify(body), headers }),
  delete: <T>(path: string, headers?: Record<string, string>) =>
    request<T>(path, { method: "DELETE", headers }),
  // DELETE with a body. Uncommon, but destructive endpoints use one to carry a
  // typed confirmation — putting that in a query string would leak it into
  // server logs and browser history.
  deleteWithBody: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
    request<T>(path, { method: "DELETE", body: JSON.stringify(body), headers }),
  // POST multipart (photo upload). Content-type handled by request().
  upload: <T>(path: string, form: FormData, headers?: Record<string, string>) =>
    request<T>(path, { method: "POST", body: form, headers }),
};

// Shapes returned by the Go API. Kept here so components import one canonical
// type instead of hand-rolling their own copy.
export interface AuthUser {
  id: string;
  email: string;
  full_name?: string;
  avatar_url?: string;
  locale: string;
  email_verified: boolean;
  onboarding_completed: boolean;
  /** Present (true) only for platform admins. */
  is_super_admin?: boolean;
}

export interface AuthWorkspace {
  id: string;
  name: string;
  role: string;
  active: boolean;
}

export interface MeResponse {
  user: AuthUser;
  workspaces: AuthWorkspace[];
  // How the account signs in (login revamp). password_change_required is
  // true while an owner holds an admin-issued temporary password.
  auth: { has_password: boolean; password_change_required: boolean };
}

// POST /api/v1/auth/password/login result. "pending"/"rejected" set no
// session; "ok" sets the cookies and says where to go next.
export interface PasswordLoginResult {
  status: "ok" | "pending" | "rejected";
  next?: string;
  password_change_required: boolean;
  /** The admin's reason, when status is "rejected". */
  rejection_reason?: string;
}

// Auth endpoints.
// Owners sign in with email or phone + password; caregivers with phone + PIN
// (login revamp, docs/superpowers/specs/2026-11-22-login-revamp-design.md).
// The email magic link is off unless AUTH_MAGIC_LINK_ENABLED is set.
export const authApi = {
  // POST /api/v1/auth/register - Owner self-registration. The response is
  // the same whether or not the email/phone was already taken.
  register: (body: {
    full_name: string;
    email?: string;
    phone?: string;
    password: string;
    locale: string;
  }) => api.post<{ status: "pending_approval" }>("/api/v1/auth/register", body),

  // POST /api/v1/auth/password/login - identifier is an email or a phone.
  passwordLogin: (identifier: string, password: string) =>
    api.post<PasswordLoginResult>("/api/v1/auth/password/login", { identifier, password }),

  // POST /api/v1/auth/password/change - current_password is required when
  // the account already has one. Keeps this session, signs out the others.
  changePassword: (newPassword: string, currentPassword?: string) =>
    api.post<{ status: string }>("/api/v1/auth/password/change", {
      current_password: currentPassword || undefined,
      new_password: newPassword,
    }),

  // ─── AUTH-005: caregiver phone + device-bound PIN ────────────────────────
  //
  // The cl_device cookie is httpOnly and rides along automatically via
  // `credentials: "include"` — it is never read or set from JavaScript, so
  // an XSS cannot exfiltrate the possession factor.

  // POST /api/v1/auth/pin/login - Sign in with phone or username + PIN from
  // any device. A device not seen before is remembered and the owner told.
  pinLogin: (identifier: string, pin: string) =>
    api.post<{ status: string }>("/api/v1/auth/pin/login", { identifier, pin }),

  // POST /api/v1/invites/{token}/claim-pin - Phone-primary invite claim:
  // creates the account, sets the PIN, enrols this device, joins the
  // workspace, and returns a session. No email involved at any point. The
  // phone may be empty when the invite carries a username.
  claimInviteWithPIN: (token: string, phone: string, pin: string, locale: string) =>
    api.post<{ status: string }>(
      `/api/v1/invites/${encodeURIComponent(token)}/claim-pin`,
      { phone, pin, locale },
    ),

  // POST /api/v1/auth/pin/forgot - Ask the owner to approve a PIN reset.
  // Always succeeds, even for unknown accounts (anti-enumeration).
  forgotPIN: (identifier: string) =>
    api.post<{ status: string }>("/api/v1/auth/pin/forgot", { identifier }),

  // POST /api/v1/auth/pin/reset/complete - Redeem an owner-approved reset
  // token and set a new PIN. Only works from the device that requested it.
  completePINReset: (resetToken: string, pin: string) =>
    api.post<{ status: string }>("/api/v1/auth/pin/reset/complete", {
      reset_token: resetToken,
      pin,
    }),

  // POST /api/v1/auth/pin/set - Change the PIN on a live session.
  setPIN: (currentPin: string, pin: string) =>
    api.post<{ status: string }>("/api/v1/auth/pin/set", {
      current_pin: currentPin,
      pin,
    }),

  // GET /api/v1/auth/me - Get current user and workspace memberships.
  // Requires cl_access cookie. Optionally accepts X-Workspace-ID header.
  //
  // `extraHeaders` exists for Server Components: in the browser the cl_access
  // cookie rides along via `credentials: "include"`, but a server-side fetch has
  // no cookie jar, so the caller forwards the incoming `Cookie` header itself.
  me: (workspaceId?: string, extraHeaders?: Record<string, string>) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
    return api.get<MeResponse>("/api/v1/auth/me", headers);
  },

  // POST /api/v1/auth/refresh - Rotate refresh token (uses cl_refresh cookie).
  refresh: () => api.post<{ message: string }>("/api/v1/auth/refresh", {}),

  // POST /api/v1/auth/logout - Revoke refresh token family and clear cookies.
  logout: () => api.post<{ message: string }>("/api/v1/auth/logout", {}),
};

// Care recipients.
export interface Recipient {
  id: string;
  workspace_id: string;
  full_name: string;
  display_name?: string;
  care_type: CareType;
  enabled_modules: Module[];
  /** Optional profile details; absent when not set. */
  gender?: Gender;
  date_of_birth?: string; // YYYY-MM-DD
  weight_kg?: number;
  height_cm?: number;
  /** Profile photo on the media host; absent when not set. */
  photo_url?: string;
  is_active: boolean;
  created_at: string;
  /** Last change; for an archived profile, when it was archived. */
  updated_at: string;
}

export interface ReportEntry {
  id: string;
  report_id: string;
  category: LogCategory;
  subcategory?: LogSubcategory;
  value_text?: string;
  value_number?: number;
  /** Structured vital measurement, e.g. {"value":36.8} or {"systolic":120,"diastolic":80}. */
  value_json?: Record<string, number>;
  /** Photo attachments (CGR-008); [] when none — never null. */
  photo_urls: string[];
  occurred_at: string;
  contributor_id: string;
  contributor_name: string;
  contributor_role: string;
  /** Written by the day-end summary (CGR-007): Hari Ini "Sudah diisi", timeline "Ringkasan" badge. */
  is_summary: boolean;
}

export interface SummaryItem {
  category: string;
  subcategory: string;
  count: number;
  total: number;
}

export const recipientApi = {
  // GET /api/v1/recipients - List recipients in a workspace.
  // X-Workspace-ID is mandatory: the API answers 400 without it and 403 if the
  // caller isn't a member of that workspace.
  // See authApi.me for why `extraHeaders` exists.
  list: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Recipient[]>("/api/v1/recipients", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // GET /api/v1/recipients/{id} - Fetch a single recipient (detail page).
  get: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<Recipient>(`/api/v1/recipients/${recipientId}`, {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/recipients - Create a recipient (used by the onboarding wizard).
  create: (
    workspaceId: string,
    body: {
      full_name: string;
      care_type: CareType;
      enabled_modules: Module[];
      gender?: Gender;
      date_of_birth?: string;
      weight_kg?: number;
      height_cm?: number;
    }
  ) => api.post<Recipient>("/api/v1/recipients", body, { "X-Workspace-ID": workspaceId }),

  // PATCH /api/v1/recipients/{id} - Edit a recipient.
  update: (
    workspaceId: string,
    recipientId: string,
    body: {
      full_name?: string;
      display_name?: string;
      // "" removes the photo; otherwise a URL from uploadsApi.upload.
      photo_url?: string;
      enabled_modules?: Module[];
      // "" clears gender / date_of_birth; null clears weight / height.
      // An absent key keeps the current value.
      gender?: Gender | "";
      date_of_birth?: string;
      weight_kg?: number | null;
      height_cm?: number | null;
    }
  ) => api.patch<Recipient>(`/api/v1/recipients/${recipientId}`, body, { "X-Workspace-ID": workspaceId }),

  // GET /api/v1/recipients?archived=true - List archived (soft-deleted)
  // recipients. Separate call from list() so the active view never carries
  // archived rows.
  listArchived: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Recipient[]>("/api/v1/recipients?archived=true", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // DELETE /api/v1/recipients/{id} - Archive (soft-delete) a recipient.
  // Owner-only; the record and its history are retained, just hidden.
  archive: (workspaceId: string, recipientId: string) =>
    api.delete<{ status: string }>(`/api/v1/recipients/${recipientId}`, {
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/recipients/{id}/reactivate - Restore an archived recipient.
  // Owner-only, mirroring archive.
  reactivate: (workspaceId: string, recipientId: string) =>
    api.post<{ status: string }>(
      `/api/v1/recipients/${recipientId}/reactivate`,
      {},
      { "X-Workspace-ID": workspaceId }
    ),

  // GET /api/v1/recipients/{recipientID}/timeline?date=YYYY-MM-DD - unified
  // day timeline merging all contributors' entries (RPT-001).
  getTimeline: (
    workspaceId: string,
    recipientId: string,
    date?: string,
    extraHeaders?: Record<string, string>
  ) =>
    api.get<ReportEntry[]>(
      `/api/v1/recipients/${recipientId}/timeline${date ? `?date=${date}` : ""}`,
      { ...extraHeaders, "X-Workspace-ID": workspaceId }
    ),

  // GET /api/v1/recipients/{id}/summary - WhatsApp-friendly text summary.
  getSummary: (workspaceId: string, recipientId: string, date?: string) =>
    api.get<SummaryItem[]>(
      `/api/v1/recipients/${recipientId}/summary${date ? `?date=${date}` : ""}`,
      { "X-Workspace-ID": workspaceId }
    ),

  // POST /api/v1/recipients/{id}/summary - day-end summary (CGR-007,
  // docs/design/summary-sheet.md): the ticked items, one entry per count,
  // flagged is_summary; an optional note; the workspace day summarised
  // (today, or yesterday after midnight).
  submitDaySummary: (
    workspaceId: string,
    recipientId: string,
    body: {
      /** A category with options needs one; note/other and vitals are rejected. */
      items: { category: LogCategory; subcategory?: LogSubcategory; count: number }[];
      note?: string;
      /** YYYY-MM-DD; defaults to today (workspace time). */
      day?: string;
    }
  ) =>
    api.post<ReportEntry[]>(`/api/v1/recipients/${recipientId}/summary`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/recipients/{recipientID}/entries - Add a log entry.
  createEntry: (
    workspaceId: string,
    recipientId: string,
    body: {
      category: LogCategory;
      subcategory?: LogSubcategory;
      value_text?: string;
      value_number?: number;
      /** Structured vital measurement, e.g. {"value": 36.8} or {"systolic": 120, "diastolic": 80}. */
      value_json?: Record<string, number>;
      /** URLs previously issued by uploadsApi.upload (CGR-008), max 5. */
      photo_urls?: string[];
      occurred_at?: string;
    }
  ) =>
    api.post<ReportEntry>(`/api/v1/recipients/${recipientId}/entries`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // PATCH /api/v1/recipients/{recipientID}/entries/{entryID} - The author
  // rewrites their own entry from today (option, note, measurement, time).
  // Category and photos stay as logged; 403 for anyone else, 409 for an
  // earlier day or a day-end summary entry.
  updateEntry: (
    workspaceId: string,
    recipientId: string,
    entryId: string,
    body: {
      subcategory?: LogSubcategory;
      value_text?: string;
      value_json?: Record<string, number>;
      occurred_at: string;
    }
  ) =>
    api.patch<ReportEntry>(`/api/v1/recipients/${recipientId}/entries/${entryId}`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // DELETE /api/v1/recipients/{recipientID}/entries/{entryID} - The author
  // removes their own entry from today.
  deleteEntry: (workspaceId: string, recipientId: string, entryId: string) =>
    api.delete<{ status: "deleted" }>(`/api/v1/recipients/${recipientId}/entries/${entryId}`, {
      "X-Workspace-ID": workspaceId,
    }),
};

// Photo uploads (CGR-008). Compress first (lib/photo.ts) — the browser-side
// pass keeps 4G uploads under the PRD's 5s target; the server caps at 5MB.
export const uploadsApi = {
  // POST /api/v1/uploads (multipart, field "photo") → { url }.
  upload: (workspaceId: string, photo: Blob) => {
    const form = new FormData();
    form.append("photo", photo, "photo.jpg");
    return api.upload<{ url: string }>("/api/v1/uploads", form, {
      "X-Workspace-ID": workspaceId,
    });
  },
};

// Incidents (PRD §6.5). Severity ordering matters for INC-003 visual weighting.
export type IncidentSeverity = "low" | "medium" | "high" | "emergency";
export type IncidentType =
  | "fall"
  | "injury"
  | "medical"
  | "behavioral"
  | "environmental"
  | "other";

export interface Incident {
  id: string;
  workspace_id: string;
  recipient_id: string;
  reporter_id: string;
  reporter_name?: string;
  type: IncidentType;
  severity: IncidentSeverity;
  severity_rank: number;
  description: string;
  action_taken?: string;
  occurred_at: string;
  created_at: string;
  // CGR-015: always present (server sends [] not null).
  photo_urls: string[];
  // INC-ACK: present once the owner has acknowledged this incident.
  acknowledged_by?: string;
  acknowledged_at?: string;
  ack_comment?: string;
}

export const incidentApi = {
  // GET /api/v1/incidents - INC-005 owner incident log.
  list: (
    workspaceId: string,
    params?: { from?: string; to?: string; severity?: IncidentSeverity },
    extraHeaders?: Record<string, string>
  ) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.severity) qs.set("severity", params.severity);
    const suffix = qs.toString() ? `?${qs}` : "";
    return api.get<Incident[]>(`/api/v1/incidents${suffix}`, {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    });
  },

  // GET /api/v1/recipients/{id}/incidents - RPT-001.6, pinned on the timeline.
  listForRecipient: (
    workspaceId: string,
    recipientId: string,
    date?: string,
    extraHeaders?: Record<string, string>
  ) =>
    api.get<Incident[]>(
      `/api/v1/recipients/${recipientId}/incidents${date ? `?date=${date}` : ""}`,
      { ...extraHeaders, "X-Workspace-ID": workspaceId }
    ),

  // POST /api/v1/recipients/{id}/incidents - INC-001/INC-002.
  // Reporter attribution is server-side from the session; never sent here.
  create: (
    workspaceId: string,
    recipientId: string,
    body: {
      type: IncidentType;
      severity: IncidentSeverity;
      description: string;
      action_taken?: string;
      occurred_at?: string;
      photo_urls?: string[];
    }
  ) =>
    api.post<Incident>(`/api/v1/recipients/${recipientId}/incidents`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/incidents/{id}/acknowledge - INC-ACK (PRD §6.5).
  acknowledge: (
    workspaceId: string,
    incidentId: string,
    body: { comment?: string }
  ) =>
    api.post<Incident>(`/api/v1/incidents/${incidentId}/acknowledge`, body, {
      "X-Workspace-ID": workspaceId,
    }),
};

// Invitations (PRD §6.1, WRK-004)
export interface Invitation {
  id: string;
  workspace_id: string;
  /** Recipients the caregiver is assigned to on claim (list endpoint). */
  recipient_ids?: string[];
  invitee_name: string;
  // Login name the owner picked for the caregiver, if any.
  username?: string;
  role: "caregiver" | "viewer";
  expires_at: string;
  created_at: string;
  whatsapp_url?: string;
  /** The plain invite link, returned once by create ("Salin tautan"). */
  claim_url?: string;
}

// GET /api/v1/invites/{token} returns a PREVIEW, not the full Invitation row:
// the endpoint is fully public, so it deliberately exposes only what an
// invitee needs to decide whether to accept. The TS type previously claimed
// this returned `Invitation`, which was wrong in both directions (no
// workspace_name, and it implied ids that are never sent).
export interface InvitationPreview {
  invitee_name: string;
  workspace_name: string;
  role: "caregiver" | "viewer";
  expires_at: string;
  // Set when the owner picked a login name: shown on the claim page, and
  // the phone becomes optional.
  username?: string;
  /**
   * The phone the owner typed, masked ("0812-••••-7890"). When set the claim
   * page does not ask for the phone; the API uses the saved one.
   */
  phone_hint?: string;
  /** The inviter's first name ("Rina mengundang Anda"). */
  inviter_name?: string;
  /** Recipients the caregiver will look after. */
  recipients?: { name: string; photo_url?: string }[];
}

export const invitationApi = {
  // POST /api/v1/invitations - Owner creates an invite
  create: (
    workspaceId: string,
    body: {
      invitee_name: string;
      role: string;
      // Assigned to the caregiver when the invite is claimed.
      recipient_ids?: string[];
      phone?: string;
      // At least one of phone and username is required.
      username?: string;
    }
  ) =>
    api.post<Invitation>("/api/v1/invitations", body, {
      "X-Workspace-ID": workspaceId,
    }),

  // GET /api/v1/invitations - Owner lists active invites
  // `extraHeaders`: server-side cookie forward (see authApi.me).
  list: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Invitation[]>("/api/v1/invitations", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/invitations/{id}/revoke - Owner revokes an invite
  revoke: (workspaceId: string, id: string) =>
    api.post<void>(`/api/v1/invitations/${id}/revoke`, {}, {
      "X-Workspace-ID": workspaceId,
    }),

  // GET /api/v1/usernames/{name}/available - Owner-only live check for the
  // invite form. A malformed name fails with username_invalid.
  usernameAvailable: (workspaceId: string, name: string) =>
    api.get<{ username: string; available: boolean }>(
      `/api/v1/usernames/${encodeURIComponent(name)}/available`,
      { "X-Workspace-ID": workspaceId }
    ),

  // GET /api/v1/invites/{token} - Public preview
  get: (token: string) => api.get<InvitationPreview>(`/api/v1/invites/${token}`),

  // POST /api/v1/invites/{token}/claim - Claim the invite
  claim: (token: string) => api.post<{ workspace_id: string }>(`/api/v1/invites/${token}/claim`, {}),
};

// A caregiver currently assigned to a recipient (OWN-008A/B/C/D).
export interface AssignedCaregiver {
  user_id: string;
  email: string;
  full_name?: string;
  avatar_url?: string;
  assigned_at: string;
}

export const assignmentApi = {
  // GET /api/v1/recipients/{id}/caregivers - OWN-008D: who is assigned.
  list: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<AssignedCaregiver[]>(
      `/api/v1/recipients/${recipientId}/caregivers`,
      { ...extraHeaders, "X-Workspace-ID": workspaceId }
    ),

  // POST /api/v1/recipients/{id}/caregivers - OWN-008A: assign (owner only).
  assign: (
    workspaceId: string,
    recipientId: string,
    userId: string,
    extraHeaders?: Record<string, string>
  ) =>
    api.post<{ id: string }>(
      `/api/v1/recipients/${recipientId}/caregivers`,
      { user_id: userId },
      { ...extraHeaders, "X-Workspace-ID": workspaceId }
    ),

  // DELETE /api/v1/recipients/{id}/caregivers/{userId} - OWN-008C: revoke (owner only).
  revoke: (
    workspaceId: string,
    recipientId: string,
    userId: string,
    extraHeaders?: Record<string, string>
  ) =>
    api.delete<{ status: string }>(
      `/api/v1/recipients/${recipientId}/caregivers/${userId}`,
      { ...extraHeaders, "X-Workspace-ID": workspaceId }
    ),
};

// Tasks (OWN-006 / TSK-001 / TSK-002): owner assigns tasks to a caregiver, the
// caregiver advances the status, the owner tracks completion.
export interface Task {
  id: string;
  workspace_id: string;
  recipient_id: string;
  recipient_name?: string;
  assigned_to?: string;
  created_by: string;
  title: string;
  description?: string;
  due_date: string; // YYYY-MM-DD
  due_time?: string; // HH:MM
  status: TaskStatus;
  completed_at?: string;
  completed_by?: string;
  created_at: string;
  updated_at: string;
}

export interface TaskInput {
  title: string;
  description?: string;
  assigned_to?: string;
  due_date: string;
  due_time?: string;
}

export const taskApi = {
  // GET /api/v1/recipients/{id}/tasks - owner/viewer view of a recipient's tasks.
  listForRecipient: (
    workspaceId: string,
    recipientId: string,
    extraHeaders?: Record<string, string>
  ) =>
    api.get<Task[]>(`/api/v1/recipients/${recipientId}/tasks`, {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // GET /api/v1/tasks - caregiver home feed: my open tasks across recipients.
  listMine: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Task[]>("/api/v1/tasks", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/recipients/{id}/tasks - TSK-001 owner creates a task.
  create: (workspaceId: string, recipientId: string, body: TaskInput) =>
    api.post<Task>(`/api/v1/recipients/${recipientId}/tasks`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // PUT /api/v1/recipients/{id}/tasks/{taskId} - owner edits a task.
  update: (
    workspaceId: string,
    recipientId: string,
    taskId: string,
    body: TaskInput
  ) =>
    api.put<Task>(`/api/v1/recipients/${recipientId}/tasks/${taskId}`, body, {
      "X-Workspace-ID": workspaceId,
    }),

  // PATCH /api/v1/tasks/{taskId} - TSK-002 caregiver (or owner) advances status.
  updateStatus: (workspaceId: string, taskId: string, status: TaskStatus) =>
    api.patch<Task>(`/api/v1/tasks/${taskId}`, { status }, {
      "X-Workspace-ID": workspaceId,
    }),

  // DELETE /api/v1/recipients/{id}/tasks/{taskId} - owner retracts a task.
  remove: (workspaceId: string, recipientId: string, taskId: string) =>
    api.delete<void>(`/api/v1/recipients/${recipientId}/tasks/${taskId}`, {
      "X-Workspace-ID": workspaceId,
    }),
};

// In-app notifications (NOT-002). First producer is the TSK-003 overdue sweep.
export interface Notification {
  id: string;
  type: NotificationType;
  subject_id?: string;
  // Denormalized rendering data, shaped per type:
  //   task_overdue:         { task_title, recipient_id, recipient_name, due_date, due_time? }
  //   caregiver_new_device: { caregiver_id, caregiver_name, device, signed_in_at }
  //   caregiver_pin_locked: { caregiver_id, caregiver_name }
  //   username_changed:     { username, changed_by_name }
  payload: Record<string, string>;
  read_at?: string;
  created_at: string;
}

export interface NotificationList {
  notifications: Notification[];
  unread_count: number;
}

export const notificationApi = {
  // GET /api/v1/notifications - list + unread badge count in one request.
  list: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<NotificationList>("/api/v1/notifications", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/notifications/{id}/read
  markRead: (workspaceId: string, id: string) =>
    api.post<Notification>(`/api/v1/notifications/${id}/read`, {}, {
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/notifications/read-all
  markAllRead: (workspaceId: string) =>
    api.post<{ status: string }>("/api/v1/notifications/read-all", {}, {
      "X-Workspace-ID": workspaceId,
    }),
};

// A workspace member: a membership row joined with the identity behind it.
// Distinct from Invitation — an invitation is someone who has no account yet.
export interface Member {
  user_id: string;
  email: string;
  full_name?: string;
  avatar_url?: string;
  role: "owner" | "caregiver" | "viewer";
  is_active: boolean;
  joined_at: string;
  // Caregiver login name, if one is set.
  username?: string;
  // True while the member's PIN lockout is active (owner sees "Buka kunci").
  pin_locked: boolean;
}

// Caregiver (workspace member) management endpoints.
export const memberApi = {
  // GET /api/v1/workspace/members - Any member may see the care team.
  // See authApi.me for why `extraHeaders` exists (server-side cookie forward).
  list: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Member[]>("/api/v1/workspace/members", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // PATCH /api/v1/workspace/members/{userId} - Owner changes a member's role.
  updateRole: (workspaceId: string, userId: string, role: Member["role"]) =>
    api.patch<{ status: string; role: string }>(
      `/api/v1/workspace/members/${userId}`,
      { role },
      { "X-Workspace-ID": workspaceId }
    ),

  // PATCH /api/v1/workspace/members/{userId} - Owner sets or changes a
  // caregiver's username. The caregiver is told in-app.
  updateUsername: (workspaceId: string, userId: string, username: string) =>
    api.patch<{ status: string; username: string }>(
      `/api/v1/workspace/members/${userId}`,
      { username },
      { "X-Workspace-ID": workspaceId }
    ),

  // POST /api/v1/workspace/members/{userId}/pin-unlock - Owner clears a
  // caregiver's PIN lockout.
  unlockPIN: (workspaceId: string, userId: string) =>
    api.post<{ status: string }>(`/api/v1/workspace/members/${userId}/pin-unlock`, {}, {
      "X-Workspace-ID": workspaceId,
    }),

  // DELETE /api/v1/workspace/members/{userId} - Owner removes a member.
  remove: (workspaceId: string, userId: string) =>
    api.delete<{ status: string }>(`/api/v1/workspace/members/${userId}`, {
      "X-Workspace-ID": workspaceId,
    }),
};

// A user awaiting (or having received) a platform-admin decision on signup.
export interface AdminUser {
  id: string;
  email: string;
  // Owners may register with a phone instead of (or as well as) an email.
  phone?: string;
  full_name?: string;
  avatar_url?: string;
  locale: string;
  approval_status: "pending" | "approved" | "rejected";
  approved_at?: string;
  rejection_reason?: string;
  is_super_admin: boolean;
  created_at: string;
}

// Super-admin endpoints. Not workspace-scoped: platform administration sits
// above workspaces, so these send no X-Workspace-ID header.
export const adminApi = {
  // GET /api/v1/admin/users?status=... - list users by approval status.
  // See authApi.me for why `extraHeaders` exists (server-side cookie forward).
  listUsers: (
    status: AdminUser["approval_status"] = "pending",
    extraHeaders?: Record<string, string>
  ) => api.get<AdminUser[]>(`/api/v1/admin/users?status=${status}`, { ...extraHeaders }),

  // GET /api/v1/admin/users/pending/count - badge count.
  pendingCount: (extraHeaders?: Record<string, string>) =>
    api.get<{ count: number }>("/api/v1/admin/users/pending/count", { ...extraHeaders }),

  // POST /api/v1/admin/users/{id}/approve
  approve: (userId: string) =>
    api.post<{ status: string }>(`/api/v1/admin/users/${userId}/approve`, {}),

  // POST /api/v1/admin/users/{id}/reject - reason is optional.
  reject: (userId: string, reason?: string) =>
    api.post<{ status: string }>(`/api/v1/admin/users/${userId}/reject`, { reason }),

  // POST /api/v1/admin/users/{id}/password-reset - returns a temporary
  // password, shown once. The owner must change it on next login.
  resetPassword: (userId: string) =>
    api.post<{ temporary_password: string }>(`/api/v1/admin/users/${userId}/password-reset`, {}),
};

// Workspace settings. Singular /workspace: the target is established by the
// X-Workspace-ID header, not a path segment.
export interface Workspace {
  id: string;
  name: string;
  locale: "id" | "en";
  timezone: string;
  // Read-only here — owned by the payment flow, not the settings form.
  plan: string;
  created_at: string;
  // The caller's role, so the UI can render read-only without a second request.
  role: "owner" | "caregiver" | "viewer";
}

export const workspaceApi = {
  // GET /api/v1/workspace - current settings. Any member may read.
  // See authApi.me for why `extraHeaders` exists (server-side cookie forward).
  get: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<Workspace>("/api/v1/workspace", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),
  // PATCH /api/v1/workspace - owner only. Omitted fields are left unchanged.
  update: (
    workspaceId: string,
    body: { name?: string; locale?: "id" | "en"; timezone?: string }
  ) => api.patch<Workspace>("/api/v1/workspace", body, { "X-Workspace-ID": workspaceId }),

  // DELETE /api/v1/workspace - owner only. Requires the exact workspace name
  // as confirmation; the delete cascades to all workspace data.
  delete: (workspaceId: string, confirmName: string) =>
    api.deleteWithBody<{ status: string }>(
      "/api/v1/workspace",
      { confirm_name: confirmName },
      { "X-Workspace-ID": workspaceId }
    ),
};

// Health check
export const healthApi = {
  healthz: () => api.get<{ status: string }>("/healthz"),
  readyz: () => api.get<{ status: string }>("/readyz"),
  version: () => api.get<{ version: string; timestamp: string }>("/api/v1/version"),
};

// AUTH-005: owner-side PIN reset approvals.
export interface PendingPINReset {
  id: string;
  requester_id: string;
  name: string;
  phone: string;
  device_label?: string;
  requested_at: string;
  expires_at: string;
}

export const pinResetApi = {
  // GET /api/v1/workspace/pin-resets - Pending requests awaiting the owner.
  list: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<PendingPINReset[]>("/api/v1/workspace/pin-resets", {
      "X-Workspace-ID": workspaceId,
      ...extraHeaders,
    }),

  // POST /api/v1/workspace/pin-resets/{id}/approve - Mint a single-use,
  // 15-minute token bound to the device that asked. The owner passes it to
  // the caregiver's waiting phone; it never grants the owner anything.
  approve: (workspaceId: string, requestId: string) =>
    api.post<{ reset_token: string; expires_at: string }>(
      `/api/v1/workspace/pin-resets/${requestId}/approve`,
      {},
      { "X-Workspace-ID": workspaceId },
    ),

  // POST /api/v1/workspace/pin-resets/{id}/deny
  deny: (workspaceId: string, requestId: string) =>
    api.post<{ status: string }>(
      `/api/v1/workspace/pin-resets/${requestId}/deny`,
      {},
      { "X-Workspace-ID": workspaceId },
    ),
};

// SFT-004 / RPT-004: shift history. A shift is workspace-scoped (a caregiver
// checks in to a workspace, not to one recipient), so the same rows feed both
// the owner's history page and the per-day cards on a recipient timeline.
export interface ShiftRow {
  id: string;
  caregiver_id: string;
  caregiver_name: string;
  checked_in_at: string;
  // Absent while the caregiver is still on shift.
  checked_out_at?: string;
  handoff_note?: string;
}

export const shiftApi = {
  // GET /api/v1/shifts - owner only; 403s for caregivers and viewers.
  // All filters are optional and combinable; `date` is shorthand for
  // from=to=<day>. Dates are interpreted in the workspace timezone.
  list: (
    workspaceId: string,
    filters?: { caregiverId?: string; date?: string; from?: string; to?: string },
    extraHeaders?: Record<string, string>
  ) => {
    const qs = new URLSearchParams();
    if (filters?.caregiverId) qs.set("caregiver_id", filters.caregiverId);
    if (filters?.date) qs.set("date", filters.date);
    if (filters?.from) qs.set("from", filters.from);
    if (filters?.to) qs.set("to", filters.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return api.get<ShiftRow[]>(`/api/v1/shifts${suffix}`, {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    });
  },

  // GET /api/v1/shifts/active - the caller's currently open shift, if any.
  // 404s when the caller has no active shift; callers should treat that as
  // "not on shift" rather than a hard error. Owner-safe: the server scopes
  // by the authenticated user, so an owner just gets 404.
  getActive: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<ShiftRow>("/api/v1/shifts/active", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // POST /api/v1/shifts/check-in — starts a shift for the given caregiver.
  // Service enforces one open shift per caregiver.
  checkIn: (workspaceId: string, caregiverId: string) =>
    api.post<ShiftRow>(
      "/api/v1/shifts/check-in",
      { caregiver_id: caregiverId },
      { "X-Workspace-ID": workspaceId },
    ),

  // POST /api/v1/shifts/check-out — closes the caller's active shift with
  // an optional handoff note (SFT-002 #4).
  checkOut: (workspaceId: string, caregiverId: string, handoffNote?: string) =>
    api.post<ShiftRow>(
      "/api/v1/shifts/check-out",
      { caregiver_id: caregiverId, handoff_note: handoffNote },
      { "X-Workspace-ID": workspaceId },
    ),
};

// NOT-001 (6): a caregiver's own reminder settings. Scoped to the caller —
// there is no way to read or change someone else's prefs, by design.
export interface ReminderPrefs {
  disabled: boolean;
  // YYYY-MM-DD, or null when no snooze is active.
  snoozed_until: string | null;
}

export const reminderApi = {
  // GET /api/v1/me/reminder-prefs
  get: (workspaceId: string, extraHeaders?: Record<string, string>) =>
    api.get<ReminderPrefs>("/api/v1/me/reminder-prefs", {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),

  // PUT /api/v1/me/reminder-prefs
  // snoozeDays: 0 clears a snooze, N>0 snoozes N days from today inclusive.
  update: (workspaceId: string, disabled: boolean, snoozeDays: number) =>
    api.put<ReminderPrefs>(
      "/api/v1/me/reminder-prefs",
      { disabled, snooze_days: snoozeDays },
      { "X-Workspace-ID": workspaceId },
    ),
};
