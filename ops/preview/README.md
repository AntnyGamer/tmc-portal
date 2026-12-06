# Isolated pull request previews

The preview system is hosted on the Oracle portal server and does not depend on a workstation or Copilot session. Each open PR is served at `https://pr-<number>.preview.themoralcoalition.org`; closing or merging it queues deletion.

## Trust boundaries

- The PR build runs on a GitHub-hosted runner. Its build job has read-only repository access and no deployment token.
- The deploy job receives a short-lived GitHub OIDC token and sends only the runtime archive to the preview receiver. It does not check out or execute PR files.
- The receiver accepts only the expected repository, event, workflow, audience, issuer and PR identity. It has upload and queue limits; it does not run archives.
- The root reconciler accepts regular files and directories only, enforces archive entry and expanded-size limits, and installs the app under a per-PR unprivileged user. The app has a private network namespace, no production credentials, and cgroup limits.
- Every PR has a separate PostgreSQL database on a 192 MiB tmpfs. Database state is synthetic and may be reset during a preview update.
- The app has no production email, push, Google, Wix or Worker credentials and cannot reach external networks. Email addresses use the reserved `.invalid` domain.
- Caddy adds HTTP Basic Auth, HTTPS, `noindex` headers and removes the Authorization header before proxying to the app. The preview app's demo administrator is `preview-admin@example.invalid` / `PreviewOnly109!`.
- The host limits active previews to four; each app has a 384 MiB memory cap and 15% CPU quota. Queued archives are limited to six and 600 MiB.

## Host setup

Run the installer as `ubuntu` on the Oracle host after copying this directory there:

```sh
sudo bash install.sh /path/to/ops/preview
```

The installer adds only the `acl` package when needed, creates a dedicated unprivileged receiver, installs the receiver and reconciler units, configures GitHub OIDC public-key refresh, and adds a separate Caddy site for the upload API. It does not change the production portal's service or database. It prints a random HTTP Basic Auth password once and stores its hash under `/etc/tmc-preview/`; the app service cannot read that directory.

Create this DNS record in the authoritative DNS provider before previews can become public:

```text
*.preview.themoralcoalition.org  A  150.136.178.194
```

The API uses the existing `portal-origin.themoralcoalition.org` A record and Caddy's automatic HTTPS. The controller waits for each PR hostname to resolve to that server before activating a preview. DNS is controlled by Wix for this domain and is not changed by the installer.

If a preview was queued before DNS was available, the host activates it automatically once the record resolves. Re-run that PR's `Preview build` workflow afterward to mark its check successful and trigger the PR-link comment.

## Operations and verification

```sh
sudo systemctl status preview-receiver.service preview-reconcile.timer
sudo journalctl -u preview-receiver.service -u preview-reconcile.service
sudo cat /var/lib/tmc-preview-manager/status/109.json
```

Closing a PR sends an OIDC-authenticated deletion request. The reconciler stops the app and database, removes the Caddy route and preview files, then reloads Caddy. The repository's `Preview status link` workflow posts or updates a PR comment after a successful deployment; the build job also links the preview from its GitHub Actions summary.
