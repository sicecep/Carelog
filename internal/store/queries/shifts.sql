-- name: CheckInShift :one
-- SFT-001: caregiver starts a shift. No open-shift check here — the service
-- layer enforces "one active shift per caregiver" before calling this.
INSERT INTO shifts (workspace_id, caregiver_id, checked_in_at)
VALUES ($1, $2, $3)
RETURNING *;

-- name: GetActiveShift :one
-- The caregiver's currently open shift (checked_out_at IS NULL), if any.
-- Scoped by workspace_id for tenant safety.
SELECT * FROM shifts
WHERE workspace_id = $1 AND caregiver_id = $2 AND checked_out_at IS NULL
LIMIT 1;

-- name: CheckOutShift :one
-- SFT-002: ends the caregiver's active shift with an optional handoff note.
-- Scoped by workspace_id + caregiver_id so a caregiver can only close their
-- own shift, and only while it is still open.
UPDATE shifts
SET checked_out_at = $4, handoff_note = $5, updated_at = now()
WHERE id = $1 AND workspace_id = $2 AND caregiver_id = $3 AND checked_out_at IS NULL
RETURNING *;

-- name: GetLastCompletedShiftForWorkspace :one
-- SFT-003: most recently completed shift in the workspace (any caregiver),
-- used to build the "Handoff from [Name]" banner for the next check-in.
-- COALESCE so an AUTH-005 phone-only caregiver (NULL full_name) renders as
-- their phone number rather than an empty "Handoff from " banner.
SELECT s.*, COALESCE(u.full_name, u.username, u.email, u.phone) AS caregiver_name
FROM shifts s
JOIN users u ON u.id = s.caregiver_id
WHERE s.workspace_id = $1 AND s.checked_out_at IS NOT NULL
ORDER BY s.checked_out_at DESC
LIMIT 1;

-- name: ListShiftsForWorkspace :many
-- SFT-004: owner's shift history, filterable by caregiver and date range.
-- sqlc.narg lets each filter be optional independently. Same COALESCE
-- treatment as above — a phone-only caregiver must not appear as a nameless
-- row in the owner's history list.
SELECT s.*, COALESCE(u.full_name, u.username, u.email, u.phone) AS caregiver_name
FROM shifts s
JOIN users u ON u.id = s.caregiver_id
WHERE s.workspace_id = $1
  AND (sqlc.narg('caregiver_id')::uuid IS NULL OR s.caregiver_id = sqlc.narg('caregiver_id'))
  AND (sqlc.narg('from')::timestamptz IS NULL OR s.checked_in_at >= sqlc.narg('from'))
  AND (sqlc.narg('to')::timestamptz IS NULL OR s.checked_in_at <= sqlc.narg('to'))
ORDER BY s.checked_in_at DESC;

-- name: ListShiftsForWorkspaceRange :many
-- Linimasa PDF export: the workspace's shifts checked in on workspace-local
-- days from_day..to_day (the on-screen Linimasa shows the day's workspace
-- shifts). Name or username only, never email or phone.
SELECT s.*, COALESCE(u.full_name, u.username) AS caregiver_name
FROM shifts s
JOIN users u ON u.id = s.caregiver_id
WHERE s.workspace_id = sqlc.arg(workspace_id)
  AND (s.checked_in_at AT TIME ZONE sqlc.arg(timezone)::text)::date
      BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
ORDER BY s.checked_in_at;
