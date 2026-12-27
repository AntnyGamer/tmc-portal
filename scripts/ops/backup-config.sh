#!/usr/bin/env bash
# Explicit allowlist only; no plaintext archive or recovery private key leaves the host.
set -euo pipefail
umask 077
: "${RUNTIME_DIRECTORY:?}" "${STATE_DIRECTORY:?}"
recipient=$(cat /etc/tmc-backup/recipient)
[[ $recipient =~ ^[A-Fa-f0-9]{40}$ ]] || exit 1
work=$(mktemp -d "$RUNTIME_DIRECTORY/config.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export GNUPGHOME="$work/gnupg"
mkdir -m 0700 "$GNUPGHOME"
gpg --batch --no-tty --import /etc/tmc-backup/recovery-public.asc >/dev/null 2>&1
actual=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr" {print $10; exit}')
[[ "$actual" == "$recipient" ]] || { echo "Recovery key mismatch"; exit 1; }
files=(
 etc/tmc-portal/portal-config.json
 etc/tmc-backup/backup.env etc/tmc-backup/database etc/tmc-backup/recipient
 etc/tmc-backup/drive-auth.json etc/tmc-backup/recovery-public.asc
 etc/caddy/Caddyfile
 etc/systemd/system/tmc-portal.service
 etc/systemd/system/tmc-portal.service.d/50-release.conf
 etc/systemd/system/tmc-portal.service.d/owner-controls.conf
 etc/systemd/system/tmc-db-backup.service etc/systemd/system/tmc-db-backup.timer
 etc/systemd/system/tmc-config-backup.service etc/systemd/system/tmc-config-backup.timer
 opt/tmc-portal/load-portal-config.mjs
 opt/tmc-backup/backup-postgres.sh opt/tmc-backup/backup-drive.cjs opt/tmc-backup/backup-config.sh
)
# Optional deployment and integration configuration; exclude private deploy keys.
for f in \
 etc/systemd/system/tmc-portal-deploy.service etc/systemd/system/tmc-portal-deploy.timer \
 etc/systemd/system/tmc-db-backup.service.d/60-backup-retry.conf \
 etc/systemd/system/tmc-config-backup.service.d/60-backup-retry.conf \
 etc/systemd/system/tmc-portal.service.d/60-website.conf \
 etc/systemd/system/tmc-portal.service.d/70-discord.conf \
 etc/tmc-portal/website-integration.env etc/tmc-portal/discord.env \
 etc/tmc-portal/whatsapp.env \
 opt/tmc-deploy/deploy.sh opt/tmc-deploy/check-ci.py; do
 if [[ -e "/$f" || -L "/$f" ]]; then files+=("$f"); fi
done
for f in "${files[@]}"; do [[ -f "/$f" && ! -L "/$f" ]] || { echo "Required recovery file missing: $f"; exit 1; }; done
tar --no-recursion -C / -czf - -- "${files[@]}" |
 gpg --batch --no-tty --trust-model always --recipient "$recipient" --encrypt --output "$work/config.tar.gz.gpg"
/opt/tmc-node/current/bin/node /opt/tmc-backup/backup-drive.cjs "$work/config.tar.gz.gpg" tmc_portal_config
marker=$(mktemp "$STATE_DIRECTORY/.last-success.XXXXXXXX")
trap 'rm -f -- "$marker"; rm -rf -- "$work"' EXIT
date -u +%Y-%m-%dT%H:%M:%SZ > "$marker"
chmod 0644 "$marker"
mv -f -- "$marker" "$STATE_DIRECTORY/last-success"
