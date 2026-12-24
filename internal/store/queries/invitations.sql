-- name: CreateInvitation :one
-- WRK-004: owner invites a caregiver. Only the SHA-256 hash of the token is
-- stored (SEC-003) — the raw token exists only in the returned WhatsApp link.
-- invitee_email is optional; when set, the verify handler uses it to exempt
-- the invitee from the approval gate on their magic-link click.
INSERT INTO invitations (
    workspace_id, recipient_id, token_hash, invitee_name, invitee_email, role, invited_by, expires_at,
    invitee_username, invitee_phone
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
RETURNING *;

-- name: GetInvitationByHash :one
-- Public lookup used by the claim page. Returns the row regardless of state so
-- the handler can distinguish "expired" from "already used" from "revoked".
SELECT i.*, w.name AS workspace_name, COALESCE(u.full_name, '')::text AS inviter_name
FROM invitations i
JOIN workspaces w ON w.id = i.workspace_id
LEFT JOIN users u ON u.id = i.invited_by
WHERE i.token_hash = $1;

-- name: ConsumeInvitation :one
-- Single-use claim. The WHERE clause is the guard: it only matches a row that
-- is still unconsumed, unrevoked and unexpired, so a double-claim affects zero
-- rows and returns ErrNoRows rather than granting access twice. The saved
-- phone is no longer needed once claimed.
UPDATE invitations
SET consumed_at = now(), consumed_by = $2, invitee_phone = NULL
WHERE token_hash = $1
  AND consumed_at IS NULL
  AND revoked_at IS NULL
  AND expires_at > now()
RETURNING *;

-- name: ListPendingInvitations :many
-- Owner-facing list of outstanding invites for the workspace, with the
-- recipients each one assigns on claim.
SELECT i.*,
    COALESCE(
        (SELECT array_agg(ir.recipient_id ORDER BY ir.recipient_id)
         FROM invitation_recipients ir WHERE ir.invitation_id = i.id),
        '{}'
    )::uuid[] AS recipient_ids
FROM invitations i
WHERE i.workspace_id = $1
  AND i.consumed_at IS NULL
  AND i.revoked_at IS NULL
  AND i.expires_at > now()
ORDER BY i.created_at DESC;

-- name: RevokeInvitation :one
-- WRK-004.2: owner cancels an outstanding invite. Workspace-scoped so an owner
-- cannot revoke another tenant's invitation.
UPDATE invitations
SET revoked_at = now(), invitee_phone = NULL
WHERE id = $1 AND workspace_id = $2 AND consumed_at IS NULL AND revoked_at IS NULL
RETURNING *;

-- name: CountActiveRecipientsIn :one
-- How many of the given ids are active recipients of this workspace: the
-- invite refuses ids from another tenant or archived profiles.
SELECT count(*) FROM care_recipients
WHERE workspace_id = sqlc.arg(workspace_id)
  AND id = ANY(sqlc.arg(recipient_ids)::uuid[])
  AND is_active;

-- name: AddInvitationRecipients :exec
INSERT INTO invitation_recipients (invitation_id, recipient_id)
SELECT sqlc.arg(invitation_id), unnest(sqlc.arg(recipient_ids)::uuid[])
ON CONFLICT DO NOTHING;

-- name: AssignInvitationRecipients :exec
-- On claim: assign the caregiver to the invite's recipients that are still
-- active in the workspace (one archived since the invite is skipped).
INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id)
SELECT r.workspace_id, r.id, sqlc.arg(caregiver_id)
FROM invitation_recipients ir
JOIN care_recipients r ON r.id = ir.recipient_id
WHERE ir.invitation_id = sqlc.arg(invitation_id)
  AND r.workspace_id = sqlc.arg(workspace_id)
  AND r.is_active
ON CONFLICT (recipient_id, caregiver_id)
DO UPDATE SET is_active = true, updated_at = now();

-- name: ListInvitationPreviewRecipients :many
-- The claim page's "Anda akan merawat {name}": names and photos of the
-- invite's recipients that are still active, nothing else.
SELECT COALESCE(NULLIF(TRIM(r.display_name), ''), r.full_name)::text AS name, r.photo_url
FROM invitation_recipients ir
JOIN care_recipients r ON r.id = ir.recipient_id
WHERE ir.invitation_id = $1 AND r.is_active
ORDER BY r.created_at;
