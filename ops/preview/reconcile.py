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
import time
from pathlib import Path, PurePosixPath

STATE = Path('/var/lib/tmc-preview-manager')
INBOX = STATE / 'inbox'
PENDING = STATE / 'pending'
STATUSES = STATE / 'status'
ROOT = Path('/opt/tmc-preview-runtime')
APP = ROOT / 'app'
CONFIG = Path('/etc/tmc-preview')
ENV_FILE = CONFIG / 'preview.env'
PUBLIC_IP = CONFIG / 'public-ip'
BASE_URL = 'https://preview.themoralcoalition.org'
PREVIEW_HOST = 'preview.themoralcoalition.org'
NODE = '/opt/tmc-node/node-v26.15.0-linux-arm64/bin/node'
PG_BIN = '/usr/lib/postgresql/18/bin'
MAX_ARCHIVE = 100 * 1024 * 1024
MAX_EXTRACTED = 400 * 1024 * 1024
MAX_ENTRIES = 100_000
ALLOWED_ROOTS = {'server.js', 'package.json', 'content', 'public', 'src', 'scripts', 'video-worker', 'node_modules'}
JOB_RE = re.compile(r'^run([1-9]\d{0,15})-attempt([1-9]\d{0,5})$')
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


def read_status():
    try:
        return json.loads((STATUSES / 'latest.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}


def run_key(value):
    return int(value.get('run_id', 0)), int(value.get('run_attempt', 0))


def write_status(manifest, state, detail=None):
    current = read_status()
    if run_key(current) > run_key(manifest):
        return
    value = {
        'state': state,
        'run_id': manifest['run_id'],
        'run_attempt': manifest['run_attempt'],
        'url': BASE_URL,
    }
    if isinstance(manifest.get('pr'), int):
        value['pull_request'] = manifest['pr']
        value['sha'] = manifest['sha']
    if detail:
        value['detail'] = detail
    atomic_json(STATUSES / 'latest.json', value)


def valid_manifest(path):
    match = JOB_RE.fullmatch(path.name.removesuffix('.ready'))
    if not match:
        raise ValueError('invalid_job_name')
    info = path.lstat()
    if not path.is_file() or path.is_symlink() or info.st_size > 4096:
        raise ValueError('invalid_manifest_file')
    manifest = json.loads(path.read_text(encoding='utf-8'))
    run_id, attempt = map(int, match.groups())
    if (manifest.get('run_id'), manifest.get('run_attempt')) != (run_id, attempt):
        raise ValueError('manifest_identity_mismatch')
    if manifest.get('job_id') != f'run{run_id}-attempt{attempt}':
        raise ValueError('manifest_identity_mismatch')
    pr = manifest.get('pr')
    if (not isinstance(pr, int) or isinstance(pr, bool) or not 1 <= pr <= 10_000_000 or
            not SHA_RE.fullmatch(str(manifest.get('sha', ''))) or
            manifest.get('bundle') != f'{match[0]}.tar.gz'):
        raise ValueError('invalid_manifest')
    return manifest


def safe_extract(archive, destination):
    archive = Path(archive)
    info = archive.lstat()
    if not archive.is_file() or archive.is_symlink() or not 1 <= info.st_size <= MAX_ARCHIVE:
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
        if not {'server.js', 'package.json', 'scripts/seed-preview.js'}.issubset(seen):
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


def dns_ready():
    try:
        expected = PUBLIC_IP.read_text(encoding='ascii').strip()
        addresses = {result[4][0] for result in socket.getaddrinfo(PREVIEW_HOST, 443, socket.AF_INET, socket.SOCK_STREAM)}
        return bool(expected and expected in addresses)
    except (OSError, UnicodeError):
        return False


def make_users():
    app_user = app_group = 'tmc-preview-app'
    db_user = db_group = 'tmc-preview-db'
    import grp
    import pwd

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


def secure_bundle(app_dir):
    import grp

    gid = grp.getgrnam('tmc-preview-app').gr_gid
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


def service(action, unit, check=True):
    result = command(['/usr/bin/systemctl', action, unit], check=False)
    if check and result.returncode:
        raise RuntimeError(f'systemd_{action}_failed')


def write_environment(manifest):
    env = '\n'.join((
        'NODE_ENV=production',
        'TMC_DEPLOYMENT_BRANCH=preview',
        'TMC_DEPLOYMENT_PREVIEW=true',
        f'TMC_RELEASE_COMMIT={manifest["sha"]}',
        f'TMC_PREVIEW_PULL_REQUEST={manifest["pr"]}',
        'TMC_PREVIEW_SOCKET=/run/tmc-preview-app/http.sock',
        'DATABASE_URL=postgresql://tmc_preview@localhost/tmc_preview?host=%2Frun%2Ftmc-preview-db',
        f'SESSION_KEY={os.urandom(32).hex()}',
        f'PUBLIC_BASE_URL={BASE_URL}',
        'TMC_PUBLIC_CALENDAR=false',
        'NODE_OPTIONS=--max-old-space-size=256',
        '',
    ))
    ENV_FILE.write_text(env, encoding='ascii')
    os.chmod(ENV_FILE, 0o600)


def probe_preview():
    local = command(['/usr/bin/curl', '--silent', '--show-error', '--fail', '--max-time', '8',
                     '--unix-socket', '/run/tmc-preview-app/http.sock', 'http://localhost/'], check=False)
    if local.returncode:
        raise RuntimeError('preview_app_health_failed')
    for _ in range(24):
        result = command(['/usr/bin/curl', '--silent', '--output', '/dev/null', '--max-time', '10',
                          '--write-out', '%{http_code}', BASE_URL], check=False)
        if result.returncode == 0 and result.stdout.strip() == '200':
            return
        time.sleep(5)
    raise RuntimeError('preview_https_health_failed')


def discard_job(path, manifest):
    path.unlink(missing_ok=True)
    if manifest.get('bundle'):
        (path.parent / manifest['bundle']).unlink(missing_ok=True)


def activate_bundle(manifest, bundle_path):
    if not dns_ready():
        return 'waiting_dns'
    make_users()
    ROOT.mkdir(parents=True, exist_ok=True)
    staging = ROOT / f'.staging-{manifest["run_id"]}-{manifest["run_attempt"]}'
    backup = ROOT / '.previous'
    if staging.exists():
        shutil.rmtree(staging)
    try:
        safe_extract(bundle_path, staging)
        secure_bundle(staging)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    CONFIG.mkdir(parents=True, exist_ok=True)
    env_snapshot = ENV_FILE.read_bytes() if ENV_FILE.exists() else None
    had_preview = APP.is_dir()
    app_stopped = False
    db_stopped = False
    app_moved = False
    app_installed = False
    try:
        service('stop', 'preview-app.service')
        app_stopped = True
        service('stop', 'preview-db.service')
        db_stopped = True
        if backup.exists():
            shutil.rmtree(backup)
        if APP.exists():
            os.replace(APP, backup)
            app_moved = True
        os.replace(staging, APP)
        app_installed = True
        write_environment(manifest)
        service('enable', 'preview-db.service')
        service('enable', 'preview-app.service')
        service('restart', 'preview-db.service')
        service('restart', 'preview-app.service')
        command(['/usr/bin/setfacl', '-m', 'u:caddy:rx,m::rx', '/run/tmc-preview-app'])
        command(['/usr/bin/setfacl', '-m', 'u:caddy:rw,m::rwx', '/run/tmc-preview-app/http.sock'])
        probe_preview()
    except Exception:
        try:
            if app_moved or app_installed:
                service('stop', 'preview-app.service')
                service('stop', 'preview-db.service')
                if app_installed and APP.exists():
                    shutil.rmtree(APP)
                if backup.exists():
                    os.replace(backup, APP)
                if env_snapshot is None:
                    ENV_FILE.unlink(missing_ok=True)
                else:
                    ENV_FILE.write_bytes(env_snapshot)
                    os.chmod(ENV_FILE, 0o600)
            elif env_snapshot != (ENV_FILE.read_bytes() if ENV_FILE.exists() else None):
                if env_snapshot is None:
                    ENV_FILE.unlink(missing_ok=True)
                else:
                    ENV_FILE.write_bytes(env_snapshot)
                    os.chmod(ENV_FILE, 0o600)
            if had_preview and app_stopped:
                if db_stopped:
                    service('restart', 'preview-db.service')
                service('restart', 'preview-app.service')
            elif not had_preview:
                service('disable', 'preview-app.service', check=False)
                service('disable', 'preview-db.service', check=False)
        except Exception as rollback_error:
            print(f'Preview rollback failed: {type(rollback_error).__name__}', flush=True)
            raise RuntimeError('preview_rollback_failed') from rollback_error
        raise
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
    if backup.exists():
        shutil.rmtree(backup)
    return 'deployed'


def process_manifest(path):
    manifest = valid_manifest(path)
    current = read_status()
    if run_key(manifest) < run_key(current):
        discard_job(path, manifest)
        return
    status = activate_bundle(manifest, path.parent / manifest['bundle'])
    if status == 'waiting_dns':
        PENDING.mkdir(parents=True, exist_ok=True, mode=0o700)
        pending_ready = PENDING / path.name
        bundle_path = path.parent / manifest['bundle']
        os.replace(bundle_path, PENDING / manifest['bundle'])
        os.replace(path, pending_ready)
        write_status(manifest, 'waiting_dns', 'The preview A record has not propagated to this server yet.')
        return
    write_status(manifest, status)
    discard_job(path, manifest)


def sorted_ready_paths(directory):
    if not directory.exists():
        return []
    paths = []
    for item in directory.glob('run*-attempt*.ready'):
        match = JOB_RE.fullmatch(item.name.removesuffix('.ready'))
        if match:
            paths.append((tuple(map(int, match.groups())), item))
    paths.sort(key=lambda item: item[0])
    return [path for _, path in paths]


def process_pending():
    for path in sorted_ready_paths(PENDING):
        try:
            manifest = valid_manifest(path)
            if run_key(manifest) < run_key(read_status()):
                discard_job(path, manifest)
                continue
            status = activate_bundle(manifest, path.parent / manifest['bundle'])
            if status == 'waiting_dns':
                write_status(manifest, status, 'The preview A record has not propagated to this server yet.')
            else:
                write_status(manifest, status)
                discard_job(path, manifest)
        except Exception as error:
            try:
                manifest = valid_manifest(path)
                write_status(manifest, 'failed', 'Preview deployment failed; inspect the preview-reconcile service logs.')
                discard_job(path, manifest)
            except Exception:
                pass
            print(f'Pending preview deployment failed: {type(error).__name__}', flush=True)


def main():
    for directory in (INBOX, PENDING, STATUSES, ROOT, CONFIG):
        directory.mkdir(parents=True, exist_ok=True)
    for path in sorted_ready_paths(INBOX):
        try:
            process_manifest(path)
        except Exception as error:
            print(f'Preview reconciliation failed for {path.name}: {type(error).__name__}', flush=True)
            try:
                manifest = valid_manifest(path)
                write_status(manifest, 'failed', 'Preview deployment failed; inspect the preview-reconcile service logs.')
                discard_job(path, manifest)
            except Exception:
                pass
    process_pending()


if __name__ == '__main__':
    main()
