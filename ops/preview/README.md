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

**Wix rejects wildcard hostnames through its DNS API.** The account-level [`updateDnsZone` method](https://dev.wix.com/docs/api-reference/account-level/domains/domain-dns/update-dns-zone.md) returned `DOMAIN_HOSTNAME_INVALID` when the wildcard A record was tested. The earlier recommendation to add `*.preview.themoralcoalition.org` directly in Wix is not valid and must not be used.

The simplest no-monthly-cost option found is to delegate only `preview.themoralcoalition.org` to [deSEC's free DNS hosting](https://desec.io/), leaving the root domain, website, email records, and `portal-origin` record in Wix. deSEC explicitly supports independently managed zones, wildcard record names, and hyphens in record names ([zone API](https://desec.readthedocs.io/en/latest/dns/domains.html), [RRset API and name syntax](https://desec.readthedocs.io/en/latest/dns/rrsets.html)). Hurricane Electric also offers free DNS hosting and documents creating a domain or subdomain zone, but its service is described as an open beta with account eligibility requirements; deSEC's public documentation is clearer for this use case ([HE DNS](https://dns.he.net/), [HE DNS docs](https://dns.he.net/docs.html)).

### One-time setup

These are instructions only; this repository does not perform DNS changes automatically. The Wix API supports `NS` records, so the delegation can be made without moving the whole domain:

1. Create a deSEC account and add the zone `preview.themoralcoalition.org`. Use the nameservers returned for that zone (the API examples show `ns1.desec.io` and `ns2.desec.org`; confirm the assigned values in the zone status).
2. Inspect the existing Wix DNS zone. Add an `NS` record at `preview.themoralcoalition.org` whose values are exactly the deSEC nameservers. If an `NS` record already exists, preserve any required values and follow Wix's replace-the-full-record semantics; do not overwrite unrelated records. Wix's [`updateDnsZone` API](https://dev.wix.com/docs/api-reference/account-level/domains/domain-dns/update-dns-zone.md) documents `NS` as a supported record type.
3. In the deSEC `preview.themoralcoalition.org` zone, add `* A 150.136.178.194`. deSEC explicitly permits `*` as the first subname component and supports hyphens, so existing URLs such as `pr-109.preview.themoralcoalition.org` remain unchanged.
4. Wait for delegation to propagate and verify both `pr-109.preview.themoralcoalition.org` resolving to `150.136.178.194` and deSEC reporting the zone as delegated. Caddy then obtains HTTPS certificates automatically. Revoke any temporary Wix API key after creating the delegation; no DNS credential is needed in GitHub Actions or on Oracle.

This adds authority only for the `preview` child zone. It does not change the root zone or existing records outside that subtree. deSEC supports DNSSEC; the zone's delegation status reports whether it is secure. No Wix DNS credential is needed in GitHub Actions or on Oracle.

### Wix API alternatives and hostname validation

Wix's API documents adding and removing individual `A`/`CNAME` records, so per-PR records are possible in principle. Automating that would require a persistent account-level DNS key in a trusted workflow, strict isolation from untrusted PR code, and reliable concurrent add/delete handling. The API schema describes `hostName` as a string but does not document its character pattern. The reported `DOMAIN_HOSTNAME_INVALID` message lists letters, numbers, periods, and underscores but omits hyphens; that wildcard request does not conclusively establish whether a hyphen-only hostname is accepted. No hyphen test or DNS write has been performed. Treat Wix hyphen support as unverified unless a separate, approved API test confirms it.

Delegating a child zone to Cloudflare is not a free alternative because Cloudflare documents [subdomain-zone setup as Enterprise-only](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/setup/). Moving the whole domain to Cloudflare would replace Wix DNS for the website and email and is out of scope. Services such as [`nip.io`/`sslip.io`](https://nip.io/) avoid owned-domain DNS but add a third-party hostname dependency.

The controller waits for each PR hostname to resolve to the Oracle server before activation. If a preview is queued before DNS is available, the host retries activation every minute. The GitHub build job waits up to 10 minutes; if it times out before DNS propagates, the retained archive can still activate and the build should be rerun to refresh its check and post the PR-link comment. After the one-time child-zone delegation and wildcard record, preview deployments and cleanup require no per-PR DNS changes.

## Operations and verification

```sh
sudo systemctl status preview-receiver.service preview-reconcile.timer
sudo journalctl -u preview-receiver.service -u preview-reconcile.service
sudo cat /var/lib/tmc-preview-manager/status/109.json
```

Closing a PR sends an OIDC-authenticated deletion request. The reconciler stops the app and database, removes the Caddy route and preview files, then reloads Caddy. The repository's `Preview status link` workflow posts or updates a PR comment after a successful deployment; the build job also links the preview from its GitHub Actions summary.
