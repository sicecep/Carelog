#!/usr/bin/env bash
# release.sh — activate a CareLog release on the VPS.
#
# Usage (run as the deploy user, see docs/deploy.md):
#   release.sh /tmp/carelog-<sha>.tar.gz <sha>
#
# Steps: unpack → run migrations (goose, from the new release) → switch the
# `current` symlink → restart services → health-check → roll back the symlink
# if the new release is unhealthy. Migrations are NOT rolled back: they must be
# backward-compatible with the previous binary (expand → migrate → contract).
set -euo pipefail

readonly APP_ROOT="${APP_ROOT:-/opt/carelog}"
readonly RELEASES_DIR="${APP_ROOT}/releases"
readonly CURRENT_LINK="${APP_ROOT}/current"
readonly API_ENV_FILE="${API_ENV_FILE:-/etc/carelog/api.env}"
readonly WEB_CACHE_DIR="${WEB_CACHE_DIR:-/var/cache/carelog-web}"
readonly API_READY_URL="http://127.0.0.1:8080/readyz"
readonly WEB_READY_URL="http://127.0.0.1:3000/"
readonly HEALTH_ATTEMPTS=30
readonly HEALTH_INTERVAL_SECONDS=2
readonly RELEASES_TO_KEEP=5

tarball="${1:?usage: release.sh <tarball> <sha>}"
sha="${2:?usage: release.sh <tarball> <sha>}"
release_dir="${RELEASES_DIR}/$(date -u +%Y%m%d%H%M%S)-${sha:0:12}"

log() { printf '[release] %s\n' "$*"; }

# Reads one key from the env file without sourcing it: values such as
# RESEND_FROM contain "<" and spaces that a shell would misinterpret.
env_value() {
	grep -E "^$1=" "${API_ENV_FILE}" | tail -n 1 | cut -d= -f2-
}

wait_healthy() {
	local url="$1"
	for _ in $(seq "${HEALTH_ATTEMPTS}"); do
		if curl -fsS -o /dev/null "${url}"; then
			return 0
		fi
		sleep "${HEALTH_INTERVAL_SECONDS}"
	done
	return 1
}

restart_services() {
	sudo systemctl restart carelog-api
	sudo systemctl restart carelog-web
}

log "unpacking ${tarball} → ${release_dir}"
mkdir -p "${release_dir}"
tar -xzf "${tarball}" -C "${release_dir}"
rm -f "${tarball}"

# Next.js writes its image cache under .next/cache; the release tree is
# read-only for the service, so point that at a writable directory.
rm -rf "${release_dir}/web/.next/cache"
ln -s "${WEB_CACHE_DIR}" "${release_dir}/web/.next/cache"

log "running migrations"
database_url="$(env_value DATABASE_URL)"
if [[ -z "${database_url}" ]]; then
	log "DATABASE_URL missing from ${API_ENV_FILE}"
	exit 1
fi
"${release_dir}/bin/goose" -dir "${release_dir}/migrations" postgres "${database_url}" up

previous_release=""
if [[ -L "${CURRENT_LINK}" ]]; then
	previous_release="$(readlink -f "${CURRENT_LINK}")"
fi

log "switching current → ${release_dir}"
ln -sfn "${release_dir}" "${CURRENT_LINK}.next"
mv -T "${CURRENT_LINK}.next" "${CURRENT_LINK}"
restart_services

if wait_healthy "${API_READY_URL}" && wait_healthy "${WEB_READY_URL}"; then
	log "release ${sha} is healthy"
else
	log "release ${sha} failed health checks"
	if [[ -n "${previous_release}" ]]; then
		log "rolling back to ${previous_release}"
		ln -sfn "${previous_release}" "${CURRENT_LINK}.next"
		mv -T "${CURRENT_LINK}.next" "${CURRENT_LINK}"
		restart_services
	fi
	exit 1
fi

log "pruning old releases (keeping ${RELEASES_TO_KEEP})"
# Release dirs sort chronologically by their timestamp prefix.
mapfile -t old_releases < <(ls -1d "${RELEASES_DIR}"/*/ | sort | head -n "-${RELEASES_TO_KEEP}")
for dir in "${old_releases[@]}"; do
	[[ "$(readlink -f "${dir}")" == "$(readlink -f "${CURRENT_LINK}")" ]] && continue
	rm -rf "${dir}"
done
