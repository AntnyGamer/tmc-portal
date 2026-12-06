#!/usr/bin/env bash
set -euo pipefail

source_dir="${1:-}"
if [[ -z "$source_dir" || ! -f "$source_dir/reconcile.py" ]]; then
  echo "Usage: sudo bash install.sh /path/to/ops/preview" >&2
  exit 2
fi

node=/opt/tmc-node/node-v26.14.0-linux-arm64/bin/node
[[ -x "$node" ]] || { echo "Expected production Node runtime was not found." >&2; exit 1; }
command -v caddy >/dev/null
command -v systemctl >/dev/null

if ! command -v setfacl >/dev/null; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends acl
fi

getent group tmc-preview-manager >/dev/null || groupadd --system tmc-preview-manager
if ! id -u tmc-preview-manager >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
    --gid tmc-preview-manager tmc-preview-manager
fi

install -d -o root -g root -m 0755 /opt/tmc-preview /opt/tmc-previews
install -d -o root -g root -m 0755 /etc/tmc-preview
install -d -o root -g root -m 0755 /etc/caddy/preview-routes
if [[ ! -e /etc/caddy/preview-routes/00-empty.caddy ]]; then
  printf '# Preview routes are installed by the reconciler.\n' > /etc/caddy/preview-routes/00-empty.caddy
  chown root:caddy /etc/caddy/preview-routes/00-empty.caddy
  chmod 0640 /etc/caddy/preview-routes/00-empty.caddy
fi
install -d -o tmc-preview-manager -g tmc-preview-manager -m 0750 /var/lib/tmc-preview-manager
install -d -o tmc-preview-manager -g tmc-preview-manager -m 0700 /var/lib/tmc-preview-manager/inbox
install -d -o root -g root -m 0700 /var/lib/tmc-preview-manager/pending
install -d -o root -g root -m 0755 /var/lib/tmc-preview-manager/status

api_backup="$(mktemp)"
cleanup_temp_files(){
  if [[ -n "${api_backup:-}" ]]; then rm -f "$api_backup"; fi
  if [[ -n "${caddyfile_backup:-}" ]]; then rm -f "$caddyfile_backup"; fi
}
trap cleanup_temp_files EXIT
if [[ -f /etc/caddy/preview-api.caddy ]]; then
  cp -a /etc/caddy/preview-api.caddy "$api_backup"
else
  rm -f "$api_backup"
fi

install -o root -g root -m 0644 "$source_dir/receiver.js" /opt/tmc-preview/receiver.js
install -o root -g root -m 0644 "$source_dir/reconcile.py" /opt/tmc-preview/reconcile.py
install -o root -g root -m 0644 "$source_dir/update-jwks.py" /opt/tmc-preview/update-jwks.py
install -o root -g root -m 0644 "$source_dir/preview-api.caddy" /etc/caddy/preview-api.caddy
install -o root -g root -m 0644 "$source_dir/preview-receiver.service" /etc/systemd/system/preview-receiver.service
install -o root -g root -m 0644 "$source_dir/preview-reconcile.service" /etc/systemd/system/preview-reconcile.service
install -o root -g root -m 0644 "$source_dir/preview-reconcile.timer" /etc/systemd/system/preview-reconcile.timer
install -o root -g root -m 0644 "$source_dir/preview-jwks-refresh.service" /etc/systemd/system/preview-jwks-refresh.service
install -o root -g root -m 0644 "$source_dir/preview-jwks-refresh.timer" /etc/systemd/system/preview-jwks-refresh.timer
install -o root -g root -m 0644 "$source_dir/tmc-previews.slice" /etc/systemd/system/tmc-previews.slice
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

systemctl daemon-reload
systemd-analyze verify \
  /etc/systemd/system/preview-receiver.service \
  /etc/systemd/system/preview-reconcile.service \
  /etc/systemd/system/preview-reconcile.timer \
  /etc/systemd/system/preview-jwks-refresh.service \
  /etc/systemd/system/preview-jwks-refresh.timer \
  /etc/systemd/system/tmc-previews.slice
python3 /opt/tmc-preview/update-jwks.py
had_import=0
if grep -Fxq 'import /etc/caddy/preview-api.caddy' /etc/caddy/Caddyfile; then
  had_import=1
fi
caddyfile_backup="$(mktemp)"
cp -a /etc/caddy/Caddyfile "$caddyfile_backup"
if [[ "$had_import" -eq 0 ]]; then
  printf '\nimport /etc/caddy/preview-api.caddy\n' >> /etc/caddy/Caddyfile
fi

if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  cp -a "$caddyfile_backup" /etc/caddy/Caddyfile
  if [[ -f "$api_backup" ]]; then cp -a "$api_backup" /etc/caddy/preview-api.caddy; else rm -f /etc/caddy/preview-api.caddy; fi
  rm -f "$caddyfile_backup" "$api_backup"
  exit 1
fi
systemctl enable --now preview-receiver.service preview-reconcile.timer preview-jwks-refresh.timer
systemctl start preview-jwks-refresh.service
if ! systemctl reload caddy.service; then
  systemctl disable --now preview-receiver.service preview-reconcile.timer preview-jwks-refresh.timer || true
  cp -a "$caddyfile_backup" /etc/caddy/Caddyfile
  if [[ -f "$api_backup" ]]; then cp -a "$api_backup" /etc/caddy/preview-api.caddy; else rm -f /etc/caddy/preview-api.caddy; fi
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
  systemctl reload caddy.service || true
  rm -f "$caddyfile_backup" "$api_backup"
  exit 1
fi
rm -f "$caddyfile_backup" "$api_backup"
echo "Preview control plane installed. Wildcard DNS is required before previews can become public."
