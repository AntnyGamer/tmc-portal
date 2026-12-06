# Single-host pull request preview

The Oracle host serves one isolated preview at **https://preview.themoralcoalition.org**. On a pull request opening, update, reopen, ready-for-review event, or a push to `main`, GitHub Actions selects the currently most recently updated open PR and replaces the preview with that revision. If no PRs remain open, it retains the last successfully deployed revision. No wildcard or per-PR DNS records, additional branch, persistent DNS credential, or paid service is used.

Wix DNS rejected the tested wildcard hostname with `DOMAIN_HOSTNAME_INVALID`. The preview now uses the single A record `preview.themoralcoalition.org -> 150.136.178.194`; it does not change any other DNS record or the authoritative nameservers.

## Isolation and deployment safety

- The trusted workflow runs from `main`. PR code is checked out, installed, and built only in a GitHub-hosted build job with read-only repository access, no secrets, and checkout credentials disabled. The separate deployment job does not check out or execute PR code; it only uploads the finished archive.
- The receiver accepts short-lived GitHub OIDC tokens only from this repository's protected `main` workflow. No static deployment or DNS token is stored in GitHub or on the Oracle host.
- The root reconciler rejects unsafe archive paths, links, non-regular entries, oversized archives, and incomplete bundles. It runs the preview as an unprivileged user, separately from the production portal.
- The application has a private network namespace, no production credentials, and no outbound network access. Email, push, and external sync integrations therefore cannot reach their providers.
- The preview uses a separate PostgreSQL database under `/run` (the host's tmpfs) and fictional seed data. The database service is capped at 192 MiB; data resets on each update and rollback. A failed deployment restores the previous application files and restarts them with a fresh seeded database.
- The application and database share a resource-limited systemd slice with a 576 MiB combined memory cap; the app is limited to 384 MiB and 15% CPU, and the database to 192 MiB and 10% CPU.
- The one-shot archive reconciler is separately capped at 384 MiB and 25% CPU.
- Caddy provides HTTPS, HTTP Basic Auth and `noindex` headers. The preview application also has a demo login: `preview-admin@example.invalid` / `PreviewOnly109!`. The Basic Auth password is generated once on the host and saved in `/root/tmc-preview-auth.txt`; its hash is stored in `/etc/tmc-preview/basic-auth-hash`.

The receiver keeps only one queued bundle. If DNS is not yet visible to the Oracle host, it retains the archive and retries activation every minute. A new accepted run supersedes older queued work. Deployment health checks verify the local app and the HTTPS Basic Auth challenge; a failed update leaves the last working application in place.

## One-time host setup

Copy this directory to the Oracle host and run as `ubuntu`:

```sh
sudo bash install.sh /path/to/ops/preview
```

The installer reuses the existing Node.js, Caddy, systemd, and ACL utilities. It installs the preview controller and isolated service units, configures the fixed HTTPS site, fetches GitHub's public OIDC signing keys, and enables the receiver/reconciliation timers. It does not modify production application services, install packages, or change DNS. If the required system tools are absent, it stops and reports them rather than installing anything.

The existing Wix A record is the only DNS setup. Caddy obtains the HTTPS certificate after DNS resolves to the Oracle host. The Basic Auth password is printed only when first generated; retrieve it later from `/root/tmc-preview-auth.txt`.

## Operations

```sh
sudo systemctl status preview-receiver.service preview-reconcile.timer
sudo journalctl -u preview-receiver.service -u preview-reconcile.service
sudo cat /var/lib/tmc-preview-manager/status/latest.json
```

GitHub Actions writes the fixed preview URL and currently selected PR/commit to the workflow summary. Normal test and production deployment workflows remain separate from this preview workflow.
