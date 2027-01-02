#!/usr/bin/env bash
set -euo pipefail

# Standardized release script for Rehabman frontend (and optional exercise media).
# Usage:
#   ./deploy/release.sh                # check + build + backup + sync frontend + verify
#   ./deploy/release.sh --with-media   # also sync backend/data/exercise-media/

HOST="${DEPLOY_HOST:-119.45.42.217}"
WEB_ROOT="${DEPLOY_WEB_ROOT:-/var/www/rehabman/medical}"
RELEASE_BACKEND="${DEPLOY_BACKEND_ROOT:-/home/ubuntu/rehab-releases/sync-identity-d73a539/backend}"
BACKUP_DIR="${DEPLOY_BACKUP_DIR:-/home/ubuntu/backups}"
API_PREFIX="${VITE_API_PREFIX:-/medical}"
WITH_MEDIA=0

for arg in "$@"; do
  case "$arg" in
    --with-media) WITH_MEDIA=1 ;;
    *) echo "Unknown flag: $arg" >&2; exit 2 ;;
  esac
done

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> 1/5 Checking shared cross-platform artifacts"
node scripts/check_shared.mjs

echo "==> 2/5 Type-checking and building frontend (${API_PREFIX}/)"
(
  cd frontend
  npx tsc --noEmit
  VITE_API_PREFIX="$API_PREFIX" npx vite build
)

ENTRY_JS="$(grep -o "${API_PREFIX}/assets/index-[^\"]*\.js" frontend/dist/index.html | head -n 1)"
test -n "$ENTRY_JS"

echo "==> 3/5 Backing up remote frontend on ${HOST}"
STAMP="$(date +%Y%m%d%H%M%S)"
BACKUP_PATH="${BACKUP_DIR}/medical-before-${STAMP}"
ssh -o ConnectTimeout=10 "$HOST" "mkdir -p '${BACKUP_DIR}' && cp -a '${WEB_ROOT}' '${BACKUP_PATH}'"

SYNC_STARTED=0
rollback() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$SYNC_STARTED" -eq 1 ]; then
    echo "ERROR: Release failed (exit ${rc}), rolling back ${WEB_ROOT} from ${BACKUP_PATH}" >&2
    ssh -o ConnectTimeout=10 "$HOST" "cp -a '${BACKUP_PATH}/.' '${WEB_ROOT}/'" || true
  fi
  exit "$rc"
}
trap rollback EXIT

echo "==> 4/5 Syncing frontend assets and index.html"
SYNC_STARTED=1
rsync -az frontend/dist/assets/ "${HOST}:${WEB_ROOT}/assets/"
rsync -az frontend/dist/vite.svg frontend/dist/index.html "${HOST}:${WEB_ROOT}/"
# Self-hosted pose model + WASM runtime (must ship before the new entry bundle is used).
[ -d frontend/dist/mediapipe ] && rsync -az frontend/dist/mediapipe/ "${HOST}:${WEB_ROOT}/mediapipe/"

if [ "$WITH_MEDIA" -eq 1 ]; then
  echo "==> Syncing backend/data/exercise-media/"
  rsync -az backend/data/exercise-media/ "${HOST}:${RELEASE_BACKEND}/data/exercise-media/"
fi

echo "==> 5/5 Verifying live endpoint"
LIVE_JS="$(curl -sk "https://${HOST}${API_PREFIX}/" | grep -o "${API_PREFIX}/assets/index-[^\"]*\.js" | head -n 1)"
if [ "$LIVE_JS" != "$ENTRY_JS" ]; then
  echo "ERROR: Live entry (${LIVE_JS}) does not match built entry (${ENTRY_JS})" >&2
  exit 1
fi
BACKEND_HTTP="$(ssh -o ConnectTimeout=10 "$HOST" "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:15512/docs")"
if [ -d frontend/dist/mediapipe ]; then
  MODEL_TYPE="$(curl -sk -o /dev/null -w '%{content_type}' "https://${HOST}${API_PREFIX}/mediapipe/pose_landmarker_lite.task")"
  case "$MODEL_TYPE" in text/html*) echo "ERROR: pose model not served (got ${MODEL_TYPE})" >&2; exit 1;; esac
fi
SYNC_STARTED=0
echo "Release verified: live=${LIVE_JS}, backend_docs_http=${BACKEND_HTTP}"
