"""Compare authorized newsletter exports locally and print only aggregate counts."""

import argparse
import csv
import json
from pathlib import Path


def read_rows(path, fields):
    with path.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file)
        headers = {item.strip().lower(): item for item in reader.fieldnames or []}
        missing = set(fields) - headers.keys()
        if missing:
            raise ValueError(f"{path.name} requires columns {', '.join(sorted(missing))}")
        for index, row in enumerate(reader, start=2):
            email = (row[headers["email"]] or "").strip().lower()
            if not email or email.count("@") != 1 or any(char.isspace() for char in email):
                raise ValueError(f"{path.name} contains an invalid address on row {index}")
            yield email, {field: (row[headers[field]] or "").strip().lower() for field in fields if field != "email"}


def reconcile(wix, contacts, suppressions, portal):
    evidence = set()
    uncertain = set()
    excluded = set()
    seen = set()
    repeated = 0
    wix_status = {}

    for email, row in read_rows(wix, ["email", "status", "verified_opt_in"]):
        repeated += email in seen
        seen.add(email)
        status = row["status"].replace(" ", "_")
        wix_status[status or "unknown"] = wix_status.get(status or "unknown", 0) + 1
        if status in {"unsubscribed", "suppressed", "bounced", "complained"}:
            excluded.add(email)
        elif status == "subscribed" and row["verified_opt_in"] == "true":
            evidence.add(email)
        else:
            uncertain.add(email)

    for email, row in read_rows(contacts, ["email", "unsubscribed"]):
        if row["unsubscribed"] == "true":
            excluded.add(email)
        elif row["unsubscribed"] != "false":
            uncertain.add(email)

    for email, _ in read_rows(suppressions, ["email"]):
        excluded.add(email)

    portal_status = {}
    for email, row in read_rows(portal, ["email", "status"]):
        status = row["status"]
        portal_status[status or "unknown"] = portal_status.get(status or "unknown", 0) + 1
        if status == "subscribed":
            evidence.add(email)
        elif status in {"unsubscribed", "suppressed"}:
            excluded.add(email)
        else:
            uncertain.add(email)

    return {
        "wix_unique_addresses": len(seen),
        "wix_duplicate_rows": repeated,
        "wix_statuses": wix_status,
        "portal_verified_statuses": portal_status,
        "addresses_with_verified_evidence": len(evidence),
        "excluded_despite_opt_in": len(evidence & excluded),
        "uncertain_after_exclusions": len(uncertain - excluded),
        "eligible_for_review": len(evidence - excluded - uncertain),
        "total_excluded_addresses": len(excluded),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("wix", "contacts", "suppressions", "portal"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    arguments = parser.parse_args()
    try:
        summary = reconcile(arguments.wix, arguments.contacts, arguments.suppressions, arguments.portal)
    except (OSError, csv.Error, ValueError) as error:
        parser.exit(2, f"Reconciliation stopped. {error}\n")
    print(json.dumps(summary, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
