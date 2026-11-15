# Hosting investigation — November 15, 2026

GitHub remains the source repository and Neon remains the database. No production hosting change has been made. No candidate has yet demonstrated a measured speed improvement with this portal's full functionality.

## Findings

| Option | Fit for this portal | Work and evidence still needed |
| --- | --- | --- |
| Cloudflare Workers + Neon via Hyperdrive | Cloudflare now documents Express with `httpServerHandler` and supports `pg` via Hyperdrive. This can keep the existing authorization model and database. | Adapt static assets, request-scoped database connections, initialization/migration lifecycle, and secret access. Replace process-local login throttling with a shared enforcement mechanism. Verify scrypt, Google OAuth refresh, SQL transactions, role triggers, recurring cycles, and advisory locks in the actual runtime. |
| Vercel Node Functions + Neon | Official Express support uses Fluid compute and supports normal Node libraries; this is likely the smaller adaptation. This is an engineering assessment, not a measured result. | Export the app appropriately, serve `public/**` using Vercel assets, move startup migrations to a controlled step, close/reuse database connections correctly, and move throttling out of process memory. Benchmark cold authenticated API requests and Google edits, not just the HTML. |
| An always-on paid Node service, including paid Render | Closest to the existing Express process and PostgreSQL pool; removes Render Free's idle-spin-down limitation without a runtime rewrite. | Confirm cost with the owner and measure actual idle/active latency before changing the service plan. No purchase or plan change is authorized by this document. |
| Static frontend with the current Render Free API | Faster initial shell alone does not remove API wake-up delays. | Does not satisfy the startup-delay requirement for usable login and task data. |

Render documents spin-down after 15 idle minutes and approximately one minute to spin up. The current production service uses Free. Workers Free documents 10 ms CPU per request and 128 MB memory per isolate. Ten local scrypt samples on Windows Node 24.22.2 gave approximately **29 ms median wall time / 31 ms median process CPU** for one default hash check. These are local Node measurements, not Workers benchmarks. They make Free Workers a poor assumption for unchanged password verification; do not weaken existing hashes to fit a hosting limit. Trial the paid runtime or another full Node host instead.

Cloudflare's current Hyperdrive guide requires `pg` 8.16.3 or later. Confirm the installed lockfile version and runtime flags rather than relying on the older package range alone. PostgreSQL sessions already live in Neon; preserve the signed area and credential-version checks at every host.

## Pilot and cutover gate

Create a preview backed by an isolated Neon branch, with synthetic user credentials and the same source commit as the tested branch. Keep all production data and routing in place.

Measure at least 10 warm and 10 first-use-after-idle samples, including a gap longer than Render's 15-minute idle window. Record location, timestamp, commit, HTTP status, shell TTFB, personal login, overview, notifications, archive, and a real authorized sheet edit/readback. Repeat comparable measurements on Render without keep-alive traffic biasing the result.

The candidate must pass the full automated suite plus hosted verification of:

- Leadership and Other passwords, personal authentication, cookie restrictions and logout/revocation;
- both overview variants, archive pagination and history isolation, including direct API requests;
- administrator management of both areas and ordinary assignee-only mutations;
- unique leadership roles, progress concurrency, recurring rollover, notifications and reminders;
- restricted Google access and owner authorization, with no donation data persisted in Neon;
- migration idempotence and row-fingerprint preservation against the production copy.

Choose a concrete latency target before cutover (for example, p95 usable signed-in task view under two seconds for both warm and idle-start samples). Move production only if observed results improve materially on Render and all functional checks pass. Preserve an isolation-compatible rollback release and database recovery point.

Sources checked: [Render Free behavior](https://render.com/docs/free), [Workers Express guide](https://developers.cloudflare.com/workers/tutorials/deploy-an-express-app/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Hyperdrive pg guide](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-drivers-and-libraries/node-postgres/), [Express on Vercel](https://vercel.com/docs/frameworks/backend/express).
