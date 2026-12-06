#!/usr/bin/env bash
set -euo pipefail

source_dir="${1:-}"
[[ -n "$source_dir" && -f "$source_dir/reconcile.py" ]] || {
  echo "Usage: sudo bash install.sh /path/to/ops/preview" >&2
  exit 2
}

node=/opt/tmc-node/node-v26.14.0-linux-arm64/bin/node
[[ -x "$node" ]] || { echo "Expected production Node runtime was not found." >&2; exit 1; }
command -v caddy >/dev/null
command -v systemctl >/dev/null
command -v systemd-analyze >/dev/null

command -v setfacl >/dev/null || { echo "The existing acl utilities are required; no packages were installed." >&2; exit 1; }

for group in tmc-preview-manager tmc-preview-app tmc-preview-db; do
  getent group "$group" >/dev/null || groupadd --system "$group"
done
for user_group in tmc-preview-manager:tmc-preview-manager tmc-preview-app:tmc-preview-app tmc-preview-db:tmc-preview-db; do
  user="${user_group%%:*}"
  group="${user_group#*:}"
  if ! id -u "$user" >/dev/null 2>&1; then
    useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
      --gid "$group" "$user"
  fi
done

install -d -o root -g root -m 0755 /opt/tmc-preview /opt/tmc-preview-runtime
install -d -o root -g root -m 0700 /var/lib/tmc-preview-db
install -d -o root -g root -m 0750 /etc/tmc-preview
install -d -o tmc-preview-manager -g tmc-preview-manager -m 0750 /var/lib/tmc-preview-manager
install -d -o tmc-preview-manager -g tmc-preview-manager -m 0700 /var/lib/tmc-preview-manager/inbox
install -d -o root -g root -m 0700 /var/lib/tmc-preview-manager/pending
install -d -o tmc-preview-manager -g tmc-preview-manager -m 0750 /var/lib/tmc-preview-manager/status

backup_dir="$(mktemp -d)"
for file in /etc/caddy/Caddyfile /etc/caddy/preview-api.caddy /etc/caddy/preview-site.caddy; do
  name="${file##*/}"
  if [[ -e "$file" ]]; then
    cp -a "$file" "$backup_dir/$name"
  else
    : > "$backup_dir/missing-$name"
  fi
done
restore_caddy() {
  for file in /etc/caddy/Caddyfile /etc/caddy/preview-api.caddy /etc/caddy/preview-site.caddy; do
    name="${file##*/}"
    if [[ -e "$backup_dir/missing-$name" ]]; then
      rm -f "$file"
    else
      cp -a "$backup_dir/$name" "$file"
    fi
  done
}
caddy_changed=0
completed=0
cleanup() {
  if (( caddy_changed && ! completed )); then restore_caddy; fi
  rm -rf "$backup_dir"
}
trap cleanup EXIT

install -o root -g root -m 0644 "$source_dir/receiver.js" /opt/tmc-preview/receiver.js
install -o root -g root -m 0644 "$source_dir/reconcile.py" /opt/tmc-preview/reconcile.py
install -o root -g root -m 0644 "$source_dir/update-jwks.py" /opt/tmc-preview/update-jwks.py
install -o root -g root -m 0644 "$source_dir/preview-receiver.service" /etc/systemd/system/preview-receiver.service
install -o root -g root -m 0644 "$source_dir/preview-reconcile.service" /etc/systemd/system/preview-reconcile.service
install -o root -g root -m 0644 "$source_dir/preview-reconcile.timer" /etc/systemd/system/preview-reconcile.timer
install -o root -g root -m 0644 "$source_dir/preview-jwks-refresh.service" /etc/systemd/system/preview-jwks-refresh.service
install -o root -g root -m 0644 "$source_dir/preview-jwks-refresh.timer" /etc/systemd/system/preview-jwks-refresh.timer
install -o root -g root -m 0644 "$source_dir/preview-app.service" /etc/systemd/system/preview-app.service
install -o root -g root -m 0644 "$source_dir/preview-db.service" /etc/systemd/system/preview-db.service
install -o root -g root -m 0644 "$source_dir/tmc-preview.slice" /etc/systemd/system/tmc-preview.slice

"$node" --check /opt/tmc-preview/receiver.js
python3 -m py_compile /opt/tmc-preview/reconcile.py /opt/tmc-preview/update-jwks.py

public_ip="$(getent ahostsv4 portal-origin.themoralcoalition.org | awk 'NR==1 {print $1}')"
[[ -n "$public_ip" ]] || { echo "portal-origin.themoralcoalition.org does not resolve to IPv4." >&2; exit 1; }
printf '%s\n' "$public_ip" > /etc/tmc-preview/public-ip
chmod 0644 /etc/tmc-preview/public-ip

if [[ ! -s /etc/tmc-preview/basic-auth-hash ]]; then
  password_file=/root/tmc-preview-auth.txt
  if [[ ! -s "$password_file" ]]; then
    python3 -c 'import secrets,string; print("".join(secrets.choice(string.ascii_letters+string.digits) for _ in range(32)))' > "$password_file"
    chmod 0600 "$password_file"
  fi
  password="$(cat "$password_file")"
  caddy hash-password --plaintext "$password" > /etc/tmc-preview/basic-auth-hash
  chmod 0600 /etc/tmc-preview/basic-auth-hash
  echo "Preview HTTP Basic Auth password: $password"
fi

auth_hash="$(cat /etc/tmc-preview/basic-auth-hash)"
[[ "$auth_hash" == '$2a$'* || "$auth_hash" == '$2b$'* || "$auth_hash" == '$2y$'* ]] || {
  echo "The saved preview Basic Auth hash is not a bcrypt hash." >&2
  exit 1
}
sed "s|__TMC_PREVIEW_PASSWORD_HASH__|$auth_hash|" "$source_dir/preview-site.caddy" \
  > "$backup_dir/preview-site.caddy.new"

systemctl daemon-reload
systemd-analyze verify \
  /etc/systemd/system/preview-receiver.service \
  /etc/systemd/system/preview-reconcile.service \
  /etc/systemd/system/preview-reconcile.timer \
  /etc/systemd/system/preview-jwks-refresh.service \
  /etc/systemd/system/preview-jwks-refresh.timer \
  /etc/systemd/system/preview-app.service \
  /etc/systemd/system/preview-db.service \
  /etc/systemd/system/tmc-preview.slice
python3 /opt/tmc-preview/update-jwks.py

caddy_changed=1
install -o root -g caddy -m 0640 "$source_dir/preview-api.caddy" /etc/caddy/preview-api.caddy
install -o root -g caddy -m 0640 "$backup_dir/preview-site.caddy.new" /etc/caddy/preview-site.caddy
if ! grep -Fxq 'import /etc/caddy/preview-api.caddy' /etc/caddy/Caddyfile; then
  printf '\nimport /etc/caddy/preview-api.caddy\n' >> /etc/caddy/Caddyfile
fi
if ! grep -Fxq 'import /etc/caddy/preview-site.caddy' /etc/caddy/Caddyfile; then
  printf 'import /etc/caddy/preview-site.caddy\n' >> /etc/caddy/Caddyfile
fi
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  restore_caddy
  exit 1
fi
systemctl enable --now preview-receiver.service preview-reconcile.timer preview-jwks-refresh.timer
systemctl start preview-jwks-refresh.service
if ! systemctl reload caddy.service; then
  restore_caddy
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
  systemctl reload caddy.service || true
  exit 1
fi
completed=1

echo "Single-host preview controller installed for https://preview.themoralcoalition.org."
