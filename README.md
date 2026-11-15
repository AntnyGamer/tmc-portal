# The Moral Coalition — Leadership & Tasks Portal

A single-purpose private portal for the organization's ranked leadership directory and tasks. It does **not** replace the public Wix site. The main screen has just two tabs (Current and Future), a ranked list of people and their tasks, and a collapsed Completed tasks section at the very bottom. Administrator editing controls stay out of sight for ordinary members. Only the assigned person can mark a task done.

The public `/roles` page contains the 19 leadership position descriptions, 57 example duties, and hierarchy guidance from the organization's Leadership Position Descriptions Google Doc. It is linked from both the login screen and the signed-in header and works without JavaScript. Its source is `content/roles.json`; `npm run build` renders the page and versions its stylesheet.

All application and deployment configuration is maintained in this repository. The repository is public at the owner's request; credentials and member/task data stay in the deployment environment and database. `render.yaml` manages the existing service at `https://tmc-leadership-portal.onrender.com` through the `tmc-leadership-portal` Render Blueprint. The previous `site/tmc-leadership-portal` branch in Road-Conquest has been removed.

## Branding

The login screen, compact header, and favicon use the **original TMC flag-and-cross emblem** from the official TMC Wix Media Manager. Optimized 74/148/222-pixel WebP variants and a separate 32-pixel favicon are served locally from `public/assets`, with no third-party image request. These are resized copies of the original emblem.

## Access model

- Everyone first enters the configured shared entry password, then chooses their name and enters their individual password.
- A single person can hold multiple ranked leadership roles; all of that person's tasks stay under one profile.
- Each person can complete **only their own assigned tasks**. The server verifies ownership, including for administrators.
- Administrators can create people, add or remove roles, reset individual passwords, grant or revoke administrator permissions, and manage task assignments and the completed-task archive. One administrator must remain.
- Administrators can add someone with only a name and one or more roles. Their personal password is **not required at creation**; it can be set later from Edit. Until a password is set, the person appears in task lists but cannot sign in or complete tasks.
- The initial administrator is Anthony Bongiovanni (his personal password is stored only as a salted scrypt hash in PostgreSQL; it is not included in source code).
- There is no separate administrator password or administrator unlock screen. Administrator access comes from the member's account setting.
- Login sessions use signed HttpOnly, SameSite=Strict cookies backed by the PostgreSQL `portal_sessions` table. Personal sign-in atomically rotates the gate session; logout revokes the server-side session. Password resets and permission changes invalidate previous member sessions. Production cookies are Secure.
- Lock clears private state, forms, dialogs, and rendered content. It coordinates across tabs, rejects stale responses, and provides a retry if server logout cannot be confirmed.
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

## Data structure

- Ranks are seeded from the official TMC Leadership Position Descriptions document (November 12–13, 2026 revision), with the exact 19-rank order.
- People are editable under their ranks; there can be multiple people in a rank.
- Tasks belong to people with a title, notes, due date, and status (`current`, `future`, `completed`). Completion time is retained.
- The schema is automatically created at service startup; no real assignments are invented.

## Security and hosting caveats

Render free web services can idle and need time to wake, even though this site itself has a lightweight frontend. For consistently fast response times choose an always-on service or edge hosting with a compatible API backend. Neon stores the persistent data even if the Render instance restarts. Keep the repository private if future internal material is added to source, even though no passwords or task data should ever be committed.

## Endpoints

`GET /health`, `GET /api/session`, `POST /api/login`, `GET /api/people-options`, `POST /api/member`, `POST /api/lock`, `GET /api/overview`, `GET /api/archive`, `POST/PATCH/DELETE /api/people`, `POST/PATCH/DELETE /api/tasks`, and `POST /api/tasks/:id/complete`. Unknown API routes return JSON 404 responses.

The session-store upgrade requires existing users to sign in again once. It adds a session table and archive index; it does not delete people or tasks.
