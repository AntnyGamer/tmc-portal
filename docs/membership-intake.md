# Membership intake rollout

Keep `TMC_PORTAL_APPLICATIONS_ENABLED=false` until the Wix site and the portal are ready for the same cutover. The database changes add tables for applications and deliveries. The existing Wix review and approval sync use their current credentials and cutoff. Portal credentials, permissions, member activity and activation history stay in their existing tables.

The public application verifies email before creating a review item. An administrator can approve or block it in **Membership applications → Portal applications**. Applicants under 18 attest that they have parental or guardian permission. An administrator separately confirms permission before approval. This confirmation applies to membership only. Any media authorization is handled separately. Approval creates a passwordless portal account with the existing one-time activation flow. Members sign in and activate by selecting or typing their name. The public picker shows each active person's name and account number. When a name is shared, select the matching account number or enter it along with the name. The activation email includes that number. Email addresses and activation status stay out of the picker. **Legacy Wix applications** remains available in the same tool. Current portal members can keep signing in and use the existing administrator-assisted password reset.

The database migration lets two people have the same name and rank. It retains their records and primary keys and adds an index for typed-name lookup. Before approving a same-name application, confirm that it belongs to a different person. An approved application cannot reuse a portal email already on file.

## Configuration

- Keep `WIX_MEMBERSHIP_API_KEY`, `WIX_APPLICATION_REVIEW_API_KEY` and `WIX_MEMBERSHIP_SYNC_FROM` for the legacy flow. The new review also needs the existing Wix member read access to detect a duplicate or blocked Wix membership before approval.
- Configure a managed Cloudflare Turnstile widget for `www.themoralcoalition.org` and `themoralcoalition.org`. Set `TMC_APPLICATION_TURNSTILE_SITE_KEY` and store `TMC_APPLICATION_TURNSTILE_SECRET` only in the production portal’s server environment.
- Store `WIX_CONTACT_SYNC_API_KEY` as a separate server-side Wix key with Contacts read and modify permissions. The worker attaches existing Wix label keys by contact ID. It creates a Wix contact by email only when an existing contact cannot be found. It keeps prior Wix contact fields, unrelated labels and subscription states.
- Use the existing Resend credentials and sender, canonical `PUBLIC_BASE_URL` and stable `SESSION_KEY`. Verification links and activation codes issued by this version depend on that key, just like the existing portal activation flow.
- Preview branches and nonproduction processes keep the public intake and the external delivery worker disabled. Use an isolated database, test Turnstile values and stub Wix/Resend endpoints in automated tests. Use an operator-controlled isolated environment for any real-provider preview.

## Release gates

1. Use the unpublished Wix Studio Two draft saved at Site History revision `333`. The import and a fresh export confirmed the signup code and Privacy Policy. Full Wix lint and type validation was bypassed. Validate the draft at mobile and desktop widths and confirm the Turnstile callback, successful and failed submits, recovery from a terminal verification delivery failure, and verification links in an isolated environment. Verify portal approval for adults and minors, activation, existing sign-in, password recovery, referrals, and a recovery path for approved Wix applicants outside the legacy provisioning cutoff.
2. Complete the newsletter consent handoff before enabling public intake. The draft captures a separate opt-in. Wix Contacts synchronization currently makes zero marketing writes. The Wix marketing-consent upsert contract exposes no revision precondition. Use a Wix-owned explicit confirmation flow or another verified approach that cannot restore an unsubscribe using stale consent. Confirm campaign audiences and the published privacy wording before cutover. The active Wix baseline uses Terms version `2026-11-28-v8` and the November 28, 2026 Privacy Policy. Keep the portal’s recorded versions aligned with the versions published for intake.
3. Check the global Wix login widget, legacy member page bookmarks and blog interactions. Confirm the migration preserves every essential member feature and existing Wix operations that still depend on member events. The new flow sends one acknowledgment and one onboarding email after three days. Verify its wording and decide how to preserve the existing Wix CRM follow-up task for newly approved portal applicants.
4. Verify encrypted database backup and recovery using the existing Oracle procedure. Record the current deployed portal and published Wix revisions. Merge only after approval. Wait for the exact main SHA to pass the Oracle release gate, and verify the portal has deployed while the intake flag is off.
5. After approval to publish, check for any later edits on the Wix draft and publish the verified draft with intake still off. Verify the existing signup path and portal links. Enable the portal flag and restart the portal. Run the approved smoke checks, then monitor application delivery and the legacy queue. Keep Wix Contacts, Email Marketing, all existing automations and the legacy review and provisioning paths during transition.

## Incident response and rollback

1. Set `TMC_PORTAL_APPLICATIONS_ENABLED=false` and restart the portal. The Wix form uses the legacy signup only after receiving an explicit disabled response from the server. Missing credentials during an enabled rollout produce an unavailable state.
2. If the portal is unreachable, restore the prior Wix signup revision and verify it before republishing with approval. Existing browsers with the draft open should reload the page.
3. Keep the new portal release running long enough to process verified submissions and outstanding delivery. The intake flag leaves verification, administrative decisions and the queue worker running. If an application issue requires rolling the portal binaries back, keep the new PostgreSQL tables and preserve the application rows for recovery. Prefer a build with the numbered name picker once there are accounts with the same name. Older builds display those choices identically and cannot process outstanding applications. Point the existing Oracle release drop-in to the last healthy compatible release, reload systemd, restart `tmc-portal.service` and check both local and external health. Keep the deployment timer on the intended release according to the Oracle release process. Restore a compatible portal build to resume outstanding work.
4. Review failed delivery in administrator Diagnostics and the portal service journal. The following read-only query lists failures and overdue work without applicant contact information. Investigate the last error and current Wix state before retrying. Email retry windows preserve provider idempotency. An expired activation can use the existing administrator reissue flow after verifying member identity.

```sql
SELECT kind, attempts, run_at, expires_at, failed_at, last_error
FROM membership_delivery
WHERE sent_at IS NULL AND (failed_at IS NOT NULL OR run_at < NOW() - INTERVAL '10 minutes')
ORDER BY run_at;
```

General and event inquiries, Wix form history, Members Area redirects, the gallery and finance cleanup are outside this intake release. Keep their current public paths and applications while their dependencies are verified.
