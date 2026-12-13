# Membership intake

The public website accepts passwordless applications. Applicants verify their email before an administrator reviews their submission in **Membership applications**. The portal stores application details, recorded terms and privacy consent, referral information and decisions. The current accepted Terms version is `2026-11-28-v8` and the Privacy Policy version is `2026-11-28`. Applicants must be 13 or older; those under 18 attest parental permission before approval; the applicant’s attestation is retained, not treated as independently verified permission. Media authorization is separate.

Approval creates a portal account and sends a 24-hour activation code; the member creates one password on activation. The portal checks existing portal accounts by email and uses referral information submitted through its own application. Wix Contacts synchronization is separate from approval.

## Configuration

- `TMC_PORTAL_APPLICATIONS_ENABLED=true` enables the production application. A disabled or unavailable portal returns HTTP 503.
- `TMC_APPLICATION_TURNSTILE_SITE_KEY` and `TMC_APPLICATION_TURNSTILE_SECRET` configure the public-domain Turnstile widget; the secret remains server-side.
- With `TMC_WEBSITE_CONTACTS_MODE=portal`, the portal records consent locally and skips Wix contact and newsletter jobs. Intake works without a Wix key. Switch only after reconciling consent and suppression records.
- In the default Wix mode, `WIX_CONTACT_SYNC_API_KEY` manages contacts and submits the backend-only Wix form **Member Submission** for an explicit newsletter opt-in. The form uses single confirmation and does not require a separate Wix account or popup. Contact creation and labels are independent of subscription status. Missing contact fields are filled without replacing populated contact information or writing system subscription fields. Terms and decision records remain in the portal. Unchecked boxes leave marketing preferences unchanged.
- Keep the existing Resend sender, `PUBLIC_BASE_URL` and `SESSION_KEY`. Preview and nonproduction environments cannot send real application deliveries or modify Wix records.

## Operations

Administrator Diagnostics separates the application email queue from contact delivery. Paused automatic acknowledgments and onboarding messages are excluded. Manual onboarding resends remain monitored.

- Portal mode shows **Newsletter confirmation queue**. When website signup is enabled and configured, it flags unexpired, unsent confirmations that have exhausted retries or waited over ten minutes. Completed requests, active sends, suppressed addresses and existing subscriptions are excluded. No queue issues does not guarantee inbox delivery.
- Wix mode shows **Wix contact integration**. No queue issues means the key is configured and no failed or overdue Wix jobs were detected. The check makes no external request and cannot validate the key.

The application worker delivers verification, acknowledgment, activation, onboarding, contact updates and explicit newsletter opt-ins. Administrators can review applicants awaiting email verification in Membership applications. For approved members, the member roster offers the application email types that are valid for that account, shows whether each was sent, and provides send/resend controls. Resends use a fresh delivery generation; verification and activation links/codes receive a refreshed 24-hour expiry. A five-minute per-message cooldown limits repeat sends, and in-flight automatic retries cannot be manually resent. Review delayed or failed deliveries in administrator Diagnostics. Investigate the current provider state before retrying: do not replay an uncertain newsletter submission or overwrite a newer unsubscribe.

For a portal outage, pause intake if necessary without deleting existing submissions. Verified applications, administrator review and delivery work remain available on a compatible portal release. Preserve the database when rolling back. Restore a compatible portal release to resume applications.

The Member roster lists active members and leadership, with names, roles and membership dates, for administrators and existing membership managers. Volunteers and private contact details are excluded.

Wix forms, contacts, email campaigns and the blog remain independent of portal accounts.


## Website analytics and consent reconciliation

The portal emits the website analytics receipt only for the first successful email verification. Enable TMC_WEBSITE_ANALYTICS_ENABLED=true only on the approved production portal after the replacement site collector is live. It needs the same TMC_WEBSITE_EDITOR_KEY as the website. Preview runs ignore it. The receipt carries a random nonce, timestamp, and whether independent consent storage recorded a new subscription. The public verification page posts the receipt to a hidden frame on the website. The website validates the signature, checks analytics consent and records a single use. The standard Google tag runs only in the website frame and emits the eligible outcomes. The portal loads no Google script and sends no applicant data to Google.

Use scripts/ops/newsletter-reconcile.py for a read-only reconciliation in a private local folder. Prepare complete UTF-8 CSV exports with these normalized columns:

- Wix contacts use email, status, verified_opt_in. Set verified_opt_in to true only when the consent record supports it.
- Resend contacts use email and unsubscribed.
- Resend suppressions use email. Include manual, bounced and complained entries.
- Portal verified consent uses email and status. If the consent table has no records, supply a header-only CSV. Keep announcement-email preferences out of this file.

Run python scripts/ops/newsletter-reconcile.py --wix wix.csv --contacts resend-contacts.csv --suppressions resend-suppressions.csv --portal portal-consent.csv. The script returns aggregate counts for review and has no import or send function. With explicit owner approval, add --retain-current-wix-subscribers to carry current subscribed records when a historical consent date is unavailable. Keep those dates blank and retain the owner's decision as a separate source. Confirm known exclusions and unexpected values before any authorized migration. Every exclusion applies even when a separate system has opt-in evidence.

Before an authorized audience import or broadcast, read current Resend contact unsubscribe and suppression status and apply those exclusions before adding anyone. Use a Resend Broadcast with the provider unsubscribe placeholder. Treat the independent consent store as the evidence record, and keep provider exclusions sticky. The production-only Resend callback records signed contact.updated withdrawals in the independent store without sending email or reinstating subscribers. To activate after approval, configure https://portal.themoralcoalition.org/api/newsletter/resend-events for contact.updated in Resend and store its signing secret in TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET. The callback also requires TMC_WEBSITE_CONTACTS_MODE=portal. Verify the provider delivery log and the stored withdrawal with an approved test before depending on it. Until that verification, record each withdrawal in both systems. Apply provider-side suppression immediately if delivery is at issue, and review changes from both systems before each broadcast. Skip the broadcast if either system cannot be checked. A later membership opt-in must never clear a previous withdrawal. Keep any private exports out of Git and prevent stale imports from overwriting the provider's preference state.

## Website Management transport

Production forwards only to the separate website editor at 127.0.0.1:4174. A portal preview can forward only over /run/tmc-website-editor-preview/editor.sock. Preserve the preview network sandbox. Use a separate service account, a fixture database, and an independent randomly generated service key on the website preview and portal preview. Keep the socket group restricted to the portal preview user. The navigation buttons start disabled and enable after the authenticated editor returns the readiness response. The portal checks administrator access on readiness and on every forwarding request, including uploads. Publishing, uploading, and restoring website content operate on SQLite and the website upload directory.
