#!/usr/bin/env bash
# carelog-pg-backup — encrypted Postgres backup to Tencent COS (production).
#
# Installed to /usr/local/bin/carelog-pg-backup and run nightly by
# carelog-pg-backup.timer. Config: /etc/carelog/backup.env (see
# deploy/env/backup.env.example). Setup and restore: docs/deploy-production.md.
#
# Steps: pg_dump (custom format) → check the archive is readable → encrypt
# with age (public key only; the private key never lives on the server) →
# upload to COS → prune local copies → optional heartbeat ping.
set -euo pipefail

readonly BACKUP_DIR="${BACKUP_DIR:-/var/backups/carelog}"
readonly DB_NAME="${DB_NAME:-carelog}"
readonly LOCAL_KEEP_DAYS="${LOCAL_KEEP_DAYS:-7}"
readonly AGE_RECIPIENT="${AGE_RECIPIENT:?AGE_RECIPIENT missing from backup.env}"
readonly RCLONE_REMOTE="${RCLONE_REMOTE:?RCLONE_REMOTE missing from backup.env}"
readonly HEARTBEAT_URL="${HEARTBEAT_URL:-}"

log() { printf '[backup] %s\n' "$*"; }

umask 077
install -d -m 700 "${BACKUP_DIR}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
plain="${BACKUP_DIR}/.${DB_NAME}-${stamp}.dump"
sealed="${BACKUP_DIR}/${DB_NAME}-${stamp}.dump.age"
# The unencrypted dump must never outlive this script.
trap 'rm -f "${plain}"' EXIT

log "dumping ${DB_NAME}"
runuser -u postgres -- pg_dump --format=custom "${DB_NAME}" >"${plain}"
pg_restore --list "${plain}" >/dev/null

log "encrypting → ${sealed}"
age --recipient "${AGE_RECIPIENT}" --output "${sealed}" "${plain}"
rm -f "${plain}"

remote_path="${RCLONE_REMOTE}/$(date -u +%Y/%m)/$(basename "${sealed}")"
log "uploading → ${remote_path}"
# The COS key may not list or create buckets, so skip rclone's bucket check.
rclone copyto --s3-no-check-bucket "${sealed}" "${remote_path}"

log "pruning local copies older than ${LOCAL_KEEP_DAYS} days"
find "${BACKUP_DIR}" -maxdepth 1 -name '*.dump.age' -mtime "+${LOCAL_KEEP_DAYS}" -delete

if [[ -n "${HEARTBEAT_URL}" ]]; then
	curl -fsS -m 10 --retry 3 -o /dev/null "${HEARTBEAT_URL}"
fi
log "done ($(du -h "${sealed}" | cut -f1))"
