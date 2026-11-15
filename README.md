# The Moral Coalition — Leadership & Tasks Portal

A single-purpose private portal for the organization's ranked leadership directory and tasks. It does **not** replace the public Wix site. The main screen has just two tabs (Current and Future), a ranked list of people and their tasks, and a collapsed Completed tasks section at the very bottom. Administrator editing controls stay out of sight for ordinary members. Only the assigned person can mark a task done.

The public `/roles` page contains the 19 leadership position descriptions, 57 example duties, and hierarchy guidance from the organization's Leadership Position Descriptions Google Doc. It is linked from both the login screen and the signed-in header and works without JavaScript. Its source is `content/roles.json`; `npm run build` renders the page and versions its stylesheet.

All application and deployment configuration is maintained in this repository. The repository is public at the owner's request; credentials and member/task data stay in the deployment environment and database. `render.yaml` manages the existing service at `https://tmc-leadership-portal.onrender.com` through the `tmc-leadership-portal` Render Blueprint. The previous `site/tmc-leadership-portal` branch in Road-Conquest has been removed.

## Branding

The login screen, compact header, and favicon use the **original TMC flag-and-cross emblem** from the official TMC Wix Media Manager. Optimized 74/148/222-pixel WebP variants and a separate 32-pixel favicon are served locally from `public/assets`, with no third-party image request. These are resized copies of the original emblem.

## Access model

- There are two login areas: **Leadership** and **Other**. Other combines members and volunteers. Each area has its own shared password, followed by personal account authentication. Shared passwords are deployment secrets, never browser code.
- Existing production accounts migrate to Leadership. The historical `VIEW_PASSWORD_HASH` remains the Leadership gate; `OTHER_PASSWORD_HASH` is separate. Accounts created by the unfinished member/volunteer version are repaired once: leadership role holders stay in Leadership and role-free member/volunteer accounts become Other.
- Each ordinary user sees only people, tasks, completed archives, cycle history, and notifications in their area. The server filters every read. Completion notices go to the same area and administrators; cross-area administrators' names are redacted for ordinary recipients. Administrators can manage both areas.
- Other accounts need no leadership roles. Leadership role uniqueness and all existing personal password hashes and assignments remain intact. Editing a profile without specifying an area preserves its existing area. Area changes invalidate its sessions.
- A single person can hold multiple ranked leadership roles; all of that person's tasks stay under one profile.
- To transfer an occupied role, first remove it from the previous person's profile, then assign it to the new person. Concurrent attempts are prevented by a PostgreSQL unique constraint.
- Each person can complete **only their own assigned tasks**. The server verifies ownership, including for administrators.
- Administrators can create people, add or remove roles, reset individual passwords, grant or revoke administrator permissions, and manage task assignments and the completed-task archive. One administrator must remain.
- Administrators can add someone with only a name and one or more roles. Their personal password is **not required at creation**; it can be set later from Edit. Until a password is set, the person appears in task lists but cannot sign in or complete tasks.
- The initial administrator is Anthony Bongiovanni (his personal password is stored only as a salted scrypt hash in PostgreSQL; it is not included in source code).
- There is no separate administrator password or administrator unlock screen. Administrator access comes from the member's account setting.
- Login sessions use signed HttpOnly, SameSite=Strict cookies backed by the PostgreSQL `portal_sessions` table. Personal sign-in atomically rotates the gate session; logout revokes the server-side session. Password resets and permission changes invalidate previous member sessions. Production cookies are Secure.
- Lock clears private state, forms, dialogs, and rendered content. It coordinates across tabs, rejects stale responses, and provides a retry if server logout cannot be confirmed.
- Leaving the page clears private content from the browser's page cache. Returning with Back or Forward validates the session and loads fresh data before showing member content.
- Keep passwords and password hashes out of the Git repository. An earlier README exposed the shared entry password; rotate it in the deployment secrets because removing it from the current file does not erase repository history.

## Install and run

Requirements: Node.js 24.22.3 LTS (as pinned in `.node-version`) and PostgreSQL 14+ (Neon compatible).

```bash
npm install
export DATABASE_URL='postgresql://...'
export SESSION_KEY='long-random-secret'
export VIEW_PASSWORD_HASH='salt:64-byte-scrypt-hash-in-hex'
export OTHER_PASSWORD_HASH='a-different-salt:64-byte-scrypt-hash-in-hex'
node server.js
```

Generate a shared-entry password hash in an interactive terminal. The password is hidden and is not passed through shell arguments or shell history:

```bash
node scripts/hash-password.js
```

Set `NODE_ENV=production` when served behind HTTPS, so cookies get the `Secure` attribute. Render supplies `PORT` automatically.

Generate separate hashes for Leadership (`VIEW_PASSWORD_HASH`) and Other (`OTHER_PASSWORD_HASH`) in the deployment's private environment settings. Keep hashes and passwords out of source control. Updating the environment requires a deployment to take effect. No fallback allows one gate to use the other's secret.

For development, use the pinned Node.js 24.22.3 LTS. Node.js 22.23.5+ (22.x) or 26+ also meets the current DOM test dependency requirements. Run `npm ci` followed by `npm test` for the complete API, DOM, and isolated PostgreSQL-engine suite. Production installs omit development dependencies; `postinstall` runs the server tests and generates the versioned asset files. `npm run build` can also regenerate assets after frontend changes. Commit the resulting hashed files and updated HTML together; the build retains existing hashed files for older pages.

Completed history is fetched on demand from `/api/archive` in pages of 50, using timestamp-and-ID cursors that preserve PostgreSQL microsecond precision. The current client requests `/api/overview?active=1`; the unfiltered overview remains available for existing clients during rollout.

## Repeating tasks and progress

Administrators can set a numeric Goal and a Repeat every interval in days when adding or editing a task. For example, use Goal `35` and Repeat every `7` for a weekly comment target. The assigned person enters their completed total using Update progress; everyone who can view tasks sees the count and progress bar. Only the assignee can change that total, including when another viewer is an administrator.

Repeats use a fixed schedule starting when a task becomes Current. Finishing early does not move the next reset. At the next scheduled cycle, progress resets to zero and the previous total is saved under Past cycles. A repeating task without an explicit goal defaults to one completion per cycle. Future tasks begin their schedule when moved to Current. One-time goals move to Completed tasks when the assignee reaches the goal; ordinary tasks without a goal keep the Done button.

Changes to the repeat interval or assignee start a new cycle at zero. Changes to a goal preserve the existing count. Stale or concurrent progress submissions are rejected instead of silently overwriting a newer count. Cycle advancement happens when the portal is read or updated, including after an idle service wakes; long idle gaps advance directly to the current cycle without adding invented empty cycles. The last 12 recorded cycles are available on the task. No external scheduler is required.

One-time tasks can have a due date and an optional time under More options. Dates without a time remain date-only. Timed deadlines are entered in the administrator's local time, stored as an absolute timestamp, and shown in each viewer's local time.

The header bell shows only the latest 15 notifications for each member, including completion, assignment, deadline, blocked-task and reminder events. The unread badge counts those visible notices. Completing an ordinary task or reaching a numeric goal creates one notification per recipient in the same database write as completion. Repeating tasks notify once per cycle, even if someone later corrects their count. Each member has their own unread state and Mark all read control. Open, visible portal pages check for new notices every 15 seconds; these are in-portal notifications, not email or device push messages.

Assignments refresh every minute while the page is visible, when returning to the tab, and after new completion notices. Background updates preserve expanded cycle history and keyboard focus; a new cycle refreshes its history. Progress-only updates preserve loaded archive pages. Older responses cannot replace a newer progress count or unread state.

## Data structure

- Ranks are seeded from the official TMC Leadership Position Descriptions document (November 12–13, 2026 revision), with the exact 19-rank order.
- Each leadership role can be assigned to **only one person** at a time; a person can hold several different roles. Occupied roles are disabled in the editor, and both the server and PostgreSQL reject conflicting assignments.
- Tasks belong to people with a title, notes, optional deadline, goal, repeat interval, and status (`current`, `future`, `completed`). Completion time and recorded repeat cycles are retained.
- The schema is automatically created at service startup; no real assignments are invented.

## Management enhancements

The main portal remains compact. Administrators have a small **Overdue only** filter that shows current tasks with elapsed timed deadlines or date-only deadlines from previous calendar days. Members see overdue labels on their own and teammates' relevant current tasks, but not the admin filter.

The existing notification bell also tells the affected members when an administrator creates an assignment, reassigns it, or changes its deadline; the former assignee is informed of reassignment. Each recipient maintains their own read state. Completion notifications continue as before.

The **Activity history** section is collapsed beneath completed tasks and is visible only to administrators. It loads entries only when opened, in pages of 30. It records who added, changed or removed people and tasks, role/administrator changes, task reassignments, and members finishing goals. Changes and audit entries are committed together. Passwords and password hashes are never stored in the audit log; history begins when the feature is deployed, not retroactively.

## Focused member conveniences

- **My tasks** is a one-click filter. It changes only the displayed people/tasks; the server continues to enforce the same per-person completion and progress permissions.
- **Due reminders** appear once in each assignee's existing notification bell when a current task has less than 24 hours remaining. For date-only tasks, the end of the date is interpreted in `America/New_York`; timed deadlines use their exact instant. Unfinished repeating goals use their next reset time. Reminders are created as members check the bell while signed in (they are **not** offline push alerts or email). A PostgreSQL unique index prevents repeats for the same task/person/deadline, even across concurrent requests.
- **Report blocked** lets the assigned person provide an optional explanation. The task gets a small Blocked label and other administrators receive a notification. Only its assignee can unblock it. Blocked tasks cannot be marked complete or have progress advanced until unblocked.
- **Undo** is available to the assignee for five minutes after completing a one-time task, via the brief completion message or the collapsed Completed tasks archive. It restores the original Current/Future status. Undoing a completed numeric goal restores the previous recorded count rather than guessing or losing existing progress. Repeating goals can already be corrected via Update progress during their current cycle; their historical completion notification is not retracted.
- **Recently deleted** is a collapsed administrator-only trash section. Deleting a task hides it from active, completed, and cycle-history views; administrators can recover it for 30 days with its assignments and progress preserved. Old trashed tasks are purged when trash is opened or by periodic server cleanup. **Deleting an entire person is still permanent and deletes their tasks**; the UI explicitly warns about that distinction.
- The header's Lock action is a keyboard-accessible lock icon with a screen-reader label.

Only administrator-only sections can display audit and trash records. The underlying API checks permissions on every request. The main page retains the original two task tabs and compact person list.

## Security and hosting caveats

Render free web services can idle and need time to wake, even though this site itself has a lightweight frontend. For consistently fast response times choose an always-on service or edge hosting with a compatible API backend. Neon stores the persistent data even if the Render instance restarts. Keep the repository private if future internal material is added to source, even though no passwords or task data should ever be committed.

The hosting investigation and the requirements before moving production are in [docs/hosting-review.md](docs/hosting-review.md). Hosting has not changed as part of this branch.


- **Email verification UX:** after sending a confirmation link, the setup dialog closes and a dashboard reminder explains that the link expires after 24 hours. A resend button is available after the existing five-minute rate limit. Email confirmation forms accept the matching public HTTPS origin behind Render's proxy while rejecting unrelated origins.
- **Larger resource uploads:** administrators can upload allowed file types up to 25 MB. Files over 5 MB use Google Drive's resumable upload API; file listings and folder access restrictions remain unchanged.
## Private Google Drive member resources

The **Resources** shortcut opens an on-demand visual file gallery backed by the organization's dedicated [TMC Member Resources folder](https://drive.google.com/drive/folders/1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39). It is an initially empty subfolder of TMC Files, separate from the internal donation log, bylaws drafts and other documents. No existing Drive files were moved, and the folder's sharing permissions remain restricted.

- **Every personally signed-in portal user** (Leadership or Other) can list and download files in this exact folder. A shared gate password alone is insufficient. The server streams non-native files and exports Google Docs, Sheets, Slides or Drawings as downloadable PDFs, so users do not need access to the owner's Google account.
- **Only portal administrators** can upload supported files (PDF, PNG, JPEG, WebP, text, CSV, DOCX, XLSX and PPTX up to 25 MB each), rename files or move them to Google Drive's trash. The server validates the user's session on each action, and validates that any requested file has this folder as its direct parent. It never allows arbitrary Google Drive IDs, shortcuts, nested folders or another account's Drive contents.
- Resources are shown as a **responsive thumbnail gallery** with file names, type labels, a preview action and a separate Download link. The server proxies Google Drive-generated thumbnails behind the same portal login and strict folder checks; private Google thumbnail URLs are never returned to the browser. Thumbnails are loaded lazily, and files without generated previews fall back to recognizable file-type tiles.
- Selecting an image shows a larger image; PDFs, Google Docs/Sheets/Slides/Drawings and text/CSV display in the preview dialog. Office files (DOCX/XLSX/PPTX) use the Google Drive thumbnail where available and always retain Download as the full-file option. Preview downloads accept only safe image/PDF/plain-text MIME types and stream with a byte limit; the thumbnail proxy restricts requests to approved Google domains and limits image bytes. Preview frames are same-origin only, and viewing admin-only resources remains administrator-restricted.
- Files are fetched only when the member opens the dialog, not during every portal refresh. The site cannot change the underlying Google Drive owner/sharing settings. A portal role grants access through the portal, not direct editing permission in Google Drive.
- The server requires owner OAuth with Google Drive read/write scopes for **themoralcoalition@gmail.com**: set `GOOGLE_DRIVE_CREDENTIALS_JSON` to an `authorized_user` credential with access to Google Drive and verified email identity. **Standalone service-account keys do not work for uploads in ordinary My Drive folders** because service accounts have no personal Drive storage quota. Enable Drive API for that Google Cloud OAuth client. An existing `GOOGLE_SHEETS_CREDENTIALS_JSON` credential is tried as a fallback, but its token may lack Drive scopes; if so, configure separate Google Drive OAuth authorization. Never commit secrets to GitHub.
- `GOOGLE_DRIVE_FOLDER_ID` can override the default folder ID if you intentionally create a new resources folder. Do **not** set it to the parent TMC Files folder or to a folder containing donor or internal records. The default is the dedicated folder created on November 15, 2026.
- On a missing or failing credential, the portal does not expose documents; it shows an unavailable message. The rest of the portal, including its donation log, works independently. The existing Google Drive folder remains under Google's separate permissions.

## Simpler member workflow and account activation

The responsive header now provides only **My Tasks**, **Updates** (organization-wide announcements) and **Resources** as primary actions. Personal task alerts stay in the separate **Task notifications** bell; admin settings, donations and backups remain in the compact account menu. Ordinary members start with **My Tasks** selected, and can switch to **Team tasks** using the nearby filter. Administrators continue to start with the full team view, but can jump to My Tasks instantly.

Newly approved, active members **without a personal password** can activate their own accounts through a short, one-time invitation code:

1. An administrator creates the person's Leadership or Other account with no personal password.
2. From **Edit person → Generate activation code**, the admin receives a code that is displayed only once. Send it privately to the intended member; do not post it in a group chat.
3. The member signs in with the correct **shared entry password**, selects their own name, then chooses **First time? Activate your account**.
4. They enter the invitation code and choose a personal password (8–128 characters). Once redeemed, the code is invalidated, their account is active, and they enter their normal task dashboard.
5. The invitation code expires after **seven days**. Generating another code replaces any earlier code for that account. The database stores only its SHA-256 hash, never the usable plaintext code.

Administrators can mark an account **Inactive** from the profile editor without deleting the person, assignments, task history or contributions. Deactivation revokes existing sessions, prevents new logins, cancels pending invitations and disables email alerts. Reactivation restores sign-in with the existing personal password; members may reenable email notifications themselves. An administrator cannot deactivate their own account. Existing database identities and task history are retained.

Task assignees still have **Accepted**, **Need Help** and **Can't Do** responses. Status changes remain one tap; after choosing Need Help or Can't Do, users can select **Add explanation** and leave an optional 500-character note. They may edit it later, and reverting to Accepted clears the note. Administrators see explanations inside the existing tasks screen and activity log.

The portal supports **Add to Home Screen** using an app manifest and the official embedded TMC emblem. Its service worker is network-only: private tasks, sessions, donations, and resource data are **never cached for offline use**. An internet connection is still required; no weekly email summaries were added.

## Personal settings

The three-dot account menu includes **Settings**. Email alerts and the administrator-only **Download data backup** action now live there instead of directly in the menu. Each signed-in account can choose light/dark appearance, 12/24-hour clock, and short/US/day-first/ISO date display. Preferences are saved in the user's PostgreSQL record and reloaded after sign-in on any device. Date and time display formatting does not change task deadlines or stored timestamps.

Settings also includes **Deactivate my account**. Members must enter their current personal password and type `DEACTIVATE`; the server revokes all sessions and disables sign-in and email alerts while retaining task assignments, roles and history. Only an administrator can reactivate the account later. The last active administrator cannot deactivate until another active administrator with a password exists. Existing organization backups remain administrator-only.

## Announcements, member rules, dashboard and resources

The account menu provides **Announcements & acknowledgments**. Admins may publish, edit and archive announcements, pin them, target everyone/Leadership/Other, and require explicit acknowledgment. Readers mark announcements as read and can confirm each required notice. Editing an announcement increments its revision and resets prior read/ack status. Administrators may inspect the acknowledgment report per notice. All data is stored in Neon/Postgres and user access is enforced server-side.

The same dialog links to the organization's **Member Rules** page (https://www.themoralcoalition.org/member-rules); members may confirm they have read it. `MEMBER_RULES_VERSION` (default `1`) is a version token administrators can change to reset old acknowledgments **after** the member rules have changed. The site does not automatically detect Wix edits or prove that a person read every word.

The compact dashboard displays the signed-in person's current tasks, deadlines in the coming seven days, unread announcements and newly added shared resources. The resources counter shows a dash if Google Drive isn't connected. Resource search is client-side and adds **zero additional Drive scans**; the library still loads only when opened, except for one summary query after login.

Administrators can use the separate **Admin-only resources** selection, which is secured by a second dedicated private Google Drive folder; users of any other role receive an HTTP 403 even if they guess its URL. The **Resource activity history** shows uploads, renames and moves to trash, with the actor and timestamp recorded in PostgreSQL. Promotional resources do not require acknowledgments. No file descriptions were added.

The two Drive folders were created under the organization account without moving other files:
- Shared: [TMC Member Resources](https://drive.google.com/drive/folders/1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39).
- Admin-only: [TMC Leadership Resources](https://drive.google.com/drive/folders/1hnKUVn4jG0bbIiTbDIwS0KpD2_d7RysV).

`GOOGLE_DRIVE_ADMIN_FOLDER_ID` may override the admin folder only if the replacement is known to be private. No changes to Google sharing permissions were made.

Oracle Cloud deployment instructions (not yet executed) are in [docs/oracle-always-free.md](docs/oracle-always-free.md). Keep Render active until a fully tested replacement is ready.

## Private donation sheet editor

Every personally authenticated portal user can open **Donation log**, read the existing **Donator List Log**, and save individual cells through the server. The public spreadsheet permission must remain **Restricted**. A shared-password gate alone cannot read or edit it. The original Google Sheets link remains administrator-only. Google still enforces the owner's account access for that original link.

The server uses only spreadsheet `1aJjW9wov5oIn80H73anxmWot3S-R7EcysenSODGyyJc`. It does not create spreadsheets or store, cache, or audit donation values in PostgreSQL. Reads are paginated; writes update only the selected cell. Cell revisions reject stale edits and PostgreSQL advisory locks serialize portal writes across processes. Edits made directly in Google Sheets can still race the final provider read/write; refresh before resolving a conflict. Google request failures are sanitized and are not automatically replayed.

The Google connection must be configured and verified before release. The current deployment does not automatically inherit the developer's connected Google Drive account. See [docs/donation-google-connection.md](docs/donation-google-connection.md).

## Release verification

Run `npm ci --ignore-scripts`, `npm test`, and `npm run build`; commit generated assets and HTML together. GitHub Actions runs the same tests and checks asset reproducibility. The suite covers both gates, cross-area reads and writes, administrator permissions, role uniqueness, old and unfinished schema migration, recurring tasks, notifications, personal sessions, and the sheet relay and browser lifecycle.

Test the migration twice on a Neon branch of production first. Compare existing table counts and row fingerprints including personal password hashes, role assignments, task progress, history, and notifications. Existing production rows must acquire only the correct Leadership category. Retain production until these checks and an actual Google read/edit/readback using the runtime credential succeed. Provider fixtures do not prove live Google authorization. Never merge this branch before provisioning both gate hashes and validating Google access; main currently auto-deploys on Render.

Old cookies without an area are deliberately invalidated. Do not roll production back to the old server after Other accounts exist: it lacks group isolation. Prefer a tested forward fix, preserving the database.

## Endpoints

`GET /health`, `GET /api/session`, `POST /api/login`, `GET /api/people-options`, `POST /api/member`, `POST /api/lock`, `GET /api/overview`, `GET /api/archive`, `POST/PATCH/DELETE /api/people`, `POST/PATCH/DELETE /api/tasks`, `POST /api/tasks/:id/complete`, `PATCH /api/tasks/:id/progress`, `GET /api/tasks/:id/history`, `GET /api/notifications`, `POST /api/notifications/read`, `POST /api/tasks/:id/blocked`, `POST /api/tasks/:id/undo`, `GET /api/trash`, and `POST /api/tasks/:id/recover`. Unknown API routes return JSON 404 responses.

The session-store upgrade requires existing users to sign in again once. It adds a session table and archive index; it does not delete people or tasks.

## People group filter and Other account labels

Administrators can filter the main people/tasks list to All, Leadership, or Other without changing which accounts they can manage. The filter is visual only; server-side access boundaries continue to apply for ordinary users. Filters combine with My tasks and Overdue only, reset on Lock, and do not alter completed-task archives or notification visibility.

In **+ Person** or **Edit**, setting Login type to Other reveals a **Member / Volunteer** label selector. Labels are visible in that person's card but do not grant permissions. New Other accounts default to Member. Existing accounts are not backfilled; an unset label displays as Member until an administrator sets it. Moving a person to Leadership removes their Other label. Switching the form selection to Other and back before saving does not erase previously selected leadership roles. The API validates the label, preserves it on legacy edits that omit it, and records label changes in administrator activity history.

The client now caches its task grouping between display-only filter changes, rebuilding it when the task collection changes.

## Task responses, email alerts and administrator backups

- All newly assigned tasks default to **Accepted**. An assigned person can switch a current or future task to **Need Help** or **Can't Do**. The administrator receives an in-portal alert for either exception. Changing an assignment resets the response to Accepted. Responses do not change the existing task-completion or blocking rules. Response changes are recorded in administrator activity history.
- The account header displays **name → notification bell → three-dot menu**, including on narrow screens. Email settings and the administrator-only data download are inside the existing three-dot menu.
- **Download data backup** produces a JSON attachment containing people (including confirmed emails), leadership role assignments, all tasks including deleted and completed records, completion-cycle history, and administrator activity history. The download deliberately excludes password hashes, session tokens, email verification secrets, and donation-sheet data. Store it privately. This feature downloads a backup; it does **not** implement restore/import.
- **Email alerts** are optional and available only after an address is submitted and confirmed. On first authenticated sign-in, the portal offers email setup with alerts **selected by default** and an obvious **Skip for now** button. Skipping is saved in the person's profile and never blocks access. When email delivery is not configured, the portal does not show a prompt that could not send verification. Members can open **Email alerts** later to enroll, change their address or turn notifications off. They must verify a new address before mail is sent. Notification delivery uses existing events and does not transmit donation-sheet data.
- To turn on email delivery, add the secrets `RESEND_API_KEY` and `EMAIL_FROM` to the Render service environment. `EMAIL_FROM` must be an allowed sender on a verified domain in Resend, for example `TMC Portal <notifications@your-verified-domain.example>`. Redeploy after configuring secrets. Neither secret belongs in the repository. The email queue retries transient failures and only emails notices created after verification; in-app notifications remain independent.
