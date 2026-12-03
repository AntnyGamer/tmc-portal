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
as_deploy(){ runuser -u tmc_deploy -- env -i HOME="$home" PATH=/opt/tmc-node/node-v26.14.0-linux-arm64/bin:/usr/bin:/bin GIT_SSH_COMMAND="ssh -i $home/.ssh/repo -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$home/.ssh/known_hosts" "$@"; }
main_sha(){ as_deploy git ls-remote --exit-code "$remote" refs/heads/main | cut -f1; }
sha=$(main_sha)
[[ $sha =~ ^[0-9a-f]{40}$ ]] || exit 1
old=$(systemctl show tmc-portal -p WorkingDirectory --value)
[[ $old =~ ^/opt/tmc-portal/releases/[0-9a-f]{40}$ && -f "$old/server.js" && -f "$drop" ]]
dest="$base/$sha"
[[ "$old" != "$dest" ]] || exit 0
# CI must publish a signed manifest for this exact main commit.
if ! as_deploy git ls-remote --exit-code "$remote" refs/heads/oracle-release >/dev/null; then
 echo 'No release approval available'; exit 0
fi
as_deploy git -C "$repo" fetch --quiet --force --no-tags "$remote" +refs/heads/main:refs/heads/main +refs/heads/oracle-release:refs/heads/oracle-release
[[ $(as_deploy git -C "$repo" rev-parse refs/heads/main) == "$sha" ]] || exit 0
proof=$(mktemp -d /run/tmc-release-proof.XXXXXXXX)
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
 rm -rf -- "$proof"
 exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
as_deploy git -C "$repo" show refs/heads/oracle-release:release.sha > "$proof/release.sha"
as_deploy git -C "$repo" show refs/heads/oracle-release:release.sha.sig > "$proof/release.sha.sig"
[[ $(wc -c < "$proof/release.sha") == 41 && $(cat "$proof/release.sha") == "$sha" ]] || { echo 'Main is awaiting CI approval'; exit 0; }
[[ $(wc -c < "$proof/release.sha.sig") -le 8192 ]]
ssh-keygen -Y verify -f /etc/tmc-deploy/allowed-signers -I tmc-oracle-ci -n tmc-oracle-release -s "$proof/release.sha.sig" < "$proof/release.sha"
[[ ! -e "$dest" ]] || { echo 'Existing inactive release needs review' >&2; exit 1; }
stage=$(mktemp -d "$base/.stage.XXXXXXXX")
rollback=$(mktemp /run/tmc-release-rollback.XXXXXXXX)
cp -p "$drop" "$rollback"
chown tmc_deploy:tmc_deploy "$stage"
chmod 0700 "$stage"
as_deploy mkdir "$stage/release"
as_deploy git -C "$repo" archive "$sha" | as_deploy tar -xf - -C "$stage/release"
as_deploy env TMC_RELEASE_COMMIT="$sha" TMC_DEPLOYMENT_BRANCH=main TMC_DEPLOYMENT_PREVIEW=false npm --prefix "$stage/release" ci --omit=dev --no-audit --no-fund
as_deploy node --check "$stage/release/server.js"
as_deploy bash -n "$stage/release/scripts/ops/backup-postgres.sh"
as_deploy node -e 'const r=require(process.argv[1]);if(r.commit!==process.argv[2])process.exit(1)' "$stage/release/.portal-release.json" "$sha"
[[ $(main_sha) == "$sha" ]] || exit 0
systemctl start tmc-db-backup.service
[[ $(systemctl show tmc-db-backup.service -p Result --value) == success ]]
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
