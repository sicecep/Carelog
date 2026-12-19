-- Health records step 3: private photos and their deletion outbox
-- (PRD §6.12 HRC-000 (2), RFC §21.6).

-- name: CreateHealthFile :one
INSERT INTO health_files (workspace_id, recipient_id, visit_id, vaccination_id, file_path, provider_file_id, uploaded_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: ListHealthFilesForVisits :many
SELECT * FROM health_files
WHERE visit_id = ANY(sqlc.arg(visit_ids)::uuid[])
ORDER BY created_at, id;

-- name: ListHealthFilesForVaccinations :many
SELECT * FROM health_files
WHERE vaccination_id = ANY(sqlc.arg(vaccination_ids)::uuid[])
ORDER BY created_at, id;

-- name: GetHealthFile :one
SELECT * FROM health_files
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: DeleteHealthFile :execrows
DELETE FROM health_files
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: CountHealthFilesForVisit :one
SELECT COUNT(*) FROM health_files WHERE visit_id = $1;

-- name: CountHealthFilesForVaccination :one
SELECT COUNT(*) FROM health_files WHERE vaccination_id = $1;

-- name: ListProviderFileIDsForVisit :many
SELECT provider_file_id FROM health_files WHERE visit_id = $1;

-- name: ListProviderFileIDsForVaccination :many
SELECT provider_file_id FROM health_files WHERE vaccination_id = $1;

-- name: LockVaccination :one
SELECT id FROM vaccinations
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3
FOR UPDATE;

-- name: QueueFileDeletion :exec
INSERT INTO health_file_deletions (workspace_id, provider_file_id) VALUES ($1, $2);

-- name: QueueFolderDeletion :exec
INSERT INTO health_file_deletions (workspace_id, folder_path) VALUES ($1, $2);

-- name: ClaimFileDeletions :many
-- Due rows, locked so a second sweep running at once skips them.
SELECT * FROM health_file_deletions
WHERE next_attempt_at <= sqlc.arg(now_at)
ORDER BY next_attempt_at, id
LIMIT sqlc.arg(batch)
FOR UPDATE SKIP LOCKED;

-- name: FinishFileDeletion :exec
DELETE FROM health_file_deletions WHERE id = $1;

-- name: RetryFileDeletion :exec
UPDATE health_file_deletions
SET attempts = attempts + 1, next_attempt_at = sqlc.arg(next_attempt_at)
WHERE id = sqlc.arg(id);
