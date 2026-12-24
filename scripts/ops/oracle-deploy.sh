#!/usr/bin/env bash
# Install as a root-owned, operator-reviewed script; never run from Git.
set -euo pipefail
umask 022
[[ $# == 0 && $(id -u) == 0 ]] || exit 2
base=/opt/tmc-portal/releases
drop=/etc/systemd/system/tmc-portal.service.d/50-release.conf
home=/var/lib/tmc-deploy
repo="$home/repo.git"
remote=git@github.com:AntnyGamer/tmc-portal.git
exec 9>/run/lock/tmc-portal-deploy.lock
flock -n 9 || exit 0
as_deploy(){ runuser -u tmc_deploy -- env -i HOME="$home" PATH=/opt/tmc-node/current/bin:/usr/bin:/bin GIT_SSH_COMMAND="ssh -i $home/.ssh/repo -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$home/.ssh/known_hosts" "$@"; }
main_sha(){ as_deploy git ls-remote --exit-code "$remote" refs/heads/main | cut -f1; }
sha=$(main_sha)
[[ $sha =~ ^[0-9a-f]{40}$ ]] || exit 1
old=$(systemctl show tmc-portal -p WorkingDirectory --value)
[[ $old =~ ^/opt/tmc-portal/releases/[0-9a-f]{40}$ && -f "$old/server.js" && -f "$drop" ]]
dest="$base/$sha"
[[ "$old" != "$dest" ]] || exit 0
# Fail closed unless the exact current main SHA passed the designated push workflow.
if /usr/bin/python3 /opt/tmc-deploy/check-ci.py "$sha"; then :; else
 rc=$?; [[ $rc == 3 ]] && exit 0; exit "$rc"
fi
# Fetch only the current main commit approved by GitHub Actions.
as_deploy git -C "$repo" fetch --quiet --force --no-tags "$remote" +refs/heads/main:refs/heads/main
[[ $(as_deploy git -C "$repo" rev-parse refs/heads/main) == "$sha" ]] || exit 0
stage=''
rollback=''
switched=0
cleanup(){
 rc=$?
 if (( switched )); then
  cp -p "$rollback" "$drop"
  systemctl daemon-reload
  systemctl restart tmc-portal || true
  echo 'Previous release restored' >&2
 fi
 if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
 if [[ -n "$rollback" ]]; then rm -f -- "$rollback"; fi
 exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[[ ! -e "$dest" ]] || { echo 'Existing inactive release needs review' >&2; exit 1; }
stage=$(mktemp -d "$base/stage.XXXXXXXX")
rollback=$(mktemp /run/tmc-release-rollback.XXXXXXXX)
cp -p "$drop" "$rollback"
chown tmc_deploy:tmc_deploy "$stage"
chmod 0700 "$stage"
as_deploy mkdir "$stage/release"
as_deploy git -C "$repo" archive "$sha" | as_deploy tar -xf - -C "$stage/release"
expected_node=$(as_deploy cat "$stage/release/.node-version")
[[ $expected_node =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid release Node version" >&2; exit 1; }
[[ $(as_deploy /opt/tmc-node/current/bin/node --version) == "v$expected_node" ]] || { echo "Installed Node runtime does not match approved release .node-version" >&2; exit 1; }
as_deploy env TMC_RELEASE_COMMIT="$sha" TMC_DEPLOYMENT_BRANCH=main TMC_DEPLOYMENT_PREVIEW=false /opt/tmc-node/current/bin/node /opt/tmc-node/current/bin/npm --prefix "$stage/release" ci --omit=dev --no-audit --no-fund
as_deploy /opt/tmc-node/current/bin/node --check "$stage/release/server.js"
as_deploy bash -n "$stage/release/scripts/ops/backup-postgres.sh"
as_deploy /opt/tmc-node/current/bin/node -e 'const r=require(process.argv[1]);if(r.commit!==process.argv[2])process.exit(1)' "$stage/release/.portal-release.json" "$sha"
[[ $(main_sha) == "$sha" ]] || exit 0
# Recheck CI after the build in case the workflow was rerun or cancelled.
if /usr/bin/python3 /opt/tmc-deploy/check-ci.py "$sha"; then :; else
 rc=$?; [[ $rc == 3 ]] && exit 0; exit "$rc"
fi
# Require a new verified database backup, not a previous success or a skipped start.
backup_marker=/var/lib/tmc-backup-status/last-success
previous_backup=
if [[ -e "$backup_marker" ]]; then previous_backup=$(stat -c '%i:%y' "$backup_marker"); fi
systemctl start tmc-db-backup.service
backup_result=$(systemctl show tmc-db-backup.service -p Result --value)
[[ "$backup_result" == success &&
   -f "$backup_marker" && ! -L "$backup_marker" ]]
new_backup=$(stat -c '%i:%y' "$backup_marker")
[[ -n "$new_backup" && "$new_backup" != "$previous_backup" ]] || {
 echo 'Required database backup did not produce a new marker; release not switched.' >&2; exit 1;
}
[[ $(main_sha) == "$sha" ]] || exit 0
[[ -d "$stage/release" && ! -L "$stage/release" && -f "$stage/release/server.js" ]]
chown -hR root:root "$stage/release"
chmod -R go-w "$stage/release"
chmod 0755 "$stage/release"
mv -T -- "$stage/release" "$dest"
switched=1
printf '[Unit]\nWants=postgresql@18-main.service\nAfter=postgresql@18-main.service\n\n[Service]\nWorkingDirectory=%s\nEnvironment=TMC_RELEASE_COMMIT=%s\n' "$dest" "$sha" > "$drop"
systemctl daemon-reload
systemctl restart tmc-portal
ok=0
for i in $(seq 1 20); do
 if systemctl is-active --quiet tmc-portal && curl -fsS --max-time 3 http://127.0.0.1:3000/health | grep -qx '{"ok":true}'; then ok=1; break; fi
 sleep 1
done
[[ $ok == 1 && $(systemctl show tmc-portal -p WorkingDirectory --value) == "$dest" ]]
curl -fsS --max-time 10 https://portal.themoralcoalition.org/health | grep -qx '{"ok":true}'
switched=0
echo "Deployed and verified $sha"
systemctl start tmc-config-backup.service || echo 'Configuration backup failed; check status.' >&2
