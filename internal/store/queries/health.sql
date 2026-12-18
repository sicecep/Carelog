-- Health records (PRD §6.12, RFC §21). Every query is scoped by workspace and
-- recipient, so a guessed ID from another tenant matches nothing.

-- name: UpsertHealthConsent :exec
INSERT INTO health_consents (workspace_id, recipient_id, user_id, version)
VALUES ($1, $2, $3, $4)
ON CONFLICT (recipient_id, version) DO NOTHING;

-- name: HasHealthConsent :one
SELECT EXISTS (
    SELECT 1 FROM health_consents
    WHERE workspace_id = $1 AND recipient_id = $2 AND version = $3
);

-- name: GetHealthCard :one
SELECT * FROM health_cards
WHERE workspace_id = $1 AND recipient_id = $2;

-- name: InsertHealthCard :one
-- First save. No row back means another device created the card first.
INSERT INTO health_cards (recipient_id, workspace_id, details_enc, updated_by)
VALUES ($1, $2, $3, $4)
ON CONFLICT (recipient_id) DO NOTHING
RETURNING updated_at;

-- name: UpdateHealthCard :one
-- Later saves carry the version they were loaded with. No row back means the
-- card changed since. updated_at comes from RETURNING, never a second read:
-- a second read could return another device's newer version.
UPDATE health_cards
SET details_enc = sqlc.arg(details_enc),
    updated_by  = sqlc.arg(updated_by),
    updated_at  = clock_timestamp()
WHERE workspace_id = sqlc.arg(workspace_id)
  AND recipient_id = sqlc.arg(recipient_id)
  AND updated_at = sqlc.arg(expected_updated_at)
RETURNING updated_at;

-- name: GetWorkspaceOwnerContact :one
-- The owner a caregiver can call when the health card has no emergency
-- contact (PRD §21.3). The longest-standing active owner.
SELECT COALESCE(u.full_name, '')::text AS full_name, u.phone
FROM workspace_members m
JOIN users u ON u.id = m.user_id
WHERE m.workspace_id = $1 AND m.role = 'owner' AND u.is_active
ORDER BY m.joined_at, u.id
LIMIT 1;

-- name: ListVaccinations :many
SELECT * FROM vaccinations
WHERE workspace_id = $1 AND recipient_id = $2
ORDER BY given_on DESC, created_at DESC;

-- name: CountVaccinations :one
SELECT COUNT(*) FROM vaccinations
WHERE workspace_id = $1 AND recipient_id = $2;

-- name: CreateVaccination :one
INSERT INTO vaccinations (
    workspace_id, recipient_id, vaccine_name, given_on, given_precision,
    dose_label, place, note, created_by
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
RETURNING *;

-- name: UpdateVaccination :one
UPDATE vaccinations
SET vaccine_name    = sqlc.arg(vaccine_name),
    given_on        = sqlc.arg(given_on),
    given_precision = sqlc.arg(given_precision),
    dose_label      = sqlc.arg(dose_label),
    place           = sqlc.arg(place),
    note            = sqlc.arg(note),
    updated_at      = now()
WHERE id = sqlc.arg(id)
  AND workspace_id = sqlc.arg(workspace_id)
  AND recipient_id = sqlc.arg(recipient_id)
RETURNING *;

-- name: DeleteVaccination :execrows
DELETE FROM vaccinations
WHERE id = $1 AND workspace_id = $2 AND recipient_id = $3;
