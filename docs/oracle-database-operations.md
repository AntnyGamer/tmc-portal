# Oracle PostgreSQL operations and encrypted Drive backups

## Database configuration

Use PostgreSQL 18 with local loopback access, SCRAM authentication
and a dedicated non-superuser portal role. Do not expose port 5432
or disable TLS verification for remote database connections.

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
must be tmc_portal. Do not leave any SSH authorized key for this account.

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
immediately before each delete. Retention is scoped to the archive's database;
unrelated files are never selected. Failed upload or readback
prevents rotation. The uploader caps each archive at 16 MiB and fails
closed if the limit is reached; monitor size and adjust after review.

Run systemctl daemon-reload and manually start tmc-db-backup.service before
enabling tmc-db-backup.timer. A successful service exit verifies the encrypted
upload, not decryptability; rehearse recovery separately. The timer runs every
three hours with 15-day retention (roughly 52 MB at the observed encrypted archive size).
Monitor timer failures and backup freshness externally.

Install the reviewed 60-backup-retry.conf from each backup service's
directory under ops/systemd into the matching .service.d directory in
/etc/systemd/system. Replace any older drop-in at that path; a Git release
does not update installed units. The policy allows six starts in 15 minutes,
including successful scheduled, deployment and manual backups, and retries
failed services after two minutes. The shorter window avoids an hour-long
lockout when two healthy backups precede a deployment. It still throttles
repeated failures.

When updating these units, stop the deployment and backup timers, wait for
active jobs to finish, install the reviewed root-owned drop-ins, verify the
units and reload systemd. Check the effective settings with
systemctl show tmc-db-backup.service tmc-config-backup.service -p StartLimitIntervalUSec -p StartLimitBurst -p Restart -p RestartUSec.
Verify a new successful run of each backup before resuming the timers.
If a service remains rate-limited, investigate and wait for the interval
to expire; never reset counters repeatedly or bypass the pre-deployment backup.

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
falls below the safeguard, or Linux reports memory pressure or swap activity.
Missing pressure or swap readings also trigger release. The worker sets a
one-second exit deadline when sending its release report. The parent terminates a
non-reporting child and escalates a stuck termination after five seconds. It
retries no sooner than five minutes after exit/failure, only while enabled.
Disabling the preference, revoking owner
authorization, database verification failure, or portal shutdown stops the
reservation. The portal receives no elevated operating-system privileges.
Diagnostics reports host RAM usage, allocated buffers and the worker's anonymous
resident memory. CPU and RAM history uses one-minute samples, retains up to
seven days and resets on portal restart. Network rates exclude loopback.
Database round-trip time includes connection acquisition and is sampled only
when the pool is not busy; pool counts are current.
A sudden severe memory shortage can still affect the portal service (the live
systemd unit uses OOMPolicy=stop). Do not treat this optional mode as
provider-verified or guaranteed to prevent reclamation.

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
SSH connection is required. The deployer builds unprivileged, requires a newly
verified database backup, checks main again after the backup, switches the release
pointer and rolls back on failed health checks. Recreate the API credential on recovery; it is
not included in backups. Database schema changes must be backward-compatible.
Cloudflare Worker and installed infrastructure-script changes still require
operator review. Merge the new database-backup marker check into the installed
/opt/tmc-deploy/deploy.sh, retaining host-specific CI handling, verified release
retention and rollback logic. Do not replace a customized installed script
with the repository template wholesale.

## Node.js runtime upgrades

The exact tested Node.js release is defined in `.node-version`. Both
verification CI and preview builds read that file. The package engine range
expresses the supported Node release line and minimum secure version; it
does not need to change for every patch. All host templates use the stable
root-managed path `/opt/tmc-node/current/bin`, not a versioned executable
path. The production deployer checks that the actual runtime matches the
approved commit's `.node-version` before installing its dependencies.

For a fresh host installation, install the official Linux ARM64 distribution
matching `.node-version` side by side with the old runtime. Verify its
signed SHA-256 manifest and `node --version`. Keep the installation and
`/opt/tmc-node` root-owned and non-writable by service accounts. Create the
root-owned `/opt/tmc-node/current` symlink to the verified installation.
Review and update the installed root-owned `/opt/tmc-deploy/deploy.sh`,
production `tmc-portal.service` unit and drop-ins (including executable
and PATH entries), preview controller and service units, and both backup
service units and their installed scripts under `/opt/tmc-backup` to use the
stable path. These installed files are not
automatically replaced when a Git commit deploys. Never install scripts
from an untrusted PR. Verify units with `systemd-analyze verify` and
reload systemd.

For future upgrades, change `.node-version` in the repository and install
the matching verified runtime alongside the previous one. In a controlled
maintenance window, stop the deployment and preview reconcile timers,
wait for active deploy/backup jobs to finish, and coordinate service
restarts. Atomically replace the root-owned symlink (create a new symlink
in the same directory and rename it over `current` with `mv -T`).
Confirm the new executable is available to the service accounts, restart
production and preview services, check both health endpoints, and verify
database/configuration backups. Verify the running processes use the
expected executable. Re-enable timers only after checks pass. Roll back
by restoring the previous symlink and restarting services if checks fail;
retain the previous runtime and service configuration until recovery is
verified. On a replacement host, recreate the symlink from the recorded
release's `.node-version` before restoring services.

Database and configuration archives use distinct private Drive backup tags,
encrypted to the offline recovery key every three hours, with 15-day retention.
Configuration backup includes only the explicit service and credential allowlist,
not private SSH or recovery keys. The known website and Discord environment files,
their service drop-ins and the backup retry policy are included when installed.
Merge these optional paths into /opt/tmc-backup/backup-config.sh without removing
host-specific website, preview or release-retention recovery entries. They remain
encrypted to the same offline recovery key and uploaded to the existing private
Drive folder. Store the recovery key and passphrase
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
