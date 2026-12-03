#!/usr/bin/env python3
"""Read-only CI gate. Exit 0: approved; 3: not approved; 1: error."""
import json
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler

REPO = "AntnyGamer/tmc-portal"
WORKFLOW = 419185681
PATH = ".github/workflows/test.yml"

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def approved(data, sha):
    runs = data["workflow_runs"]
    if not isinstance(runs, list):
        raise ValueError("Invalid run list")
    matching = [r for r in runs if r.get("workflow_id") == WORKFLOW
                and r.get("path") == PATH and r.get("head_sha") == sha
                and r.get("head_branch") == "main" and r.get("event") == "push"
                and r.get("head_repository", {}).get("full_name") == REPO
                and r.get("repository", {}).get("full_name") == REPO]
    if not matching:
        return False
    latest = max(matching, key=lambda r: (r["run_number"], r["run_attempt"]))
    return latest["status"] == "completed" and latest["conclusion"] == "success"

def main():
    if len(sys.argv) != 2 or not re.fullmatch("[0-9a-f]{40}", sys.argv[1]):
        return 1
    sha = sys.argv[1]
    try:
        token = Path("/etc/tmc-deploy/actions-token").read_text().strip()
        if not re.fullmatch(r"github_pat_[A-Za-z0-9_]{40,255}", token):
            raise ValueError("Invalid token")
        query = urlencode({"head_sha": sha, "branch": "main", "event": "push", "per_page": 100})
        url = f"https://api.github.com/repos/{REPO}/actions/workflows/{WORKFLOW}/runs?{query}"
        request = Request(url, headers={"Authorization": "Bearer " + token,
                           "Accept": "application/vnd.github+json",
                           "X-GitHub-Api-Version": "2022-11-28",
                           "User-Agent": "tmc-oracle-deploy"})
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            data = json.loads(response.read(4 * 1024 * 1024))
        if data["total_count"] > len(data["workflow_runs"]):
            raise ValueError("Run list truncated")
        if approved(data, sha):
            print("CI verified:", sha)
            return 0
        print("Current main is awaiting successful CI")
        return 3
    except HTTPError as error:
        print("CI API HTTP error:", error.code, file=sys.stderr)
    except (OSError, URLError, ValueError, KeyError, TypeError):
        print("CI verification failed; deployment blocked", file=sys.stderr)
    return 1

if __name__ == "__main__":
    sys.exit(main())
