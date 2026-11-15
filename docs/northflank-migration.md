# TMC Portal — Northflank migration

**Status:** Deployment-ready repository changes only. Do not shut down Render or change the public link until the Northflank service has passed the checks below.

## Why this destination

Northflank's Developer Sandbox currently includes up to $20/month of resources for two always-on services; it is not advertised for production guarantees. This is a potential improvement over Render Free's approximately one-minute cold start after 15 minutes idle. The existing Express backend can run unchanged as a long-running Node process. **Neon stays the sole PostgreSQL database; never export its data to a second production database.**

## One-time setup (owner-controlled)

1. Create or sign in to a Northflank account at https://app.northflank.com/ and select the **Sandbox** plan if eligible. Verify the plan and quotas before creating resources; don't enable pay-as-you-go without approval.
2. Link GitHub repository `AntnyGamer/tmc-leadership-portal` in Northflank. Create a project in `us-east1` (Neon currently uses AWS `us-east-1`).
3. Create a **Combined** service named `tmc-leadership-portal`. Use the repository's tested migration branch for the pilot, with the root `Dockerfile` as the build method; configure automatic builds from `main` only after cutover. A combined service is sufficient—no separate build service or database add-on is needed.
4. Set **one instance**, an eligible compute size, and a **public HTTP port 3000**. Choose the largest compute size included in the Sandbox allowance that fits. Configure a `GET /health` readiness check. Keep `NODE_ENV=production` (provided by the Docker image).
5. Configure the runtime environment under **Secrets**, not GitHub, commit files, Docker build arguments, or screenshots. For a safe pilot, use a disposable PostgreSQL test database and synthetic passwords; do not expose any real account data:
   - `DATABASE_URL`: isolated staging database (production cutover later uses the same existing Neon production URL as Render).
   - `SESSION_KEY`: long random secret.
   - `VIEW_PASSWORD_HASH`: scrypt hash of a test Leadership shared password.
   - `OTHER_PASSWORD_HASH`: distinct scrypt hash of a test Other shared password.
   - `GOOGLE_SHEETS_CREDENTIALS_JSON`: omit during staging; do not test writes against the live donation sheet.
   - `BOOTSTRAP_OWNER_PASSWORD_HASH`: do not set during staging or copy over unless intentionally needed.
6. Build and open the generated HTTPS `*.northflank.app` hostname. Confirm `/health` returns `{"ok":true}`, the login page renders, and both shared and personal authentication work with synthetic accounts. Verify restricted API access, password resets, task operations, and deployment logs. Never rely on `/health` alone.
7. Benchmark both warm requests and first requests after 20+ minutes idle, including actual sign-in and overview. Northflank should remain available while Render Free would normally sleep.
8. **Only after successful tests**, update the service to the tested `main` commit and copy the existing production **runtime** secrets securely. The production `DATABASE_URL` must point to the **existing** Neon database. Keep the startup schema initialization and role checks as implemented; do not manually import or reset accounts.
9. Confirm people, tasks, assignments, permissions, donation-sheet access, and notifications against pre-cutover counts. Users will need to sign in again on the new hostname because browser cookies are domain-scoped. Avoid running production on two hosts indefinitely because both can advance cycles and send notifications; keep Render only for a short, monitored rollback window.
10. Update organization links from the Render hostname to the new URL or a custom subdomain and update any canonical `/roles` link. Set `PUBLIC_BASE_URL=https://<new-hostname>` for the **unmerged email feature PR #8** before enabling email delivery so verification and alert links point to the correct site.
11. Once the new portal is verified and links updated, disable Render auto-deploy and retire the old service. Retain Neon and GitHub. Keep Render until the new service passes all checks.

## Docker image

The root `Dockerfile` uses Node 24, installs production dependencies, runs the existing server test and asset build, listens on port 3000, and runs as the unprivileged `node` account. `.dockerignore` excludes local environment and secret files. No secrets are built into the image. The current `render.yaml` is preserved until cutover so the existing site remains usable.

## Rollback

If Northflank fails, restore the Render service without deleting Neon data, return the public link to Render, and stop the new service to prevent duplicate background work. Do not change or rotate live secrets during a rollback unless there is evidence of exposure.

## Documentation

- Northflank: https://northflank.com/docs/v1/application/getting-started/build-and-deploy-your-code
- Northflank Sandbox pricing: https://northflank.com/pricing
- Northflank secrets: https://northflank.com/docs/v1/application/secure/inject-secrets
- Render Free spin-down: https://render.com/docs/free
