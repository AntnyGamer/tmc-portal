import pathlib
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
RUNTIME = "/opt/tmc-node/current/bin"


class NodeRuntimeTests(unittest.TestCase):
    def test_host_templates_use_stable_path(self):
        paths = (
            "scripts/ops/oracle-deploy.sh",
            "ops/preview/install.sh",
            "ops/preview/preview-app.service",
            "ops/preview/preview-receiver.service",
            "ops/systemd/tmc-config-backup.service",
            "ops/systemd/tmc-db-backup.service",
            "scripts/ops/backup-config.sh",
            "scripts/ops/backup-postgres.sh",
        )
        for path in paths:
            with self.subTest(path=path):
                content = (ROOT / path).read_text(encoding="utf-8")
                self.assertIn(RUNTIME, content)
                self.assertNotRegex(content, r"/opt/tmc-node/node-v[0-9]")
        for path in ("scripts/ops/oracle-deploy.sh", "ops/preview/install.sh",
                     "scripts/ops/backup-config.sh", "scripts/ops/backup-postgres.sh"):
            subprocess.run(["bash", "-n", str(ROOT / path)], check=True)

    def test_ci_and_deployer_share_release_pin(self):
        version = (ROOT / ".node-version").read_text(encoding="utf-8").strip()
        self.assertRegex(version, r"^\d+\.\d+\.\d+$")
        for name in ("test.yml", "preview-build.yml"):
            content = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            self.assertIn("node-version-file: .node-version", content)
        deploy = (ROOT / "scripts/ops/oracle-deploy.sh").read_text(encoding="utf-8")
        start = deploy.index("expected_node=")
        end = deploy.index("as_deploy env TMC_RELEASE_COMMIT=", start)
        guard = deploy[start:end]
        # Execute the actual fail-closed guard in an isolated shell, not the
        # privileged deployment script. No real service or repository is touched.
        shell = r'''set -euo pipefail
stage=/unused
as_deploy() {
  case "$1" in
    cat) printf '%s\n' "$EXPECTED_PIN" ;;
    /opt/tmc-node/current/bin/node) printf '%s\n' "$ACTUAL_NODE" ;;
    *) return 1 ;;
  esac
}
'''
        for expected, actual, code in (
            (version, "v" + version, 0),
            (version, "v0.0.0", 1),
            ("malformed", "vmalformed", 1),
            (version, "", 1),
        ):
            with self.subTest(expected=expected, actual=actual):
                result = subprocess.run(
                    ["bash", "-c", shell + guard, "node-runtime-test"],
                    env={"EXPECTED_PIN": expected, "ACTUAL_NODE": actual},
                    capture_output=True,
                )
                self.assertEqual(result.returncode, code, result.stderr.decode())


if __name__ == "__main__":
    unittest.main()
