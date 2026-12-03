# Membership intake

The public website accepts passwordless applications. Applicants verify their email before an administrator reviews their submission in **Membership applications**. The portal stores application details, recorded terms and privacy consent, referral information and decisions. The current accepted Terms version is `2026-11-28-v8` and the Privacy Policy version is `2026-11-28`. Applicants must be 13 or older; those under 18 attest parental permission, before approval; the applicant’s attestation is retained, not treated as independently verified permission. Media authorization is separate.

Approval creates a portal account and sends a 24-hour activation code; the member creates one password on activation. Historical Wix associations and referrals are retained for existing account recovery and duplicate prevention, but Wix no longer reviews applications or automatically provisions members.

## Configuration

- `TMC_PORTAL_APPLICATIONS_ENABLED=true` enables the production application. A disabled or unavailable portal returns HTTP 503 and never activates the retired Wix signup.
- `TMC_APPLICATION_TURNSTILE_SITE_KEY` and `TMC_APPLICATION_TURNSTILE_SECRET` configure the public-domain Turnstile widget; the secret remains server-side.
- `WIX_MEMBERSHIP_API_KEY` is read-only access for historical account matching and referral recovery.
- `WIX_CONTACT_SYNC_API_KEY` manages contacts and submits the backend-only Wix form **Member Submission** for an explicit newsletter opt-in. The form uses single confirmation and does not require a separate Wix account or popup. Contact creation and labels are independent of subscription status. Missing contact fields are filled without replacing populated contact information or writing system subscription fields. Terms and decision records remain in the portal. Unchecked boxes leave marketing preferences unchanged.
- Keep the existing Resend sender, `PUBLIC_BASE_URL` and `SESSION_KEY`. Preview and nonproduction environments cannot send real application deliveries or modify Wix records.

## Operations

The application worker delivers verification, acknowledgment, activation, onboarding, contact updates and explicit newsletter opt-ins. Review delayed or failed deliveries in administrator Diagnostics. Investigate the current provider state before retrying: do not replay an uncertain newsletter submission or overwrite a newer unsubscribe.

For a portal outage, pause intake if necessary without deleting existing submissions. Verified applications, administrator review and delivery work remain available on a compatible portal release. Preserve the database and historical association tables when rolling back. Keep the Wix signup passwordless and restore a compatible portal release to resume applications.

The Member roster lists active members and leadership, with names, roles and membership dates, for administrators and existing membership managers. Volunteers and private contact details are excluded.

Other Wix forms, contacts, email campaigns, blog and existing member records remain intact.
