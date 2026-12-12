# Oracle PostgreSQL migration and encrypted Drive backups

This is an operator runbook, not an assertion that production has been migrated.
Do not change the live database connection until the restore and backup gates below
have passed. Keep the existing Neon database intact.

## Source and target
The inspected source was PostgreSQL 18, database tmc_portal, UTF-8 with C.UTF-8
collation, 34 public tables, 12 sequences, no row-level-security tables, and
only the built-in plpgsql extension. Recheck these facts immediately before
migration. Install PostgreSQL 18 on the Ubuntu ARM64 host from the official
PostgreSQL repository for its actual Ubuntu release. Use local TCP loopback only
(listen_addresses = 'localhost') and SCRAM authentication. Do not expose port
5432 to the internet or relax database TLS verification for remote connections.
Use a dedicated non-superuser portal role and a database owned by that role.
Leave PostgreSQL resource settings conservative initially; tune after real
measurements rather than allocating memory solely to avoid idle reclamation.

## Independent backup storage
Use a dedicated private folder in The Moral Coalition's Google Drive, separate
from portal resource folders. The uploader checks that the TMC Google account
is the sole owner and the folder is unshared before each upload. It uses the
existing authorized-user Drive OAuth connection, stored in a root-only
credential file and passed to the service using systemd LoadCredential.
Do not commit credentials, dump files, or recovery keys to Git.

The GPG private recovery key and passphrase remain on the trusted recovery
computer, with a separately secured secondary copy recommended. Import only
the public key on Oracle. Store the encryption key fingerprint in
/etc/tmc-backup/recipient. Separately preserve the portal deployment settings
and secrets off-instance in an encrypted recovery copy; a database archive
alone cannot restore the application or its session key.

The backup service runs as tmc_backup, a dedicated unprivileged OS and
PostgreSQL role. Use local peer authentication, CONNECT and read-only access
to the target database, USAGE on the schema and SELECT on all tables and
sequences, including future tables via default privileges. No password is
needed for the backup role. The database selector in /etc/tmc-backup/database
must be either tmc_portal_rehearsal or tmc_portal. Do not leave any SSH
authorized key for this account.

Install scripts/ops/backup-postgres.sh and scripts/ops/backup-drive.cjs
under /opt/tmc-backup, root-owned, and the systemd service and timer under
/etc/systemd/system. Configure BACKUP_DRIVE_FOLDER in
/etc/tmc-backup/backup.env and securely provision /etc/tmc-backup/drive-auth.json
from the portal's existing owner OAuth credentials. Do not expose credentials
in output or shell history. Configure the public GPG keyring in
/var/lib/tmc-backup/gnupg, owned by tmc_backup.

The service streams a consistent compressed pg_dump directly into GPG,
without writing a plaintext dump to disk. It uploads only the ciphertext,
downloads it and verifies the exact bytes, then permanently deletes backups
older than 15 days. Deletion is restricted to verified owned, unshared,
tagged archive files in the dedicated folder; metadata is rechecked
immediately before each delete. A rehearsal backup cannot expire production
backups. Unrelated files are never selected. Failed upload or readback
prevents rotation. The uploader caps each archive at 16 MiB and fails
closed if the limit is reached; monitor size and adjust after review.

Run systemctl daemon-reload and manually start tmc-db-backup.service before
enabling tmc-db-backup.timer. A successful service exit verifies the encrypted
upload, not decryptability; rehearse recovery separately. The timer runs every
three hours with 15-day retention (roughly 52 MB at the observed encrypted archive size).
Monitor timer failures and backup freshness externally. Keep the existing
Neon source intact until the independent recovery and migration gates pass.

## Host diagnostics and optional owner control

The backup service writes a timestamp to /var/lib/tmc-backup-status/last-success
only after a verified production backup. Administrator Diagnostics reports
Current, Overdue (more than four hours), or Unknown. The timestamp contains no
database contents. This is local visibility, not independent failure alerting.

Set TMC_OWNER_PERSON_ID in the trusted deployment environment to the fixed
active administrator account ID authorized to control the host. With no ID,
the control is unavailable. The optional artificial RAM reservation starts
disabled and its owner-only preference is persisted in the database. It is
not a performance optimization or an assurance against provider reclamation.
Check the provider's terms and official metrics before enabling it.

The separate child process targets 30% estimated host memory utilization,
allocates at most 3 GiB in 64 MiB increments, refuses unsupported/cgroup-limited
hosts, and exits to return memory when real demand grows or available memory
falls below the safeguard, or Linux pressure-stall information indicates memory contention (or cannot be read). The parent terminates a non-reporting child and escalates a stuck termination after five seconds. It retries no sooner than five minutes after
exit/failure, only while enabled. Disabling the preference, revoking owner
authorization, database verification failure, or portal shutdown stops the
reservation. The portal receives no elevated operating-system privileges.
Diagnostics distinguishes estimated host memory, allocated buffers and the worker's kernel-reported anonymous resident memory. A sudden severe memory shortage can still affect the portal service (the live systemd unit uses OOMPolicy=stop). Do not treat this optional mode as provider-verified or guaranteed to prevent reclamation.

## Restore rehearsal and cutover
1. Confirm actual instance identity, SSH host key, operating system, free disk,
   portal service/unit and application environment path. Verify PostgreSQL 18
   and the current portal release. Ensure no other service writes to Neon.
2. With PostgreSQL 18 pg_dump, take a consistent custom-format archive from the
   existing Neon connection. Use an appropriately protected service/password file
   and verify-full TLS. Restore to a new isolated PostgreSQL database owned by the
   local portal role using pg_restore --exit-on-error --single-transaction
   --no-owner --no-privileges --no-tablespaces. Verify tables, exact row counts,
   constraints, sequence values, and representative application queries. Do not
   start a test portal with production email, calendar or push credentials.
3. Encrypt and upload a backup of the rehearsal database. Download it to the
   trusted recovery machine, decrypt with the offline key, and restore into a
   separate new PostgreSQL 18 database. Verify integrity and row counts there.
   Keep the key and the recovery procedure available independently of the VM.
4. Arrange a short maintenance window. Stop the portal and any workers that can
   write to Neon. Verify the old database has no other writers. Create the final
   fresh consistent dump and restore into a **new, empty** local production
   database. Never clean or overwrite the existing source or rehearsal DB.
5. Compare the frozen source and restored target: database schema, exact counts
   for every table, sequence state (including is_called), constraints and
   representative results. Create and verify an off-instance encrypted backup
   of the final database. Preserve the old protected service configuration and
   source DB unchanged.
6. Only after all gates pass, update the portal database connection to the local
   database and start the portal. Use loopback and a dedicated role; local-only
   sslmode=disable is acceptable, but remote database URLs must retain TLS
   verification. Verify login, portal data, integrations, recurring jobs,
   and health checks; verify new writes appear only in local PostgreSQL.
7. Keep Neon as rollback material. Reverting the old connection is safe only
   before new writes have reached local PostgreSQL. After new writes, a rollback
   requires stopping writes and restoring/reconciling the latest data first;
   otherwise it loses updates. Do not delete Neon or disable backup retention
   as part of the initial cutover.

## References
- https://www.postgresql.org/download/linux/ubuntu/
- https://www.postgresql.org/docs/18/app-pgdump.html
- https://www.postgresql.org/docs/18/app-pgrestore.html
- https://developers.google.com/drive/api/reference/rest/v3/files/delete

## Oracle release and recovery

Oracle polls main every five minutes with a repository-scoped read-only
deploy key. A separate fine-grained GitHub credential with Actions and Metadata
read-only permissions checks the designated workflow for the exact current main
SHA. Only the latest matching push run with a successful completed result is
accepted. Missing, failed or in-progress CI blocks deployment; API errors fail
closed. No GitHub write credential, deployment branch, signing key or inbound
SSH connection is required. The deployer builds unprivileged, takes a database
backup, verifies main has not advanced, switches the release pointer and rolls
back on failed health checks. Recreate the API credential on recovery; it is
not included in backups. Database schema changes must be backward-compatible.
Cloudflare Worker and installed infrastructure-script changes still require
operator review.

## Node.js runtime upgrades

The CI and preview build target Node.js 26.15.0 (LTS, December 9 security
release). The application and lockfile require the 26.x line starting at
26.15.0. The checked-in infrastructure templates use the corresponding
`/opt/tmc-node/node-v26.15.0-linux-arm64/bin` runtime.

Before merging a runtime upgrade, an operator must install the official
Linux ARM64 distribution side by side with the currently installed version,
verify its signed SHA-256 manifest and `node --version`, and confirm the new
`node` and `npm` are executable by the service accounts. Keep the previous
runtime and copies of the installed service configuration for rollback.

Review and update the root-owned deployed script at
`/opt/tmc-deploy/deploy.sh`, the production `tmc-portal.service` unit and
drop-ins (including any Node executable or PATH entries), the installed
preview controller and service units, and both backup service units using
the reviewed repository templates. These installed files are not changed
automatically by deploying a Git commit. Do not execute infrastructure scripts
from an untrusted PR. Verify units with `systemd-analyze verify`, reload
systemd and restart affected services in a controlled maintenance window.
Check the production and preview health endpoints, confirm a successful
database and configuration backup, and verify the actual service processes
are using the new Node executable. Restore the previous configuration and
runtime if any check fails. Do not remove the old runtime until recovery and
deployment checks pass.

Release: https://nodejs.org/en/blog/release/v26.15.0/

Database and configuration archives use distinct private Drive backup tags,
encrypted to the offline recovery key every three hours, with 15-day retention.
Configuration backup includes the explicit service and credential allowlist,
not private SSH or recovery keys. Store the recovery key and passphrase
separately from the server. Rebuild the recorded Git commit before restoring
the archived service pointer. Verify a scratch database and service
configuration before starting production synchronization. Recreate deployment
keys and database roles on a replacement host.

For a backup predating the completed schema cleanup, restore into an isolated
database and initialize it using the migration-capable release
`75a9f8dcd4a8d98cd6a055c85420050cff9b49b8` before upgrading to the current
release. For backups predating `126df03152fb4006b1ccb71f3d1ae73e8351482c`,
initialize with that earlier release first. This preserves the historical
account, event, membership, and delivery-history upgrades. Keep external
integrations disabled during recovery and verify the restored schema before
restoring production credentials.
