import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).parents[1] / 'ops' / 'preview' / 'reconcile.py'
SPEC = importlib.util.spec_from_file_location('preview_reconcile', MODULE_PATH)
reconcile = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reconcile)


def deployment_manifest(run_id=123456789):
    return {
        'pr': 109,
        'run_id': run_id,
        'run_attempt': 1,
        'job_id': f'run{run_id}-attempt1',
        'sha': '0' * 40,
        'bundle': f'run{run_id}-attempt1.tar.gz',
    }


class ManifestTests(unittest.TestCase):
    def test_validates_deployment_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            deployment = deployment_manifest()
            deploy_path = Path(directory) / 'run123456789-attempt1.ready'
            deploy_path.write_text(json.dumps(deployment), encoding='utf-8')
            self.assertEqual(reconcile.valid_manifest(deploy_path), deployment)


class PendingPreviewTests(unittest.TestCase):
    def test_waiting_dns_archive_survives_until_activation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pending = root / 'pending'
            statuses = root / 'status'
            pending.mkdir()
            manifest = deployment_manifest()
            ready = pending / 'run123456789-attempt1.ready'
            bundle = pending / manifest['bundle']
            ready.write_text(json.dumps(manifest), encoding='utf-8')
            bundle.write_bytes(b'archive')

            with patch.object(reconcile, 'PENDING', pending), patch.object(reconcile, 'STATUSES', statuses):
                reconcile.write_status(manifest, 'waiting_dns', 'DNS is not configured.')
                with patch.object(reconcile, 'activate_bundle', return_value='waiting_dns') as activate:
                    reconcile.process_pending()
                activate.assert_called_once_with(manifest, bundle)
                self.assertTrue(ready.exists())
                self.assertTrue(bundle.exists())

                with patch.object(reconcile, 'activate_bundle', return_value='deployed') as activate:
                    reconcile.process_pending()
                activate.assert_called_once_with(manifest, bundle)
                self.assertFalse(ready.exists())
                self.assertFalse(bundle.exists())
                self.assertEqual(reconcile.read_status()['state'], 'deployed')

    def test_skips_malformed_queue_names_without_aborting_valid_jobs(self):
        with tempfile.TemporaryDirectory() as directory:
            pending = Path(directory) / 'pending'
            pending.mkdir()
            (pending / 'runbad-attempt1.ready').write_text('{}', encoding='utf-8')
            manifest = deployment_manifest()
            ready = pending / 'run123456789-attempt1.ready'
            ready.write_text(json.dumps(manifest), encoding='utf-8')
            (pending / manifest['bundle']).write_bytes(b'archive')
            with patch.object(reconcile, 'PENDING', pending), patch.object(reconcile, 'STATUSES', pending / 'status'):
                with patch.object(reconcile, 'activate_bundle', return_value='deployed') as activate:
                    reconcile.process_pending()
                activate.assert_called_once_with(manifest, pending / manifest['bundle'])

    def test_inbox_processes_runs_in_numeric_order(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inbox = root / 'inbox'
            inbox.mkdir()
            order = []
            for run_id in (10, 9):
                manifest = deployment_manifest(run_id=run_id)
                (inbox / f'run{run_id}-attempt1.ready').write_text(json.dumps(manifest), encoding='utf-8')
                (inbox / manifest['bundle']).write_bytes(b'archive')

            def record_activation(manifest, _bundle):
                order.append(manifest['run_id'])
                return 'deployed'

            with (patch.object(reconcile, 'INBOX', inbox), patch.object(reconcile, 'PENDING', root / 'pending'),
                  patch.object(reconcile, 'STATUSES', root / 'status'),
                  patch.object(reconcile, 'ROOT', root / 'runtime'), patch.object(reconcile, 'CONFIG', root / 'etc'),
                  patch.object(reconcile, 'activate_bundle', side_effect=record_activation)):
                reconcile.main()
                status = reconcile.read_status()

            self.assertEqual(order, [9, 10])
            self.assertEqual(status['run_id'], 10)


class ActivationTests(unittest.TestCase):
    def test_failed_health_check_restores_the_last_working_application(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'runtime'
            app = root / 'app'
            app.mkdir(parents=True)
            (app / 'server.js').write_text('previous version', encoding='utf-8')
            config = Path(directory) / 'etc'
            config.mkdir()
            env_file = config / 'preview.env'
            env_file.write_text('SESSION_KEY=previous', encoding='utf-8')
            manifest = deployment_manifest()
            bundle = Path(directory) / manifest['bundle']
            bundle.write_bytes(b'archive')

            def extract(_archive, destination):
                destination.mkdir()
                (destination / 'server.js').write_text('new version', encoding='utf-8')
                return 0

            with (patch.object(reconcile, 'ROOT', root), patch.object(reconcile, 'APP', app),
                  patch.object(reconcile, 'CONFIG', config), patch.object(reconcile, 'ENV_FILE', env_file),
                  patch.object(reconcile, 'dns_ready', return_value=True),
                  patch.object(reconcile, 'make_users'), patch.object(reconcile, 'safe_extract', side_effect=extract),
                  patch.object(reconcile, 'secure_bundle'), patch.object(reconcile, 'service') as service,
                  patch.object(reconcile, 'command') as command,
                  patch.object(reconcile, 'probe_preview', side_effect=RuntimeError('health check failed'))):
                with self.assertRaisesRegex(RuntimeError, 'health check failed'):
                    reconcile.activate_bundle(manifest, bundle)

            command.assert_any_call(['/usr/bin/setfacl', '-m', 'u:caddy:rx,m::rx', '/run/tmc-preview-app'])
            command.assert_any_call(['/usr/bin/setfacl', '-m', 'u:caddy:rw,m::rwx', '/run/tmc-preview-app/http.sock'])
            self.assertEqual((app / 'server.js').read_text(encoding='utf-8'), 'previous version')
            self.assertEqual(env_file.read_text(encoding='utf-8'), 'SESSION_KEY=previous')
            self.assertFalse((root / '.previous').exists())
            self.assertIn(('restart', 'preview-app.service'), [call.args[:2] for call in service.call_args_list])


class ProbePreviewTests(unittest.TestCase):
    def test_expects_http_200_after_local_socket_check(self):
        local = unittest.mock.Mock(returncode=0)
        https = unittest.mock.Mock(returncode=0, stdout='200\n')
        with patch.object(reconcile, 'command', side_effect=[local, https]) as cmd:
            reconcile.probe_preview()
        self.assertEqual(cmd.call_count, 2)

    def test_rejects_http_401_from_public_url(self):
        local = unittest.mock.Mock(returncode=0)
        https = unittest.mock.Mock(returncode=0, stdout='401\n')
        with patch.object(reconcile, 'command', side_effect=[local] + [https] * 24), \
             patch.object(reconcile.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'preview_https_health_failed'):
                reconcile.probe_preview()


def make_archive(entries):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as archive:
        for name, kind, value in entries:
            info = tarfile.TarInfo(name)
            if kind == 'file':
                content = value.encode()
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
            else:
                info.type = tarfile.SYMTYPE
                info.linkname = value
                archive.addfile(info)
    return buffer.getvalue()


class SafeExtractTests(unittest.TestCase):
    def extract(self, entries):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        archive = Path(root.name) / 'bundle.tar.gz'
        archive.write_bytes(make_archive(entries))
        destination = Path(root.name) / 'staging'
        return root, destination, archive

    def test_extracts_only_the_expected_runtime_files(self):
        _, destination, archive = self.extract([
            ('server.js', 'file', 'server'),
            ('package.json', 'file', '{}'),
            ('scripts/seed-preview.js', 'file', 'seed'),
            ('public/index.html', 'file', 'preview'),
        ])

        self.assertEqual(reconcile.safe_extract(archive, destination), 19)
        self.assertEqual((destination / 'public' / 'index.html').read_text(), 'preview')

    def test_rejects_parent_paths_before_writing_archive_contents(self):
        _, destination, archive = self.extract([
            ('server.js', 'file', 'server'),
            ('package.json', 'file', '{}'),
            ('scripts/seed-preview.js', 'file', 'seed'),
            ('../outside', 'file', 'escape'),
        ])

        with self.assertRaisesRegex(ValueError, 'unsafe_archive_path'):
            reconcile.safe_extract(archive, destination)
        self.assertEqual(list(destination.iterdir()), [])

    def test_rejects_symbolic_links(self):
        _, destination, archive = self.extract([
            ('server.js', 'file', 'server'),
            ('package.json', 'file', '{}'),
            ('scripts/seed-preview.js', 'file', 'seed'),
            ('public/link', 'symlink', '../../outside'),
        ])

        with self.assertRaisesRegex(ValueError, 'unsafe_archive_entry'):
            reconcile.safe_extract(archive, destination)
        self.assertEqual(list(destination.iterdir()), [])

    def test_rejects_archives_missing_required_runtime_files(self):
        _, destination, archive = self.extract([
            ('package.json', 'file', '{}'),
            ('scripts/seed-preview.js', 'file', 'seed'),
        ])

        with self.assertRaisesRegex(ValueError, 'incomplete_preview_bundle'):
            reconcile.safe_extract(archive, destination)


if __name__ == '__main__':
    unittest.main()
