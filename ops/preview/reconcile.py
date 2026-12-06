#!/usr/bin/env python3
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

STATE = Path('/var/lib/tmc-preview-manager')
INBOX = STATE / 'inbox'
PENDING = STATE / 'pending'
STATUSES = STATE / 'status'
ROOT = Path('/opt/tmc-previews')
CONFIG = Path('/etc/tmc-preview')
ROUTES = Path('/etc/caddy/preview-routes')
BASE_DOMAIN = 'preview.themoralcoalition.org'
NODE = '/opt/tmc-node/node-v26.14.0-linux-arm64/bin/node'
PG_BIN = '/usr/lib/postgresql/18/bin'
MAX_ARCHIVE = 100 * 1024 * 1024
MAX_EXTRACTED = 400 * 1024 * 1024
MAX_ENTRIES = 100_000
MAX_PREVIEWS = 4
ALLOWED_ROOTS = {'server.js', 'package.json', 'content', 'public', 'src', 'scripts', 'video-worker', 'node_modules'}
JOB_RE = re.compile(r'^pr([1-9]\d{0,7})-run([1-9]\d{0,19})-attempt([1-9]\d{0,5})$')
SHA_RE = re.compile(r'^[a-f0-9]{40}(?:[a-f0-9]{24})?$', re.I)


def command(args, check=True):
    return subprocess.run(args, check=check, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, separators=(',', ':'))
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temp_name, 0o644)
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def snapshot_file(path):
    try:
        info = path.stat()
        return path.read_bytes(), stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid
    except FileNotFoundError:
        return None


def restore_file(path, snapshot):
    if snapshot is None:
        path.unlink(missing_ok=True)
        return
    content, mode, uid, gid = snapshot
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temp_name, mode)
        os.chown(temp_name, uid, gid)
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def read_status(pr):
    try:
        return json.loads((STATUSES / f'{pr}.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}


def write_status(pr, manifest, state, detail=None):
    value = {
        'state': state,
        'pull_request': pr,
        'run_id': manifest['run_id'],
        'run_attempt': manifest['run_attempt'],
        'sha': manifest['sha'],
        'url': f'https://pr-{pr}.{BASE_DOMAIN}',
    }
    if detail:
        value['detail'] = detail
    atomic_json(STATUSES / f'{pr}.json', value)


def run_key(manifest):
    return (manifest['run_id'], manifest['run_attempt'])


def valid_manifest(path):
    match = JOB_RE.fullmatch(path.name.removesuffix('.ready'))
    if not match:
        raise ValueError('invalid_job_name')
    info = path.lstat()
    if not path.is_file() or path.is_symlink() or info.st_size > 4096:
        raise ValueError('invalid_manifest_file')
    manifest = json.loads(path.read_text(encoding='utf-8'))
    pr, run_id, attempt = map(int, match.groups())
    if (manifest.get('pr'), manifest.get('run_id'), manifest.get('run_attempt')) != (pr, run_id, attempt):
        raise ValueError('manifest_identity_mismatch')
    if manifest.get('operation') not in ('deploy', 'delete') or not SHA_RE.fullmatch(str(manifest.get('sha', ''))):
        raise ValueError('invalid_manifest')
    if manifest.get('operation') == 'deploy' and manifest.get('bundle') != f'{path.name.removesuffix(".ready")}.tar.gz':
        raise ValueError('invalid_bundle_name')
    return manifest


def safe_extract(archive, destination):
    archive = Path(archive)
    size = archive.lstat().st_size
    if not archive.is_file() or archive.is_symlink() or not 1 <= size <= MAX_ARCHIVE:
        raise ValueError('invalid_archive')
    destination.mkdir(parents=True, mode=0o700, exist_ok=False)
    total = 0
    with tarfile.open(archive, mode='r:gz') as bundle:
        members = bundle.getmembers()
        if len(members) > MAX_ENTRIES:
            raise ValueError('too_many_files')
        seen = set()
        for member in members:
            name = member.name
            item = PurePosixPath(name)
            if (not name or name.startswith('/') or '\\' in name or '\x00' in name or
                not item.parts or any(part in ('', '.', '..') for part in item.parts) or
                item.parts[0] not in ALLOWED_ROOTS):
                raise ValueError('unsafe_archive_path')
            if not (member.isdir() or member.isfile()) or name in seen:
                raise ValueError('unsafe_archive_entry')
            seen.add(name)
            if member.isfile():
                total += member.size
                if member.size < 0 or total > MAX_EXTRACTED:
                    raise ValueError('archive_expanded_size_limit')
        required = {'server.js', 'package.json', 'scripts/seed-preview.js'}
        if not required.issubset(seen):
            raise ValueError('incomplete_preview_bundle')
        root = destination.resolve()
        for member in members:
            target = destination.joinpath(*PurePosixPath(member.name).parts)
            if os.path.commonpath((root, target.resolve())) != str(root):
                raise ValueError('unsafe_archive_path')
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o750)
                continue
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
            source = bundle.extractfile(member)
            if source is None:
                raise ValueError('invalid_archive_file')
            written = 0
            with source, target.open('xb') as output:
                while True:
                    chunk = source.read(1024 * 1024)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > member.size:
                        raise ValueError('archive_file_size_mismatch')
                    output.write(chunk)
            if written != member.size:
                raise ValueError('archive_file_size_mismatch')
            target.chmod(0o640)
    return total


def dns_ready(pr):
    host = f'pr-{pr}.{BASE_DOMAIN}'
    try:
        expected = Path(CONFIG / 'public-ip').read_text(encoding='ascii').strip()
        addresses = {result[4][0] for result in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)}
        return bool(expected and expected in addresses)
    except (OSError, UnicodeError):
        return False


def make_users(pr):
    import grp
    import pwd

    app_group = f'tmc-preview-app-{pr}'
    db_group = f'tmc-preview-db-{pr}'
    app_user = app_group
    db_user = db_group
    for name in (app_group, db_group):
        try:
            grp.getgrnam(name)
        except KeyError:
            command(['/usr/sbin/groupadd', '--system', name])
    for name, group in ((app_user, app_group), (db_user, db_group)):
        try:
            pwd.getpwnam(name)
        except KeyError:
            command(['/usr/sbin/useradd', '--system', '--no-create-home', '--home-dir', '/nonexistent',
                     '--shell', '/usr/sbin/nologin', '--gid', group, name])
    return app_user, app_group, db_user, db_group


def service_paths(pr):
    app_dir = ROOT / f'pr-{pr}' / 'app'
    db_dir = Path(f'/var/lib/tmc-preview-db-{pr}')
    db_runtime = Path(f'/run/tmc-preview-db-{pr}')
    app_runtime = Path(f'/run/tmc-preview-app-{pr}')
    return app_dir, db_dir, db_runtime, app_runtime


def install_units(pr, sha, app_user, app_group, db_user, db_group):
    import grp
    import pwd

    app_dir, db_dir, db_runtime, app_runtime = service_paths(pr)
    app_uid = pwd.getpwnam(app_user).pw_uid
    db_uid = pwd.getpwnam(db_user).pw_uid
    db_gid = grp.getgrnam(db_group).gr_gid
    env_file = CONFIG / f'pr-{pr}.env'
    env = '\n'.join((
        'NODE_ENV=production',
        f'TMC_DEPLOYMENT_BRANCH=pr-{pr}',
        'TMC_DEPLOYMENT_PREVIEW=true',
        f'TMC_RELEASE_COMMIT={sha}',
        f'TMC_PREVIEW_PULL_REQUEST={pr}',
        f'TMC_PREVIEW_SOCKET={app_runtime}/http.sock',
        f'DATABASE_URL=postgresql://tmc_preview@localhost/tmc_preview?host=%2F{db_runtime.as_posix().lstrip("/")}',
        f'SESSION_KEY={os.urandom(32).hex()}',
        f'PUBLIC_BASE_URL=https://pr-{pr}.{BASE_DOMAIN}',
        'TMC_PUBLIC_CALENDAR=false',
        'NODE_OPTIONS=--max-old-space-size=256',
        '',
    ))
    env_file.write_text(env, encoding='ascii')
    os.chmod(env_file, 0o600)

    db_unit = f'''[Unit]
Description=TMC preview database for PR {pr}
After=local-fs.target

[Service]
Type=simple
User={db_user}
Group={db_group}
Slice=tmc-previews.slice
RuntimeDirectory=tmc-preview-db-{pr}
RuntimeDirectoryMode=0770
RuntimeDirectoryPreserve=restart
TemporaryFileSystem={db_dir}:rw,size=192M,mode=0700,uid={db_uid},gid={db_gid}
ExecStartPre={PG_BIN}/initdb -D {db_dir} --no-sync --username=tmc_preview --auth-local=trust --auth-host=reject
ExecStart={PG_BIN}/postgres -D {db_dir} -c listen_addresses= -c unix_socket_directories={db_runtime} -c unix_socket_group={db_group} -c unix_socket_permissions=0770 -c max_connections=12 -c shared_buffers=16MB -c work_mem=1MB -c maintenance_work_mem=16MB -c temp_file_limit=32MB -c max_wal_size=32MB -c log_min_messages=warning
ExecStartPost=/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do {PG_BIN}/pg_isready -h {db_runtime} -d postgres >/dev/null 2>&1 && {PG_BIN}/createdb -h {db_runtime} -U tmc_preview tmc_preview && exit 0; sleep 1; done; exit 1'
Restart=on-failure
RestartSec=2
TimeoutStartSec=90
TimeoutStopSec=10
MemoryMax=192M
CPUQuota=10%
TasksMax=64
LimitNOFILE=256
NoNewPrivileges=yes
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX
InaccessiblePaths=/etc/tmc-preview /var/lib/tmc-preview-manager /etc/tmc-portal /opt/tmc-portal /home /root
CapabilityBoundingSet=
UMask=0077

[Install]
WantedBy=multi-user.target
'''
    app_unit = f'''[Unit]
Description=TMC preview app for PR {pr}
Requires=tmc-preview-db-{pr}.service
After=tmc-preview-db-{pr}.service
PartOf=tmc-preview-db-{pr}.service

[Service]
Type=simple
User={app_user}
Group={app_group}
SupplementaryGroups=tmc-preview-db-{pr}
Slice=tmc-previews.slice
WorkingDirectory={app_dir}
EnvironmentFile={env_file}
RuntimeDirectory=tmc-preview-app-{pr}
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=restart
ExecStartPre={NODE} scripts/seed-preview.js
ExecStart={NODE} server.js
ExecStartPost=/usr/bin/setfacl -m u:caddy:rx {app_runtime}
ExecStartPost=/usr/bin/setfacl -m u:caddy:rw {app_runtime}/http.sock
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
MemoryHigh=320M
MemoryMax=384M
CPUQuota=15%
TasksMax=96
LimitNOFILE=512
NoNewPrivileges=yes
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX
InaccessiblePaths=/etc/caddy /var/lib/caddy /var/log/caddy /etc/tmc-preview /var/lib/tmc-preview-manager /etc/tmc-portal /opt/tmc-portal /opt/tmc-preview /home /root
CapabilityBoundingSet=
UMask=0007

[Install]
WantedBy=multi-user.target
'''
    Path(f'/etc/systemd/system/tmc-preview-db-{pr}.service').write_text(db_unit, encoding='utf-8')
    Path(f'/etc/systemd/system/tmc-preview-{pr}.service').write_text(app_unit, encoding='utf-8')
    db_dir.mkdir(mode=0o755, parents=True, exist_ok=True)
    os.chmod(db_dir, 0o755)
    app_runtime.mkdir(mode=0o700, parents=True, exist_ok=True)
    db_runtime.mkdir(mode=0o770, parents=True, exist_ok=True)
    os.chown(db_runtime, pwd.getpwnam(db_user).pw_uid, db_gid)
    os.chmod(db_runtime, 0o770)


def secure_bundle(app_dir, app_group):
    import grp

    gid = grp.getgrnam(app_group).gr_gid
    for current, dirs, files in os.walk(app_dir, followlinks=False):
        os.chown(current, 0, gid, follow_symlinks=False)
        os.chmod(current, 0o750)
        for name in dirs + files:
            item = Path(current) / name
            info = item.lstat()
            if item.is_symlink() or not (item.is_dir() or item.is_file()):
                raise ValueError('unsafe_extracted_entry')
            os.chown(item, 0, gid, follow_symlinks=False)
            os.chmod(item, 0o750 if item.is_dir() else 0o640)


def service(action, unit):
    result = command(['/usr/bin/systemctl', action, unit], check=False)
    if result.returncode:
        raise RuntimeError(f'systemd_{action}_failed')


def route_text(pr):
    auth_hash = (CONFIG / 'basic-auth-hash').read_text(encoding='ascii').strip()
    if not re.fullmatch(r'\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}', auth_hash):
        raise ValueError('invalid_basic_auth_hash')
    return f'''pr-{pr}.{BASE_DOMAIN} {{
\theader {{
\t\tStrict-Transport-Security "max-age=31536000"
\t\tX-Robots-Tag "noindex, nofollow, noarchive, nosnippet, noimageindex"
\t\tX-Content-Type-Options "nosniff"
\t}}
\tbasicauth {{
\t\tpreview {auth_hash}
\t}}
\treverse_proxy unix//run/tmc-preview-app-{pr}/http.sock {{
\t\theader_up -Authorization
\t}}
}}
'''


def caddy_reload():
    command(['/usr/bin/caddy', 'validate', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'])
    service('reload', 'caddy.service')


def probe_preview(pr):
    host = f'pr-{pr}.{BASE_DOMAIN}'
    socket_path = f'/run/tmc-preview-app-{pr}/http.sock'
    local = command(['/usr/bin/curl', '--silent', '--show-error', '--fail', '--max-time', '8',
                     '--unix-socket', socket_path, 'http://localhost/'], check=False)
    if local.returncode:
        raise RuntimeError('preview_app_health_failed')
    for _ in range(24):
        result = command(['/usr/bin/curl', '--silent', '--output', '/dev/null', '--max-time', '10',
                          '--write-out', '%{http_code}', f'https://{host}/'], check=False)
        if result.returncode == 0 and result.stdout.strip() == '401':
            return
        import time
        time.sleep(5)
    raise RuntimeError('preview_https_health_failed')


def active_route_count():
    return len(list(ROUTES.glob('pr-*.caddy')))


def discard_job(path, manifest):
    path.unlink(missing_ok=True)
    if manifest.get('bundle'):
        (path.parent / manifest['bundle']).unlink(missing_ok=True)


def apply_delete(manifest, ready_path):
    pr = manifest['pr']
    app_unit = f'tmc-preview-{pr}.service'
    db_unit = f'tmc-preview-db-{pr}.service'
    command(['/usr/bin/systemctl', 'disable', '--now', app_unit], check=False)
    command(['/usr/bin/systemctl', 'disable', '--now', db_unit], check=False)
    if command(['/usr/bin/systemctl', 'is-active', '--quiet', app_unit], check=False).returncode == 0:
        raise RuntimeError('preview_app_did_not_stop')
    if command(['/usr/bin/systemctl', 'is-active', '--quiet', db_unit], check=False).returncode == 0:
        raise RuntimeError('preview_database_did_not_stop')
    route = ROUTES / f'pr-{pr}.caddy'
    route.unlink(missing_ok=True)
    for path in (
        Path(f'/etc/systemd/system/{app_unit}'),
        Path(f'/etc/systemd/system/{db_unit}'),
        CONFIG / f'pr-{pr}.env',
        Path(f'/var/lib/tmc-preview-db-{pr}'),
        Path(f'/run/tmc-preview-app-{pr}'),
        Path(f'/run/tmc-preview-db-{pr}'),
        ROOT / f'pr-{pr}',
    ):
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)
    for name in (f'tmc-preview-app-{pr}', f'tmc-preview-db-{pr}'):
        command(['/usr/sbin/userdel', name], check=False)
        command(['/usr/sbin/groupdel', name], check=False)
    for pending in PENDING.glob(f'pr{pr}-run*-attempt*.ready'):
        try:
            item = valid_manifest(pending)
            discard_job(pending, item)
        except Exception:
            pending.unlink(missing_ok=True)
    command(['/usr/bin/systemctl', 'daemon-reload'])
    caddy_reload()
    write_status(pr, manifest, 'removed')


def activate_bundle(manifest, bundle_path):
    import grp

    pr = manifest['pr']
    if not dns_ready(pr):
        return 'waiting_dns'
    route_path = ROUTES / f'pr-{pr}.caddy'
    if not route_path.exists() and active_route_count() >= MAX_PREVIEWS:
        return 'capacity'
    app_user, app_group, db_user, db_group = make_users(pr)
    pr_root = ROOT / f'pr-{pr}'
    pr_root.mkdir(parents=True, mode=0o711, exist_ok=True)
    os.chmod(pr_root, 0o711)
    app_dir, _, _, _ = service_paths(pr)
    staging = pr_root / f'.staging-{manifest["run_id"]}-{manifest["run_attempt"]}'
    if staging.exists():
        shutil.rmtree(staging)
    try:
        safe_extract(bundle_path, staging)
        secure_bundle(staging, app_group)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    backup = pr_root / '.previous'
    if backup.exists():
        shutil.rmtree(backup)
    app_unit_path = Path(f'/etc/systemd/system/tmc-preview-{pr}.service')
    db_unit_path = Path(f'/etc/systemd/system/tmc-preview-db-{pr}.service')
    env_path = CONFIG / f'pr-{pr}.env'
    snapshots = {path: snapshot_file(path) for path in (app_unit_path, db_unit_path, env_path, route_path)}
    had_preview = app_dir.is_dir() and snapshots[app_unit_path] is not None and snapshots[db_unit_path] is not None
    try:
        command(['/usr/bin/systemctl', 'stop', f'tmc-preview-{pr}.service'], check=False)
        if app_dir.exists():
            os.replace(app_dir, backup)
        os.replace(staging, app_dir)
        install_units(pr, manifest['sha'], app_user, app_group, db_user, db_group)
        command(['/usr/bin/systemctl', 'daemon-reload'])
        service('enable', f'tmc-preview-db-{pr}.service')
        service('enable', f'tmc-preview-{pr}.service')
        service('restart', f'tmc-preview-db-{pr}.service')
        service('restart', f'tmc-preview-{pr}.service')
        route_path.write_text(route_text(pr), encoding='utf-8')
        os.chmod(route_path, 0o640)
        os.chown(route_path, 0, grp.getgrnam('caddy').gr_gid)
        caddy_reload()
        probe_preview(pr)
    except Exception:
        try:
            command(['/usr/bin/systemctl', 'stop', f'tmc-preview-{pr}.service'], check=False)
            command(['/usr/bin/systemctl', 'stop', f'tmc-preview-db-{pr}.service'], check=False)
            if not had_preview:
                command(['/usr/bin/systemctl', 'disable', '--now',
                         f'tmc-preview-{pr}.service', f'tmc-preview-db-{pr}.service'], check=False)
            for path, snapshot in snapshots.items():
                restore_file(path, snapshot)
            if app_dir.exists():
                shutil.rmtree(app_dir)
            if backup.exists():
                os.replace(backup, app_dir)
            command(['/usr/bin/systemctl', 'daemon-reload'])
            if had_preview:
                service('restart', f'tmc-preview-db-{pr}.service')
                service('restart', f'tmc-preview-{pr}.service')
            else:
                for path in (env_path, Path(f'/var/lib/tmc-preview-db-{pr}'),
                             Path(f'/run/tmc-preview-app-{pr}'), Path(f'/run/tmc-preview-db-{pr}')):
                    if path.is_dir() and not path.is_symlink():
                        shutil.rmtree(path)
                    else:
                        path.unlink(missing_ok=True)
                for name in (f'tmc-preview-app-{pr}', f'tmc-preview-db-{pr}'):
                    command(['/usr/sbin/userdel', name], check=False)
                    command(['/usr/sbin/groupdel', name], check=False)
            caddy_reload()
        except Exception as rollback_error:
            print(f'Preview rollback failed: {type(rollback_error).__name__}', flush=True)
            raise RuntimeError('preview_rollback_failed') from rollback_error
        raise
    if backup.exists():
        shutil.rmtree(backup)
    return 'deployed'


def process_manifest(path):
    manifest = valid_manifest(path)
    pr = manifest['pr']
    current = read_status(pr)
    if run_key(manifest) <= (int(current.get('run_id', 0)), int(current.get('run_attempt', 0))):
        discard_job(path, manifest)
        return
    if manifest['operation'] == 'delete':
        apply_delete(manifest, path)
        discard_job(path, manifest)
        return
    bundle_path = path.parent / manifest['bundle']
    status = activate_bundle(manifest, bundle_path)
    if status == 'waiting_dns':
        PENDING.mkdir(parents=True, exist_ok=True, mode=0o700)
        pending_count = len(list(PENDING.glob('pr*-run*-attempt*.ready')))
        pending_bytes = sum(item.stat().st_size for item in PENDING.glob('*.tar.gz') if item.is_file())
        if pending_count >= MAX_PREVIEWS or pending_bytes + bundle_path.stat().st_size > MAX_PREVIEWS * MAX_ARCHIVE:
            write_status(pr, manifest, 'capacity', f'At most {MAX_PREVIEWS} previews can wait for DNS configuration.')
            discard_job(path, manifest)
            return
        pending_ready = PENDING / path.name
        os.replace(bundle_path, PENDING / manifest['bundle'])
        os.replace(path, pending_ready)
        write_status(pr, manifest, status, 'Add a wildcard A record for *.preview.themoralcoalition.org to the portal server IP.')
        return
    if status == 'capacity':
        write_status(pr, manifest, status, f'At most {MAX_PREVIEWS} previews are active to protect the production portal.')
        discard_job(path, manifest)
        return
    write_status(pr, manifest, status)
    discard_job(path, manifest)


def process_pending():
    if not PENDING.exists():
        return
    paths = sorted(PENDING.glob('pr*-run*-attempt*.ready'), key=lambda item: tuple(map(int, JOB_RE.fullmatch(item.name.removesuffix('.ready')).groups())))
    for path in paths:
        try:
            manifest = valid_manifest(path)
            current = read_status(manifest['pr'])
            current_key = (int(current.get('run_id', 0)), int(current.get('run_attempt', 0)))
            if run_key(manifest) < current_key or (
                run_key(manifest) == current_key and current.get('state') != 'waiting_dns'
            ):
                discard_job(path, manifest)
                continue
            status = activate_bundle(manifest, path.parent / manifest['bundle'])
            if status == 'waiting_dns':
                write_status(manifest['pr'], manifest, status, 'Add a wildcard A record for *.preview.themoralcoalition.org to the portal server IP.')
            elif status == 'capacity':
                write_status(manifest['pr'], manifest, status, f'At most {MAX_PREVIEWS} previews are active to protect the production portal.')
            else:
                write_status(manifest['pr'], manifest, status)
                discard_job(path, manifest)
        except Exception as error:
            try:
                manifest = valid_manifest(path)
                write_status(manifest['pr'], manifest, 'failed', 'Preview deployment failed; inspect the server service logs.')
            except Exception:
                pass
            print(f'Pending preview job failed: {type(error).__name__}', flush=True)


def main():
    for directory in (INBOX, PENDING, STATUSES, ROOT, CONFIG, ROUTES):
        directory.mkdir(parents=True, exist_ok=True)
    for path in sorted(INBOX.glob('pr*-run*-attempt*.ready')):
        try:
            process_manifest(path)
        except Exception as error:
            print(f'Preview reconciliation failed for {path.name}: {type(error).__name__}', flush=True)
            try:
                manifest = valid_manifest(path)
                write_status(manifest['pr'], manifest, 'failed', 'Preview deployment failed; inspect the server service logs.')
            except Exception:
                pass
    process_pending()


if __name__ == '__main__':
    main()
