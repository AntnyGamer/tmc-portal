#!/usr/bin/env bash
# Forced SSH command for read-only encrypted backups. No plaintext archive is written.
set -euo pipefail
umask 077
[[ ${SSH_ORIGINAL_COMMAND:-} == backup ]] || { echo 'Only the backup command is permitted.' >&2; exit 1; }
database=$(cat /etc/tmc-backup/database)
case "$database" in tmc_portal|tmc_portal_rehearsal) ;; *) echo 'Invalid backup database' >&2; exit 1;; esac
recipient=$(cat /etc/tmc-backup/recipient)
[[ $recipient =~ ^[0-9A-Fa-f]{40}$ ]] || exit 1
export GNUPGHOME=/var/lib/tmc-backup/gnupg
# Peer authentication on the local PostgreSQL socket; no database password.
exec 9>/run/tmc-backup/backup.lock
flock -n 9 || { echo 'Backup already running.' >&2; exit 1; }
timeout 240s pg_dump --host=/var/run/postgresql --username=tmc_backup \
 --format=custom --compress=6 --no-owner --no-privileges --no-tablespaces \
 --no-password --dbname="$database" |
 gpg --batch --no-tty --trust-model always --recipient "$recipient" --encrypt
