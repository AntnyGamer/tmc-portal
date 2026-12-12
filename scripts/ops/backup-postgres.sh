#!/usr/bin/env bash
# Database credentials are unnecessary: the backup account uses local peer auth.
set -euo pipefail
umask 077
: "${RUNTIME_DIRECTORY:?systemd runtime directory required}"
database=$(cat /etc/tmc-backup/database)
case "$database" in tmc_portal|tmc_portal_rehearsal) ;; *) echo 'Invalid backup database' >&2; exit 1;; esac
recipient=$(cat /etc/tmc-backup/recipient)
[[ $recipient =~ ^[0-9A-Fa-f]{40}$ ]] || exit 1
export GNUPGHOME=/var/lib/tmc-backup/gnupg
exec 9>"$RUNTIME_DIRECTORY/backup.lock"
flock -n 9 || { echo 'Backup already running.' >&2; exit 1; }
work=$(mktemp -d "$RUNTIME_DIRECTORY/backup.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Stream the transaction-consistent compressed dump directly to GPG.
# No plaintext dump is written. pipefail prevents upload of partial dumps.
timeout 240s pg_dump --host=/var/run/postgresql --username=tmc_backup \
 --format=custom --compress=6 --no-owner --no-privileges --no-tablespaces \
 --no-password --dbname="$database" |
 gpg --batch --no-tty --trust-model always --recipient "$recipient" --encrypt --output "$work/backup.dump.gpg"
/opt/tmc-node/current/bin/node /opt/tmc-backup/backup-drive.cjs "$work/backup.dump.gpg" "$database"
# Expose only a successful production-backup timestamp, never archive contents.
if [[ $database == tmc_portal ]]; then
 status="${STATE_DIRECTORY:?systemd state directory required}"
 marker=$(mktemp "$status/.last-success.XXXXXXXX")
 trap 'rm -f -- "$marker"; rm -rf -- "$work"' EXIT
 date -u +%Y-%m-%dT%H:%M:%SZ > "$marker"
 chmod 0644 "$marker"
 mv -f -- "$marker" "$status/last-success"
fi
