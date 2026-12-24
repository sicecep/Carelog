-- name: CreateIncident :one
INSERT INTO incidents (
    workspace_id, recipient_id, reporter_id, type, severity, 
    description, action_taken, occurred_at, photo_urls
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
RETURNING *;

-- name: GetIncident :one
-- Scoped by workspace_id for tenant safety.
SELECT * FROM incidents
WHERE id = $1 AND workspace_id = $2;

-- name: ListIncidents :many
-- Lists incidents for a workspace, filterable by date range.
SELECT
    i.*,
    -- COALESCE so an AUTH-005 phone-only caregiver still renders as an
    -- attributable reporter in RPT-002's contributor chips.
    COALESCE(u.full_name, u.username, u.email, u.phone) as reporter_name,
    r.full_name as recipient_name
FROM incidents i
JOIN users u ON u.id = i.reporter_id
JOIN care_recipients r ON r.id = i.recipient_id
WHERE i.workspace_id = $1 AND i.occurred_at BETWEEN $2 AND $3
ORDER BY i.occurred_at DESC;

-- name: ListIncidentsByRecipient :many
-- RPT-001: Lists incidents for a specific recipient, pinned at the top of the timeline.
SELECT 
    i.*,
    COALESCE(u.full_name, u.username, u.email, u.phone) as reporter_name
FROM incidents i
JOIN users u ON u.id = i.reporter_id
-- The day is the workspace's local day (the timeline's day), not the UTC day.
WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.recipient_id = sqlc.arg(recipient_id)
  AND (i.occurred_at AT TIME ZONE sqlc.arg(timezone)::text)::date = sqlc.arg(day)::date
ORDER BY i.occurred_at DESC;

-- name: UpdateIncident :one
-- Scoped by workspace_id for tenant safety.
UPDATE incidents
SET 
    type = $2, 
    severity = $3, 
    description = $4, 
    action_taken = $5,
    occurred_at = $6,
    photo_urls = $8
WHERE id = $1 AND workspace_id = $7
RETURNING *;

-- name: DeleteIncident :exec
-- Scoped by workspace_id for tenant safety.
DELETE FROM incidents
WHERE id = $1 AND workspace_id = $2;

-- name: AcknowledgeIncident :one
-- INC-ACK (PRD §6.5): owner acknowledges an incident with an optional comment.
-- Idempotency guard: acknowledged_at IS NULL — the first acknowledgment wins,
-- a second attempt matches zero rows and surfaces as no-rows to the caller.
-- Scoped by workspace_id for tenant safety.
UPDATE incidents
SET
    acknowledged_by = $3,
    acknowledged_at = now(),
    ack_comment = $4
WHERE id = $1 AND workspace_id = $2 AND acknowledged_at IS NULL
RETURNING *;

-- name: ListIncidentsForRecipientRange :many
-- Linimasa PDF export: a recipient's incidents over workspace-local days
-- from_day..to_day. Name or username only, never email or phone.
SELECT
    i.*,
    COALESCE(u.full_name, u.username) AS reporter_name
FROM incidents i
JOIN users u ON u.id = i.reporter_id
WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.recipient_id = sqlc.arg(recipient_id)
  AND (i.occurred_at AT TIME ZONE sqlc.arg(timezone)::text)::date
      BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
ORDER BY i.occurred_at;
