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

## DNS setup (one time)

The preview system needs one wildcard record, not a DNS record for each PR. Wix publishes an account-level [Domain DNS API](https://dev.wix.com/docs/api-reference/account-level/domains/domain-dns/introduction.md) that can add and remove DNS records. Its [`updateDnsZone` method](https://dev.wix.com/docs/api-reference/account-level/domains/domain-dns/update-dns-zone.md) accepts a generic `hostName` string (up to 256 characters) and writes records to Google Cloud DNS. Wix's API documentation does not explicitly state that wildcard names are accepted, but it does not document a wildcard restriction; [Google Cloud DNS supports wildcard records for all record types except `NS`](https://cloud.google.com/dns/docs/records-overview#supported_dns_record_types). This is strong support for using a wildcard through the API, but the API has not been tested against this account because doing so would change DNS.

The API is available for domains registered through Wix or connected to Wix by nameservers; it is not available for domains connected by pointing ([Wix API requirements](https://dev.wix.com/docs/api-reference/account-level/domains/domain-dns/introduction.md), [Wix DNS guidance](https://support.wix.com/en/article/managing-dns-records-in-your-wix-account)). Check that `themoralcoalition.org` is in the supported category before proceeding.

Create a Wix account-level API key with the `Manage Domains` scope ([API-key guide](https://dev.wix.com/docs/api-reference/articles/authentication/api-keys/generate-an-api-key.md)), set `WIX_ACCOUNT_ID` and `WIX_API_KEY` in your shell, and inspect the existing zone first:

```sh
curl --fail --silent --show-error \
  -H "wix-account-id: $WIX_ACCOUNT_ID" \
  -H "Authorization: $WIX_API_KEY" \
  "https://www.wixapis.com/domains/v1/dns-zones/themoralcoalition.org" |
  jq '.dnsZone.records[] | select(.hostName == "*.preview.themoralcoalition.org")'
```

If that returns no record, add the wildcard A record. If one already exists, confirm its type and value instead of adding or replacing it blindly:

```text
*.preview.themoralcoalition.org  A  150.136.178.194
```

```sh
curl --fail-with-body --silent --show-error \
  -X PATCH \
  -H "wix-account-id: $WIX_ACCOUNT_ID" \
  -H "Authorization: $WIX_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{"additions":[{"type":"A","hostName":"*.preview.themoralcoalition.org","ttl":300,"values":["150.136.178.194"]}],"deletions":[]}' \
  "https://www.wixapis.com/domains/v1/dns-zones/themoralcoalition.org"
```

This only adds the `*.preview` name and leaves the root website, email records, and `portal-origin` record unchanged. Revoke the API key after the one-time setup; no Wix credential is needed in GitHub Actions or on the Oracle host. Verify that `pr-109.preview.themoralcoalition.org` resolves to `150.136.178.194` before relying on the preview.

The API's `updateDnsZone` endpoint also supports adding and removing individual CNAME records, but doing that for every PR would require a persistent account-level API key, trusted DNS workflows, and extra handling for concurrent updates and cleanup. A static wildcard avoids those credentials and per-PR DNS mutations.

Delegating only `preview.themoralcoalition.org` to Cloudflare is not a suitable free option: Cloudflare documents [subdomain-zone setup as Enterprise-only](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/setup/). Moving the whole domain to Cloudflare's free primary DNS would replace Wix as the DNS provider for the entire domain, risking Wix website and email records. Services such as [`nip.io`/`sslip.io`](https://nip.io/) can provide IP-derived hostnames and HTTP-01 certificates, but they replace the owned preview domain with a third-party DNS dependency.

The controller waits for each PR hostname to resolve to the Oracle server before activation. Caddy then obtains HTTPS certificates automatically. DNS is controlled by Wix for this domain and is not changed by the installer.

If a preview was queued before DNS was available, the host retries activation every minute and activates it automatically once the record resolves. The GitHub build job waits up to 10 minutes; if DNS propagates later, the host still deploys the retained archive, but that run may need to be rerun to mark its check successful and trigger the PR-link comment. Once the one-time record is active, PR deployments and cleanup require no DNS changes.

## Operations and verification

```sh
sudo systemctl status preview-receiver.service preview-reconcile.timer
sudo journalctl -u preview-receiver.service -u preview-reconcile.service
sudo cat /var/lib/tmc-preview-manager/status/109.json
```

Closing a PR sends an OIDC-authenticated deletion request. The reconciler stops the app and database, removes the Caddy route and preview files, then reloads Caddy. The repository's `Preview status link` workflow posts or updates a PR comment after a successful deployment; the build job also links the preview from its GitHub Actions summary.
