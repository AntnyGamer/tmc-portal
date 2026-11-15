# The Moral Coalition — Leadership & Tasks Portal

A single-purpose private portal for the organization's ranked leadership directory and tasks. It does **not** replace the public Wix site. The main screen has just two tabs (Current and Future), a ranked list of people and their tasks, and a collapsed Completed tasks section at the very bottom. Administrator editing controls stay out of sight for ordinary members. Only the assigned person can mark a task done.

The public `/roles` page contains the 19 leadership position descriptions, 57 example duties, and hierarchy guidance from the organization's Leadership Position Descriptions Google Doc. It is linked from both the login screen and the signed-in header and works without JavaScript. Its source is `content/roles.json`; `npm run build` renders the page and versions its stylesheet.

All application and deployment configuration is maintained in this repository. The repository is public at the owner's request; credentials and member/task data stay in the deployment environment and database. `render.yaml` manages the existing service at `https://tmc-leadership-portal.onrender.com` through the `tmc-leadership-portal` Render Blueprint. The previous `site/tmc-leadership-portal` branch in Road-Conquest has been removed.

## Branding

The login screen, compact header, and favicon use the **original TMC flag-and-cross emblem** from the official TMC Wix Media Manager. Optimized 74/148/222-pixel WebP variants and a separate 32-pixel favicon are served locally from `public/assets`, with no third-party image request. These are resized copies of the original emblem.

## Access model

- Everyone first enters the configured shared entry password, then chooses their name and enters their individual password.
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

Requirements: Node.js 20+ and PostgreSQL 14+ (Neon compatible).

```bash
npm install
export DATABASE_URL='postgresql://...'
export SESSION_KEY='long-random-secret'
export VIEW_PASSWORD_HASH='salt:64-byte-scrypt-hash-in-hex'
node server.js
```

Generate a shared-entry password hash in an interactive terminal. The password is hidden and is not passed through shell arguments or shell history:

```bash
node scripts/hash-password.js
```

Set `NODE_ENV=production` when served behind HTTPS, so cookies get the `Secure` attribute. Render supplies `PORT` automatically.

Copy the resulting hash into `VIEW_PASSWORD_HASH` in the deployment's private environment settings. Keep the hash and password out of source control. Updating the environment requires a deployment to take effect.

For development, use Node.js 24.15+ (or 22.22.2+) to run the current DOM test dependency. Run `npm ci` followed by `npm test` for the complete API, DOM, and isolated PostgreSQL-engine suite. Production installs omit development dependencies; `postinstall` runs the server tests and generates the versioned asset files. `npm run build` can also regenerate assets after frontend changes. Commit the resulting hashed files and updated HTML together; the build retains existing hashed files for older pages.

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

## Endpoints

`GET /health`, `GET /api/session`, `POST /api/login`, `GET /api/people-options`, `POST /api/member`, `POST /api/lock`, `GET /api/overview`, `GET /api/archive`, `POST/PATCH/DELETE /api/people`, `POST/PATCH/DELETE /api/tasks`, `POST /api/tasks/:id/complete`, `PATCH /api/tasks/:id/progress`, `GET /api/tasks/:id/history`, `GET /api/notifications`, `POST /api/notifications/read`, `POST /api/tasks/:id/blocked`, `POST /api/tasks/:id/undo`, `GET /api/trash`, and `POST /api/tasks/:id/recover`. Unknown API routes return JSON 404 responses.

The session-store upgrade requires existing users to sign in again once. It adds a session table and archive index; it does not delete people or tasks.
