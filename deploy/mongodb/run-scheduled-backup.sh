#!/bin/sh
set -eu
umask 077

: "${REHABMAN_BACKUP_BACKEND:?Configure the dedicated backup backend directory}"
: "${REHABMAN_BACKUP_DIR:?Configure the approved backup directory}"
: "${CREDENTIALS_DIRECTORY:?The backup service must load its MongoDB credential}"

case "$REHABMAN_BACKUP_BACKEND" in
    /*) ;;
    *) printf '%s\n' 'Backup backend path must be absolute.' >&2; exit 1 ;;
esac
case "$REHABMAN_BACKUP_DIR" in
    /*) ;;
    *) printf '%s\n' 'Backup destination must be absolute.' >&2; exit 1 ;;
esac

credential="$CREDENTIALS_DIRECTORY/mongodb-uri"
if [ ! -r "$credential" ]; then
    printf '%s\n' 'The MongoDB backup credential is unavailable.' >&2
    exit 1
fi
if [ ! -d "$REHABMAN_BACKUP_DIR" ] ||
    [ "$(stat -Lc '%u:%a' -- "$REHABMAN_BACKUP_DIR")" != "$(id -u):700" ]; then
    printf '%s\n' 'The backup destination must already exist and be owned by the backup account with mode 0700.' >&2
    exit 1
fi

cd "$REHABMAN_BACKUP_BACKEND"
if [ ! -x .venv/bin/python ] || [ ! -r scripts/backup_mongodb.py ]; then
    printf '%s\n' 'The dedicated backend directory must contain the runnable virtual environment and backup script.' >&2
    exit 1
fi
# Keep unfinished archives out of the set that retention and restore tools can select.
run_dir=$(mktemp -d "$REHABMAN_BACKUP_DIR/.backup-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
private_credential=''
trap 'if [ -n "$private_credential" ]; then rm -f -- "$private_credential"; fi; rm -rf -- "$run_dir"' EXIT
backup_name=$(basename "$run_dir")
ready_dir="$REHABMAN_BACKUP_DIR/${backup_name#.}"
# Newer systemd versions can expose the credential as 0440 with an ACL.
# Normalize it in the private runtime directory for the backup tool's file check.
private_credential=$(mktemp "${TMPDIR:-/tmp}/rehab-mongodb-uri-XXXXXX")
cat -- "$credential" > "$private_credential"
.venv/bin/python -m scripts.backup_mongodb --oplog --uri-file "$private_credential" --output-dir "$run_dir" >/dev/null
mv -T -n -- "$run_dir" "$ready_dir"
if [ -d "$run_dir" ]; then
    printf '%s\n' 'The completed backup directory could not be published.' >&2
    exit 1
fi
printf '%s\n' 'REHABMAN_BACKUP_OK'
