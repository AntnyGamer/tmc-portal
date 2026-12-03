"""Unit tests for the Oracle release gate (no credentials or network)."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location(
    "check_ci", Path(__file__).resolve().parents[1] / "scripts/ops/check-ci.py"
)
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)
SHA = "a" * 40

def run(**overrides):
    return {
        "workflow_id": ci.WORKFLOW,
        "path": ci.PATH,
        "head_sha": SHA,
        "head_branch": "main",
        "event": "push",
        "head_repository": {"full_name": ci.REPO},
        "repository": {"full_name": ci.REPO},
        "run_number": 1,
        "run_attempt": 1,
        "status": "completed",
        "conclusion": "success",
        **overrides,
    }

class ApprovalTests(unittest.TestCase):
    def test_exact_success(self):
        self.assertTrue(ci.approved({"workflow_runs": [run()]}, SHA))

    def test_missing_or_wrong_run(self):
        for runs in [[], [run(head_sha="b" * 40)], [run(event="pull_request")],
                     [run(head_branch="preview")], [run(workflow_id=1)],
                     [run(path="other.yml")],
                     [run(head_repository={"full_name": "other/repo"})],
                     [run(repository={"full_name": "other/repo"})]]:
            with self.subTest(runs=runs):
                self.assertFalse(ci.approved({"workflow_runs": runs}, SHA))

    def test_failed_and_incomplete_runs(self):
        for conclusion in ["failure", "cancelled", "skipped", "neutral", None]:
            self.assertFalse(ci.approved({"workflow_runs": [run(conclusion=conclusion)]}, SHA))
        self.assertFalse(ci.approved({"workflow_runs": [run(status="in_progress")]}, SHA))

    def test_newest_matching_run_controls(self):
        for latest in [run(run_number=2, status="in_progress", conclusion=None),
                       run(run_attempt=2, conclusion="failure")]:
            self.assertFalse(ci.approved({"workflow_runs": [latest, run()]}, SHA))
        self.assertTrue(ci.approved({"workflow_runs": [run(run_number=2),
                        run(run_number=1, conclusion="failure")]}, SHA))
