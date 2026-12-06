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


class ManifestTests(unittest.TestCase):
    def test_validates_receiver_run_identity_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'pr109-run123456789-attempt1.ready'
            manifest = {
                'pr': 109,
                'run_id': 123456789,
                'run_attempt': 1,
                'sha': '0' * 40,
                'operation': 'deploy',
                'bundle': 'pr109-run123456789-attempt1.tar.gz',
            }
            path.write_text(json.dumps(manifest), encoding='utf-8')

            self.assertEqual(reconcile.valid_manifest(path), manifest)


class PendingPreviewTests(unittest.TestCase):
    def test_waiting_dns_archive_survives_until_activation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pending = root / 'pending'
            statuses = root / 'status'
            pending.mkdir()
            manifest = {
                'pr': 109,
                'run_id': 123456789,
                'run_attempt': 1,
                'sha': '0' * 40,
                'operation': 'deploy',
                'bundle': 'pr109-run123456789-attempt1.tar.gz',
            }
            ready = pending / 'pr109-run123456789-attempt1.ready'
            bundle = pending / manifest['bundle']
            ready.write_text(json.dumps(manifest), encoding='utf-8')
            bundle.write_bytes(b'archive')

            with patch.object(reconcile, 'PENDING', pending), patch.object(reconcile, 'STATUSES', statuses):
                reconcile.write_status(109, manifest, 'waiting_dns', 'DNS is not configured.')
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
                self.assertEqual(reconcile.read_status(109)['state'], 'deployed')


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
        self.assertEqual(list(destination.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
