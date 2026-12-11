# Website management

Portal administrators can open Website management from the main navigation. The dashboard links to the website editor, article manager and form inbox. The editor owns website content and publication. Portal PostgreSQL owns verified newsletter consent, email scheduling and event registration.

## Resend and subscriber consent

Keep the existing website contact sender configured. Provision a separate Resend sending-access key restricted to the verified TMC sending domain for the portal. Supply it as `RESEND_API_KEY` with the approved `EMAIL_FROM` identity. The website contact key was unable to read account usage, contacts, broadcasts or suppressions during the production inspection. That result does not verify or invalidate its sending permissions. The account owner can confirm plan limits, remaining quota and enabled features in Resend before enabling portal delivery.

The portal sender also makes the existing transactional email queues eligible to run. Review pending membership and notification work when configuring that sender.

Use the existing portal consent mode. Review authorized Wix, Resend contacts, provider suppressions and portal consent exports with `scripts/ops/newsletter-reconcile.py`. Resolve existing exclusions before the first campaign. Set up the Resend webhook at `https://portal.themoralcoalition.org/api/newsletter/resend-events` with `contact.updated`, `suppression.added`, `email.suppressed`, `email.delivered`, `email.bounced`, `email.failed` and `email.complained`. Store its signing secret as `TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET`. For delivery, set `TMC_CAMPAIGN_POSTAL_ADDRESS` to the organization's mailing address and enable `TMC_EMAIL_CAMPAIGNS_ENABLED`.

Campaigns use the existing Resend email transport. Resend requires full account access for creating native broadcasts and managing contacts. A portal campaign sends to a frozen, deduplicated set of verified subscribers after an administrator confirms the count. The worker rechecks local exclusions and recipient filters before every send. Resend applies its account suppressions as well. The portal keeps explicit one-click unsubscribe links and accepts signed exclusion events. Email from the campaign composer is always subscription-based. Existing notification tools handle essential portal communications.

Each campaign can target up to 1,000 subscribers. The worker sends gradually, backs off on account rate limits, and retries with the same provider idempotency key and content. You can cancel a campaign until its first provider attempt. An ambiguous attempt that is too old or would use different content is marked for review. Reconcile an ambiguous send against the Resend delivery log before any follow-up. Use the test button to send a single example to the signed-in administrator's verified email after approval. Subscriber exports contain private addresses and should stay in authorized storage.

The portal uses its own subscriber consent records and signed provider exclusion events. No full-access Resend management credential or contact synchronization is needed for campaign delivery.

Open **Email campaigns → Newsletter subscriptions** to review or export consent records, including withdrawals and suppressions. This directory shows the Portal's newsletter records. The member roster and Wix contact list do not confer newsletter consent.

Keep Resend open and click tracking off unless the organization has agreed to use it. If enabled in Resend, subscribe the webhook to `email.opened` and `email.clicked` and set `TMC_CAMPAIGN_ENGAGEMENT_EVENTS=true`. The dashboard represents provider-reported events.

## Standalone signup and article emails

Set `TMC_NEWSLETTER_SIGNUP_ENABLED=true` when portal email delivery and the shared website editor key are ready. Add the Newsletter signup element to a page in the website editor and publish it. The website uses its existing Turnstile configuration for signup. The portal sends a one-hour confirmation link. Re-subscription requires fresh confirmation after a recorded withdrawal. Provider and portal suppressions take precedence.

Open an article's **Prepare newsletter campaign** action in the article manager. The editor supplies the saved title, summary, cover and canonical link. Customize the message, choose recipients, preview, and explicitly confirm delivery. The worker waits for the selected version to publish and for the canonical page to respond. A campaign stops waiting after 48 hours and shows recipients requiring review. The portal prevents a second queued or completed campaign for the same article.

## GA4

Find the numeric property ID in GA4 Admin for the property with the `G-ZEL3RRECJP` web stream. Enable Google Analytics Data API in the service account's Google Cloud project and give a dedicated service account Viewer access to that property. Install its credential JSON in the portal's protected runtime configuration as `TMC_GA4_SERVICE_ACCOUNT_JSON`, and configure `TMC_GA4_PROPERTY_ID`. The reporting client requests `analytics.readonly`. GA4's visitors, results and attribution reflect existing site privacy choices. Empty or thresholded reports are shown as such. The existing conversion consent remains in effect for standalone newsletter verification.

## Public events and automations

For public guest registration, provision a Turnstile site key and secret for `portal.themoralcoalition.org` as `TMC_EVENT_TURNSTILE_SITE_KEY` and `TMC_EVENT_TURNSTILE_SECRET`. Enable `TMC_PUBLIC_EVENT_REGISTRATION` once the portal sender and security check are ready. In **Events → Manage event → Registration & attendees**, choose whether guests can register, whether registration is required, and set an optional deadline. If the local deadline occurs twice during a daylight saving change, choose its first or second occurrence. Set the shared capacity in **Edit event**. A guest RSVP only reserves a place after confirmation. Portal and guest responses share the same event capacity. A verified member who uses their portal RSVP takes over any guest place tied to the same address.

New automation rules start disabled. Enable a rule after choosing its trigger, action, audience and optional delay. Existing membership and inactivity messages continue through their current jobs. Configured emails send only to active administrators who enabled announcement email and require `TMC_AUTOMATION_EMAIL_ENABLED=true`. Member-targeted follow-ups are portal notifications. Disable an automation to stop its pending executions. History lists completed, skipped, failed and uncertain jobs. Website form and article triggers require the updated website release.

## Release and backup

Both deployments can roll forward independently. The portal shows an unavailable state when the old website lacks a new management endpoint. Signup requires both releases. The previous website ignores the optional registration field in the public events feed. Production email jobs, public guest registration, and reporting credentials stay separate from previews.

New portal tables are created additively at startup. The existing PostgreSQL dump covers the database, including new tables, when its backup role retains read access. Confirm a post-deploy backup in the existing encrypted backup system before relying on it. Rolling back code leaves the tables in place. Keep the same portal signing key across compatible releases so emailed verification and cancellation links remain usable.
