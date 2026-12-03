# Oracle PostgreSQL migration and encrypted R2 backups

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
Use a private Cloudflare R2 Standard bucket, with public access disabled, a
bucket-scoped Object Read & Write token, and a lifecycle rule expiring objects
under the backup prefix after 30 days. Check account-wide storage and request
usage against the free-tier allowance before activating. OCI Object Storage is
also off-instance, but R2 avoids coupling both primary storage and backups to
one provider. Do not use Google Drive.

On a separate trusted machine, generate a GPG recovery key with encryption
capability. Export only the public key to Oracle. Keep the secret key and
passphrase securely off the VM, with a tested secondary recovery copy. Never put
them in GitHub, logs, or chat. Separately preserve the portal's deployment
configuration and secrets in an encrypted off-instance recovery copy; a
PostgreSQL dump alone does not restore the application or its session key.

Create an unprivileged system account tmc-backup. Install the PostgreSQL 18
client, GnuPG, rclone and util-linux. Set up /var/lib/tmc-backup/gnupg (0700)
owned by that account and import the public recovery key there. Configure a
named rclone S3 remote for Cloudflare R2 using its account endpoint and scoped
credentials. Store the rclone config and PostgreSQL service configuration under
/etc/tmc-backup with access limited to root and the backup service account.
Use a dedicated database backup role with CONNECT and read permissions on all
portal tables and sequences; verify a complete dump works, including any
future schema changes. Keep the database password in a service-owned 0600
PGPASSFILE, not in an argument or repository.

Example /etc/tmc-backup/backup.env (replace placeholders locally):
```ini
PGSERVICE=tmc-backup
PGSERVICEFILE=/etc/tmc-backup/pg_service.conf
PGPASSFILE=/etc/tmc-backup/pgpass
BACKUP_RECIPIENT_FINGERPRINT=FULL_RECOVERY_PUBLIC_KEY_FINGERPRINT
BACKUP_RCLONE_CONFIG=/etc/tmc-backup/rclone.conf
BACKUP_REMOTE=r2:private-bucket/postgresql
```

Install scripts/ops/backup-postgres.sh as root-owned
/opt/tmc-backup/backup-postgres.sh. Install the two unit files from ops/systemd
under /etc/systemd/system. Run systemctl daemon-reload and start the service
manually before enabling its timer. The service uses a private systemd runtime directory for dump scratch files,
which is removed when the service stops (including after a crash). Check that
its filesystem has room for a complete compressed dump before starting. A successful service exit means a dump was
encrypted, uploaded and the exact encrypted bytes were downloaded and compared.
It does not establish that the recovery key or full restoration works. Verify
an actual restore before enabling automatic backups. Check the timer and service
journal for failures; monitor backup freshness externally. Set the timer only
after the manual backup succeeds and verify it runs on schedule.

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
- https://developers.cloudflare.com/r2/pricing/
- https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- https://rclone.org/s3/#cloudflare-r2
