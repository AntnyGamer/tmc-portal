# TMC member hub

## Access and accounts

All active accounts can use the hub. Administrators, the President, Vice President and Executive Director can manage every section. Other management access depends on current roles:

| Section | Authorized leadership |
| --- | --- |
| Events and attendance | Events Director |
| Volunteer opportunities and hours | Volunteer Coordinator |
| Recruitment, referrals, membership dates and recognition | Chief Membership Officer, Membership Director |
| Polls and feedback | Chief Communications Officer, Communications Director |

Events, opportunities and polls can target Everyone (all signed-in accounts), Leadership, or Members & volunteers. Public calendar visibility is separate. Events require a start date and time; the end date and time are optional as a pair. Organizers may tag events TMC Hosted, Outside Event or Member Hosted. Upcoming events display a countdown during their final 24 hours. Event attendance can be recorded once an event starts.

Confirming a volunteer signup may create an assignment. Registration and assignment deadlines are separate; withdrawing or archiving a signup does not remove its assignment.

Account settings are shared across devices. Appearance can follow the device theme. The time-zone preference affects displayed times and new event/poll scheduling, not existing schedules or date-only deadlines. Task deadline editing uses device time. Password changes sign out all devices and clear push subscriptions, but preserve email preferences and history.

After activation, the personalized welcome leads into a skippable tour highlighting the portal’s navigation. Getting started lets members resume their last saved step on another device or replay a finished tour. Acknowledging the rules and successfully saving notification choices can complete those checklist items. Installing the portal is optional and device-specific. Administrators can open a member dashboard from a person’s name in Assignments or the membership lookup. It shows account status, recorded activity, assignments and recent contributions under the administrator’s own session. Repeating assignments record elapsed scheduled cycles when they next roll over. Additional elapsed cycles have zero progress, and previously omitted cycles are not backfilled. History is paginated and marks cycles below their recorded goal as Incomplete. Polls allow one vote per account; anonymous polls show aggregate results after closing. Feedback and event proposals are visible only to their author and authorized moderators.

## Membership and recruitment

Contribution history includes completed assignments and goals, attendance, verified volunteer hours and referrals. Activation records a membership start date; membership leadership can correct it using verified records.

Membership cards can be printed or saved as PDFs. IDs have eight characters. Verification links expire after one year (February 29 renews through February 28 in a non-leap year); previously issued links retain their original expiration. Deactivation, removal or a credential-version change invalidates verification immediately.

Accounts can share a referral code, link or locally generated QR code. Referrals can be recorded only during first activation, one per account. Self-referrals, matching emails and applicants who joined more than 90 days ago are ineligible. Eligible referrals are approved automatically on activation. Administrators can disqualify referrals; staff check campaign reward criteria before recording delivery. Disqualification preserves any recorded delivery. A single active campaign is assigned automatically; otherwise staff can choose a campaign covering the referral date. Campaigns can require elapsed days after activation, separate UTC visit days, or both (0 disables a requirement). Activation counts as the first visit; later dashboard visits count once per day. Existing referrals have no retroactively inferred visit counts. Rewards require an active eligible recruit and sponsor, and changes to campaign requirements apply to undelivered rewards.

### Wix onboarding

The [Wix application](https://www.themoralcoalition.org/apply-to-join) saves referral codes in a dedicated contact field. With automatic onboarding enabled, the portal checks approved Wix applicants every five minutes while awake. Only applications created on or after the cutoff qualify. Existing names and emails are skipped. New members receive a 24-hour portal activation code by email; Wix passwords are not transferred.

Captured referrals apply only at successful activation. An invalid captured code does not block activation, and a manually entered code takes precedence. Eligible captured referrals are approved automatically.

To enable onboarding:

- Require manual Wix approval and publish the updated application.
- Configure `WIX_MEMBERSHIP_API_KEY` (member/contact read access), `WIX_MEMBERSHIP_SYNC_FROM` (ISO cutoff) and Resend on the production portal host with TMC_DEPLOYMENT_BRANCH=main.
- Deploy to main; preview deployments cannot create accounts or send activation emails.

Existing Wix members are not backfilled. Duplicate accounts or changed recipient emails require manual handling. Administrators can regenerate expired activation codes.

## Calendars

Members can export accessible events and dated assignments to Google Calendar or ICS. Google links omit private titles, descriptions, locations and meeting URLs; ICS downloads include the entry title, event location and portal link. Imported copies do not update automatically. Date-only deadlines export as all-day entries.

Events store an absolute instant and organizer time zone. Local scheduling respects the date's daylight-saving offset. Nonexistent spring-forward times are rejected; repeated fall-back times offer a first/second occurrence choice, preserved when unchanged. Member displays use their preferred or device time zone.

### Public events

New Everyone events publish by default unless the organizer opts out. Restricted events stay private; editing an unpublished event does not republish it automatically. Members can subscribe to the public calendar from Events. The feed keeps event IDs stable, including across portal domain changes, and provides cancellations during its retention window. Calendar clients determine refresh frequency.

Set `TMC_PUBLIC_CALENDAR=false` to disable the feed. [Google Calendar subscription instructions](https://support.google.com/calendar/answer/37100)

### Direct Google Calendar sync

On the production portal host, set `GOOGLE_CALENDAR_ID` to a dedicated secondary calendar ID and `GOOGLE_CALENDAR_CREDENTIALS` to the complete service-account JSON. Enable the Calendar API and grant the service account permission to make changes to events.

The worker checks every 30 seconds while awake, retries failures and synchronizes upcoming published Everyone events, edits and cancellations one-way. Private events and meeting details are never exported. Make changes in the portal, not directly in Google Calendar. Imported copies are not managed; changing the calendar ID does not clean up the old calendar. Check server logs and the administrator status endpoint for failures.

## Notifications

Opening a notification marks it read and navigates to the relevant item. Mark all read covers assignments, announcements and membership updates. Announcement acknowledgment is separate; edits preserve read state. Rescheduling and cancellation notify relevant respondents. Going RSVPs receive reminders within 24 hours while the portal runs; ICS exports also contain a 24-hour reminder.

Email and encrypted push notifications support direct links. Older endpoint-only push subscriptions receive generic alerts; members can resave their push settings to enable supported features. Event and membership updates have a separate push opt-in.

## Custom domain

Use [portal.themoralcoalition.org](https://portal.themoralcoalition.org) after verifying DNS and HTTPS and setting `PUBLIC_BASE_URL` to that origin on Oracle. Use the custom domain for browser links, API requests and calendar subscriptions. Existing iCalendar event UIDs retain the legacy hostname to avoid creating duplicate events. Old Render-host links only work if that host remains independently available; migrate saved subscription URLs.

Members must sign in again on the new domain and re-enable push notifications or reinstall home-screen shortcuts.

## Development and rollout

Use the pinned Node version. Run `npm ci`, `npm run build` and `npm test` before deployment. Database initialization is additive; back up the full database, not just the original administrator JSON export.

Test administrator, organizer and ordinary member access in staging, including Drive uploads, downloads, previews, video, email and push delivery. Desktop sidebar and mobile bottom navigation share the workspace; restricted actions retain server-side access checks. Each workspace has its own bookmarkable URL. Navigation uses browser history without reloading the portal; direct links are restored after authentication and existing item-specific notification and calendar links continue to work.

### Optional inactivity reminders

Members can opt in to a personalized email after seven days away from the portal in Settings > Email alerts or the first-time notification setup. The seven-day period starts when they enable reminders (after address verification if required); the first-time setup preselects this reminder, but saving is required and existing preferences are unchanged. Only authenticated sign-ins, foreground visits and interactions count, not background notification polling. Interactions are reported with one-minute throttling and a best-effort keepalive request when leaving the page. A reminder is sent once per absence, with bounded retries if email delivery fails. A new visit begins a new inactivity period. Deactivation and turning off reminders stop delivery. Free hosting sleep can delay scheduled delivery until the service wakes.

Administrators can view each account?s recorded visit count and latest activity under Edit Person. A new visit counts after 30 minutes without recorded activity. Tracking begins at rollout, does not infer historical visits, and is independent of the optional reminder preference.

### Membership application review

Administrators can open Membership applications to read pending Wix members and their CRM contact fields, including the original application reason and consent record. The data is fetched on demand and is not copied into the portal database. Production can reuse WIX_MEMBERSHIP_API_KEY (Read Members and Read Contacts) for read-only review. Set a separate WIX_APPLICATION_REVIEW_API_KEY with Read Members, Read Contacts and Manage Members to enable approval and blocking. Preview environments never read or mutate real applications. Reject & block uses Wix member blocking (not deletion); applicants cannot reapply with that email until unblocked. Approval leaves account provisioning to the existing scheduled sync and its configured cutoff.

### Member rules and offers

The Wix member rules are copied verbatim into content/member-rules.json, and the two original Wix offer graphics are stored in content/offers. Both portal pages and the offer-image endpoints require an authenticated session. The existing acknowledgment revision and records are preserved. Administrators edit rules and offers directly in their pages. Rules can optionally require renewed acknowledgment; other edits preserve the existing version. Offers support up to ten PNG, JPEG or WebP images of up to 4 MB each. Updates persist in PostgreSQL, and preview branches use separate content and acknowledgment keys. The original files are defaults until first edit. Bump MEMBER_RULES_VERSION only to require renewed acknowledgment after applicable terms change. The Wix originals remain in place until the portal migration is published.
