#!/usr/bin/env bash
# Run as a dedicated, unprivileged backup service account. Never print secrets.
set -euo pipefail
umask 077
: "${PGSERVICE:?Configure the PostgreSQL backup service}"
: "${GNUPGHOME:?Set the backup service GPG home}"
: "${BACKUP_RECIPIENT_FINGERPRINT:?Set the offline recovery key fingerprint}"
: "${BACKUP_RCLONE_CONFIG:?Set the private rclone config path}"
: "${BACKUP_REMOTE:?Set the private object storage destination}"
[[ $BACKUP_RECIPIENT_FINGERPRINT =~ ^([0-9A-Fa-f]{40}|[0-9A-Fa-f]{64})$ ]] || {
  echo 'Invalid recovery key fingerprint' >&2; exit 1;
}
# Accept only a named rclone remote and a nonempty bucket/prefix.
[[ $BACKUP_REMOTE =~ ^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$ ]] || {
  echo 'Invalid object storage destination' >&2; exit 1;
}
for command in pg_dump pg_restore gpg rclone cmp flock mktemp; do
  command -v "$command" >/dev/null || { echo "Missing required command: $command" >&2; exit 1; }
done
: "${RUNTIME_DIRECTORY:?Set a private service runtime directory}"
exec 9>"$RUNTIME_DIRECTORY/backup.lock"
flock -n 9 || { echo 'A database backup is already running' >&2; exit 1; }
work=$(mktemp -d "$RUNTIME_DIRECTORY/backup.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
stamp=$(date -u +%Y%m%dT%H%M%SZ)
object="$BACKUP_REMOTE/tmc-$stamp-${work##*.}.dump.gpg"
# PostgreSQL custom format is transaction-consistent and compressed. pg_restore
# listing is an archive check, NOT a substitute for periodic real restore tests.
pg_dump --format=custom --compress=6 --no-owner --no-privileges --no-tablespaces \
  --no-password --file="$work/database.dump" "service=$PGSERVICE"
pg_restore --list "$work/database.dump" >/dev/null
gpg --batch --no-tty --trust-model always --recipient "$BACKUP_RECIPIENT_FINGERPRINT" \
  --encrypt --output "$work/database.dump.gpg" "$work/database.dump"
# Remove plaintext promptly. The private recovery key is never needed on Oracle.
rm -f -- "$work/database.dump"
rclone --config "$BACKUP_RCLONE_CONFIG" copyto --immutable --retries 3 \
  "$work/database.dump.gpg" "$object"
# Compare the exact encrypted bytes read back from the independent store.
rclone --config "$BACKUP_RCLONE_CONFIG" cat "$object" | cmp - "$work/database.dump.gpg"
echo "Verified encrypted database backup uploaded: $stamp"
