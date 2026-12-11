#!/bin/sh
set -eu
umask 077
: "${CREDENTIALS_DIRECTORY:?}"
: "${RUNTIME_DIRECTORY:?}"
backup_dir=/var/backups/rehabman
if [ "$(stat -Lc '%u:%a' "$backup_dir")" != "$(id -u):700" ]; then
    echo 'Invalid backup destination permissions' >&2
    exit 1
fi
stage=$(mktemp -d "$RUNTIME_DIRECTORY/stage.XXXXXXXX")
pending=''
trap 'if [ -n "$pending" ]; then rm -f -- "$pending"; fi; rm -rf -- "$stage"' EXIT
export REHABMAN_BACKUP_DIR="$stage" TMPDIR="$RUNTIME_DIRECTORY" GNUPGHOME="$stage/.gpg"
mkdir -m 700 "$GNUPGHOME"
/usr/local/libexec/rehabman-mongodb-dump
set -- "$stage"/backup-*
[ "$#" -eq 1 ] && [ -d "$1" ]
backup_name=${1##*/}
pending=$(mktemp "$backup_dir/.backup-XXXXXXXX")
tar -cf "$stage/backup.tar" -C "$stage" "$backup_name"
gpg --no-options --batch --yes --pinentry-mode loopback --no-symkey-cache \
    --passphrase-file "$CREDENTIALS_DIRECTORY/archive-key" --cipher-algo AES256 \
    --compress-algo none --output "$pending" --symmetric "$stage/backup.tar"
test -s "$pending"
ln -- "$pending" "$backup_dir/$backup_name.tar.gpg"
printf '%s\n' 'REHABMAN_ENCRYPTED_BACKUP_OK'
