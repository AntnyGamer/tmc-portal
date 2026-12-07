# Membership intake

The public website accepts passwordless applications. Applicants verify their email before an administrator reviews their submission in **Membership applications**. The portal stores application details, recorded terms and privacy consent, referral information and decisions. The current accepted Terms version is `2026-11-28-v8` and the Privacy Policy version is `2026-11-28`. Applicants must be 13 or older; those under 18 attest parental permission before approval; the applicant’s attestation is retained, not treated as independently verified permission. Media authorization is separate.

Approval creates a portal account and sends a 24-hour activation code; the member creates one password on activation. The portal checks existing portal accounts by email and uses referral information submitted through its own application. Wix Contacts synchronization is separate from approval.

## Configuration

- `TMC_PORTAL_APPLICATIONS_ENABLED=true` enables the production application. A disabled or unavailable portal returns HTTP 503.
- `TMC_APPLICATION_TURNSTILE_SITE_KEY` and `TMC_APPLICATION_TURNSTILE_SECRET` configure the public-domain Turnstile widget; the secret remains server-side.
- `WIX_CONTACT_SYNC_API_KEY` manages contacts and submits the backend-only Wix form **Member Submission** for an explicit newsletter opt-in. The form uses single confirmation and does not require a separate Wix account or popup. Contact creation and labels are independent of subscription status. Missing contact fields are filled without replacing populated contact information or writing system subscription fields. Terms and decision records remain in the portal. Unchecked boxes leave marketing preferences unchanged.
- Keep the existing Resend sender, `PUBLIC_BASE_URL` and `SESSION_KEY`. Preview and nonproduction environments cannot send real application deliveries or modify Wix records.

## Operations

The application worker delivers verification, acknowledgment, activation, onboarding, contact updates and explicit newsletter opt-ins. Administrators can review applicants awaiting email verification in Membership applications. For approved members, the member roster offers the application email types that are valid for that account, shows whether each was sent, and provides send/resend controls. Resends use a fresh delivery generation; verification and activation links/codes receive a refreshed 24-hour expiry. A five-minute per-message cooldown limits repeat sends, and in-flight automatic retries cannot be manually resent. Review delayed or failed deliveries in administrator Diagnostics. Investigate the current provider state before retrying: do not replay an uncertain newsletter submission or overwrite a newer unsubscribe.

For a portal outage, pause intake if necessary without deleting existing submissions. Verified applications, administrator review and delivery work remain available on a compatible portal release. Preserve the database when rolling back. Restore a compatible portal release to resume applications.

The Member roster lists active members and leadership, with names, roles and membership dates, for administrators and existing membership managers. Volunteers and private contact details are excluded.

Wix forms, contacts, email campaigns and the blog remain independent of portal accounts.


## Website analytics and consent reconciliation

The portal emits the website analytics receipt only for the first successful email verification. Enable TMC_WEBSITE_ANALYTICS_ENABLED=true only on the approved production portal after the replacement site collector is live. It needs the same TMC_WEBSITE_EDITOR_KEY as the website. Preview runs ignore it. The receipt carries a random nonce, timestamp, and whether independent consent storage recorded a new subscription. The website validates the signature and its own analytics choice before collection. No applicant fields or verification token are sent to Google.

Use scripts/ops/newsletter-reconcile.py for a read-only reconciliation in a private local folder. Prepare complete UTF-8 CSV exports with these normalized columns:

- Wix contacts use email, status, verified_opt_in. Set verified_opt_in to true only when the consent record supports it.
- Resend contacts use email and unsubscribed.
- Resend suppressions use email. Include manual, bounced and complained entries.
- Portal verified consent uses email and status. If the consent table has no records, supply a header-only CSV. Keep announcement-email preferences out of this file.

Run python scripts/ops/newsletter-reconcile.py --wix wix.csv --contacts resend-contacts.csv --suppressions resend-suppressions.csv --portal portal-consent.csv. The script returns aggregate counts for review and has no import or send function. Resolve unknown status and duplicate evidence before any authorized migration. Every exclusion applies even when a separate system has opt-in evidence.
