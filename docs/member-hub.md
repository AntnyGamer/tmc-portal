# TMC member hub

## Access and management

Settings are saved to the individual account. System appearance follows the device theme; the optional time-zone preference changes displayed timestamps and the event calendar, and defaults new event and poll scheduling to that zone without changing existing schedules or date-only deadlines. Task deadline editing remains in device time. Members can change their personal password in Account & Security after confirming the current one; the change signs out all devices and clears push subscriptions, which must be enabled again. Email preferences and member history are retained.

All active portal accounts can open the hub. It uses the existing sign-in areas, accounts, display preferences, assignment workflow, announcement acknowledgments, and Drive access rules. The dashboard shows actionable items from those existing systems and from the new events and opportunity sections.

| Section | Leadership roles with management access |
| --- | --- |
| Events and attendance | Events Director |
| Volunteer opportunities, approvals, and hours | Volunteer Coordinator |
| Recruitment campaigns, referral verification, membership dates, and recognition | Chief Membership Officer, Membership Director |
| Polls and feedback moderation | Chief Communications Officer, Communications Director |

Administrators, the President, Vice President, and Executive Director can manage all four sections. The portal reads current roles and account status for each request. Event, opportunity, and poll audiences can be Everyone, Leadership, or Members & volunteers. Everyone means signed-in portal accounts. Public calendar publication is a separate control for events.

Confirming a volunteer signup can create one existing-style personal assignment. The signup deadline controls registration. An organizer can add a separate assignment deadline through the existing task tools. Withdrawing or archiving a signup preserves any assignment already created. Use the assignment controls to change or remove that assignment. Event organizers can mark attendance once an event has started.

The contribution history shows a member’s completed assignments, completed recurring goals, attendance, verified volunteer time, and verified referrals. The portal records a start date on code activation. Membership leadership can record existing members’ start dates from verified organizational records. Cards and history show the start date when one is on file. Optional anniversary and contribution recognition are visible in the member’s own history.

Cards can be printed or saved as PDFs using the browser print dialog. Membership IDs are eight characters. The verification link reports current status and the signed ID. Cards issued with either ID format remain verifiable until their links expire. New cards are valid through the same calendar date the following year (February 28 for a February 29 issue date in a non-leap year). Previously issued verification links retain their original expiration. Verification stops immediately when the account is deactivated, removed, or its credential version changes.

Getting started saves each checklist item as it is checked. Participation and recognition preferences are saved separately. Members can reopen the checklist from Portal sections and find the Resources library in the top member navigation or under Member tools.

Poll voting allows one vote per account. Anonymous polls reveal aggregate results after closing and omit named responses from organizer tools. The database retains a per-account vote to enforce uniqueness. Feedback and event proposals are available to their submitter and authorized moderators.

## Calendar configuration

Individual events and personal assignment deadlines offer Google Calendar links and ICS downloads without portal access to a member’s Google account. An authenticated user can export a calendar entry they can access. Google links omit private titles, descriptions, locations, and meeting URLs. Downloaded ICS files include the event or assignment title, event location, and a link back to the portal. Publicly published event locations are included in Google links and public subscriptions; private locations are not included in Google links. Save personal calendar copies with the intended sharing settings.

The portal stores event times as absolute instants with the organizer’s IANA time zone. Entered wall-clock times stay the same across daylight-saving changes: for example, 1:30 remains 1:30 while the UTC offset changes for the event date. Nonexistent spring-forward times are rejected. When the fall-back change repeats a local time, the editor shows a first/second occurrence selector only for that ambiguous time and preserves the saved occurrence when the date and time are unchanged. The member view converts the event to the preferred time zone (or the device time zone when Automatic is selected) using the event date’s DST rules. Date-only assignment deadlines export as all-day entries. A calendar copy does not update after import.

Public event subscriptions are enabled in the app defaults and Render configuration. New Everyone events publish automatically by default; organizers can uncheck **Publish on the public TMC calendar** to keep an individual event private. Leadership-only and member/volunteer-only events always stay private. Editing an event that is already unpublished does not publish it unless the organizer checks the option. Members can open **Subscribe to TMC events** in Events, choose their calendar type, and copy the subscription URL. Google Calendar subscriptions use From URL on a computer; other calendar apps can use the same feed. The feed preserves the event UID across edits and serves cancellation status within its retention window, including when a previously published event is made private. Each calendar client controls how often it refreshes. Set `TMC_PUBLIC_CALENDAR=false` to disable the feed and use the existing `PUBLIC_BASE_URL` setting if the portal moves to another HTTPS origin. [Google Calendar subscription instructions](https://support.google.com/calendar/answer/37100)

Direct Google Calendar synchronization is optional. Set `GOOGLE_CALENDAR_ID` to a dedicated secondary calendar ID (ending in `@group.calendar.google.com`) and `GOOGLE_CALENDAR_CREDENTIALS` to the complete service-account JSON in Render. Enable the Calendar API and share the dedicated calendar with the service account using permission to make changes to events. The worker checks every 30 seconds while the portal is awake, claims queue items with short database transactions, then performs Google API requests outside those transactions. Leases prevent overlapping instances from processing the same item; failures are recorded and retried. Synchronization failures are logged on the server; the administrator-only status endpoint remains available for diagnostics. Upcoming published Everyone events are initially backfilled. Edits and cancellations of managed events synchronize one-way; restricted events and private meeting details never get exported. Do not edit or delete portal-managed entries in Google Calendar directly; make changes in the portal. Manually imported copies are not adopted or removed. Changing calendar IDs does not clean up the old calendar. The existing public ICS feed and Drive integration remain independent. [Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth).

## Recruitment and the TMC website

Every portal account can share an eight-character referral code, a referral link, or a personal QR code that opens the same link. QR codes are generated by the portal without external services. Applicants enter the optional code during their first portal account activation; it cannot be added later. Only one referral is allowed per account. Self-referrals and matching email addresses are rejected, and applicants must have joined within the past 90 days. Staff verify applicants before approving a referral or qualifying it for a reward. If exactly one recruitment campaign is active at activation, the referral is associated with it; otherwise it is recorded without a campaign and membership staff can select a campaign covering the referral date during verification. Leadership delivers campaign rewards and records fulfillment in Recruitment.

The default referral link opens the public Wix application page. A valid referral code in the portal URL automatically fills the activation field. [Current TMC membership application](https://www.themoralcoalition.org/apply-to-join)

## Notifications and rollout

In-app notifications mark one item read when it opens, and the existing Mark all read control covers assignments, announcements, and membership updates. Announcement acknowledgment remains a separate action. Rescheduling and cancelling events notify relevant respondents, while ordinary edits preserve read state. A reminder is generated for a Going RSVP within 24 hours of the event while the portal is running. ICS event exports also include a 24-hour reminder, which can fire independently of the portal host.

Assignment notifications jump to the highlighted assignment in Current, Future, or Completed tasks. A member can use the Calendar button on their dated assignment to add it to Google Calendar or download an ICS file.

Email for existing task and announcement categories links directly to the relevant item. Existing VAPID configuration also supports encrypted push deep links on devices that have saved their subscription keys. On older subscriptions, the member can open Settings → Push notifications and save their choices once. Event reminders and membership updates are a separate push opt-in. Devices with older endpoint-only subscriptions continue to receive generic alerts for their existing choices. External mail and push provider delivery require the deployment’s existing credentials and must be verified in a staging environment.

The schema changes are additive and run in the existing database initializer. Take a standard database backup before rollout. Use a staging database to repeat initialization and validate with an administrator, an authorized organizer, and two ordinary members. Test existing Drive upload, download, preview, and video flows with the staging credentials. The portal’s existing administrator JSON export is intended for its original data sets. Use the database backup to cover the full hub schema.

Run `npm ci` and `npm test` on the repository’s pinned Node version. Use `npm run build` to refresh asset fingerprints after making client changes.

The responsive portal uses a persistent desktop sidebar and mobile bottom navigation. Major features open in the shared workspace rather than blocking the navigation with a modal; task editing, file previews and account confirmations remain dialogs. Mobile More includes every workspace, and role-restricted controls retain their existing access checks.


### Wix membership onboarding

New applicants still register on Wix. The referral link opens the public application page, and the Wix application stores the referral code in a dedicated contact field. With automatic onboarding enabled, the portal checks approved Wix members every five minutes. It creates a Member account only for new applications created on or after the configured cutoff, skips existing names/emails, and sends a 24-hour activation code using the existing email provider. Wix passwords are never transferred. A captured referral is applied only upon successful portal activation; invalid or ineligible captured codes never prevent activation, and staff verification is still required. A manually entered code overrides the captured code. Existing Wix members are not backfilled.

Before enabling the integration, verify that Wix requires owner approval for signup, publish the updated application, merge the portal PR, and set a Wix API key scoped to Read Members and Read Contacts plus WIX_MEMBERSHIP_SYNC_FROM to the intended ISO timestamp in the production Render service. Ensure Resend is configured. The job is disabled on preview branches. If an account already exists, or the member's email changes before delivery, automatic onboarding skips the account; an administrator must handle it manually. Expired delivered codes can be regenerated by an administrator as usual.

### Portal custom domain

The public portal uses https://portal.themoralcoalition.org once DNS and HTTPS are verified and PUBLIC_BASE_URL is set to that origin. Browser pages on the original Render hostname redirect to the new origin, retaining paths and query strings; API requests, static assets, health checks, and existing calendar subscriptions remain available on the original hostname. Members need to sign in again on the new origin and re-enable push notifications or reinstall their home-screen shortcut if desired. Do not disable the original Render hostname.
