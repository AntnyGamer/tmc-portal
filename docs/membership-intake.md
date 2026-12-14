# Membership intake

The public website accepts passwordless applications. Applicants verify their email before an administrator reviews their submission in **Membership applications**. The portal stores application details, recorded terms and privacy consent, referral information and decisions. The current accepted Terms version is `2026-11-28-v8` and the Privacy Policy version is `2026-11-28`. Applicants must be 13 or older; those under 18 attest parental permission before approval; the applicant’s attestation is retained, not treated as independently verified permission. Media authorization is separate.

Approval creates a portal account and sends a 24-hour activation code; the member creates one password on activation. The portal checks existing portal accounts by email and uses referral information submitted through its own application.

## Configuration

- `TMC_PORTAL_APPLICATIONS_ENABLED=true` enables the production application. A disabled or unavailable portal returns HTTP 503.
- `TMC_APPLICATION_TURNSTILE_SITE_KEY` and `TMC_APPLICATION_TURNSTILE_SECRET` configure the public-domain Turnstile widget; the secret remains server-side.
- The portal records newsletter consent locally after email verification. An unchecked opt-in leaves existing consent unchanged.
- Keep the existing Resend sender, `PUBLIC_BASE_URL` and `SESSION_KEY`. Preview and nonproduction environments cannot send real application deliveries.

## Operations

Administrator Diagnostics separates the application email queue from newsletter confirmation. Paused automatic acknowledgments and onboarding messages are excluded. Manual onboarding resends remain monitored.

- Diagnostics shows **Newsletter confirmation queue**. When website signup is enabled and configured, it flags unexpired, unsent confirmations that have exhausted retries or waited over ten minutes. Completed requests, active sends, suppressed addresses and existing subscriptions are excluded. A clear queue does not guarantee inbox delivery.
The application worker delivers verification, acknowledgment, activation, and onboarding. Administrators can review applicants awaiting email verification in Membership applications. For approved members, the member roster offers the application email types that are valid for that account, shows whether each was sent, and provides send/resend controls. Resends use a fresh delivery generation; verification and activation links/codes receive a refreshed 24-hour expiry. A five-minute per-message cooldown limits repeat sends, and in-flight automatic retries cannot be manually resent. Review delayed or failed deliveries in administrator Diagnostics. Investigate the current provider state before retrying: do not replay an uncertain newsletter submission or overwrite a newer unsubscribe.

For a portal outage, pause intake if necessary without deleting existing submissions. Verified applications, administrator review and delivery work remain available on a compatible portal release. Preserve the database when rolling back. Restore a compatible portal release to resume applications.

The Member roster lists active members and leadership, with names, roles and membership dates, for administrators and existing membership managers. Volunteers and private contact details are excluded.

## Website analytics and consent reconciliation

The portal emits the website analytics receipt only for the first successful email verification. Enable TMC_WEBSITE_ANALYTICS_ENABLED=true only on the approved production portal after the replacement site collector is live. It needs the same TMC_WEBSITE_EDITOR_KEY as the website. Preview runs ignore it. The receipt carries a random nonce, timestamp, and whether independent consent storage recorded a new subscription. The public verification page posts the receipt to a hidden frame on the website. The website validates the signature, checks analytics consent and records a single use. The standard Google tag runs only in the website frame and emits the eligible outcomes. The portal loads no Google script and sends no applicant data to Google.

Before an authorized audience import or broadcast, read current Resend contact unsubscribe and suppression status and apply those exclusions before adding anyone. Use a Resend Broadcast with the provider unsubscribe placeholder. Treat the independent consent store as the evidence record, and keep provider exclusions sticky. The production-only Resend callback records signed contact.updated withdrawals in the independent store without sending email or reinstating subscribers. To activate after approval, configure https://portal.themoralcoalition.org/api/newsletter/resend-events for contact.updated in Resend and store its signing secret in TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET. Verify the provider delivery log and the stored withdrawal with an approved test before depending on it. Until that verification, record each withdrawal in both systems. Apply provider-side suppression immediately if delivery is at issue, and review changes from both systems before each broadcast. Skip the broadcast if either system cannot be checked. A later membership opt-in must never clear a previous withdrawal. Keep any private exports out of Git and prevent stale imports from overwriting the provider's preference state.

## Website Management transport

Production forwards only to the separate website editor at 127.0.0.1:4174. A portal preview can forward only over /run/tmc-website-editor-preview/editor.sock. Preserve the preview network sandbox. Use a separate service account, a fixture database, and an independent randomly generated service key on the website preview and portal preview. Keep the socket group restricted to the portal preview user. The navigation buttons start disabled and enable after the authenticated editor returns the readiness response. The portal checks administrator access on readiness and on every forwarding request, including uploads. Publishing, uploading, and restoring website content operate on SQLite and the website upload directory.
