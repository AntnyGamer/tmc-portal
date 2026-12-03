# Private video streaming for TMC Portal

This Cloudflare Worker streams private Google Drive videos to signed-in portal members.
It never sends Google OAuth credentials or Drive access tokens to a member's browser.
It uses per-file tickets and checks the portal session on every new stream/range request.

## Deployment

1. From `video-worker`, run `npx --yes wrangler@4.170.0 whoami` to verify the
   target Cloudflare account. Use the Workers Free plan. For staging, use a
   distinct Worker name and set `PORTAL_ORIGIN` to the staging portal's HTTPS
   origin. `wrangler.toml` targets the production portal backend. The Worker
   still accepts legacy `RENDER_ORIGIN` when `PORTAL_ORIGIN` is absent.
2. Run `npx --yes wrangler@4.170.0 deploy --dry-run` to validate the bundle and
   bindings. When ready to deploy to the chosen environment, run
   `npx --yes wrangler@4.170.0 deploy` and record the `workers.dev` URL.
3. For a new environment, generate a random 32-byte secret and set it with
   `npx --yes wrangler@4.170.0 secret put VIDEO_WORKER_SHARED_SECRET`. Use a
   distinct secret for each environment. When upgrading an existing Worker,
   retain its current secret unless deliberately coordinating a credential rotation.
4. Before deploying a portal version that uses the new Diagnostics probe,
   verify that `GET /health` on the deployed Worker returns HTTP `200` and
   `{"ok":true}`. It returns `503` and `{"ok":false}` when required local
   configuration is missing or invalid; it does not contact the portal or Google
   Drive or verify matching secrets. Also verify that `/` still returns
   `400` with `Invalid video link.`. Public uptime monitors can check
   `/health` without video tickets after these checks succeed.
5. Set `VIDEO_WORKER_ORIGIN` on the matching portal backend to the Worker's
   HTTPS origin, such as `https://tmc-private-video.<your-subdomain>.workers.dev`,
   and ensure its `VIDEO_WORKER_SHARED_SECRET` matches the Worker. Deploy the
   portal only after step 4 succeeds. Verify that the portal's `media-src`
   policy includes the exact Worker origin and Diagnostics reports Configured.
   Invalid tickets on a video route must still return `403`. Complete the
   authenticated playback and download checks below before calling the
   integration verified.

Keep the existing Google Drive credentials on the portal backend only.
Upload large MP4/WebM/MOV files via the TMC-owned Google Drive account,
into the already configured Shared or Admin-only resources folder.

## Security and limitations

- Do not enable public Google Drive sharing.
- Never commit the shared secret or OAuth credentials.
- Each ticket expires after ten minutes and is also invalidated by ending the
  original portal session, changing the account credentials, or disabling access.
- The portal rechecks session expiry, active status, credential version, portal
  group, current admin status for Admin-only scope, file MIME/size and Drive
  ancestry before every new GET, HEAD, seek or resumed download. Grants are not cached.
- A copied signed URL can potentially be reused while the original session
  remains active by someone imitating the original browser; this is not DRM.
  A recipient needs no portal cookie. User-Agent binding is spoofable. Tickets
  contain readable session/account identifiers; treat the complete URL as private.
  Ten minutes is the maximum ticket lifetime, not a promise of one-time use. The player renews links when seeking after expiry, and Download buttons obtain new tickets.
- Revocation affects subsequent requests. Bytes already downloaded, buffered or
  flowing in an authorized response cannot be recalled. An active full download
  or playback response can finish after logout or ticket expiry. The portal resets
  its own video element when closed/locked; external copies cannot be controlled.
- Worker playback streams directly from Drive. The portal backend handles authorization,
  same-origin retries, and preparation of compatible copies.
- The Worker honors complete single HTTP byte ranges, including suffix ranges,
  for playback and downloads. GET without Range returns the full file with 200;
  a valid Range returns 206; an unsatisfiable Range returns 416. HEAD returns
  metadata only. Multiple ranges are unsupported. If-Range falls back to a full
  200 because the proxy does not publish a strong version validator.
- Responses use `private, no-store`. A Cloudflare `FixedLengthStream` enforces the exact byte length without buffering the video and forwards client cancellation.
  No media cache or grant cache is enabled. Full ranges avoid forcing an extra
  broker and Drive request for every 8 MB of playback.
- Existing provider quotas still apply. No unlimited free allowance is guaranteed.
- Google Drive must support HTTP Range on the requested file; one validated Googleusercontent redirect can be followed without credentials.
- Portal uploads remain capped at 25 MB. Upload large videos through Google Drive
  as the TMC owner; watch and download them through the portal.
- Resource folders have no application item-count limit. Browse 100-item pages
  using Show more files. Each page revalidates portal scope and folder ancestry;
  search covers loaded files, and partial dashboard counts show a `+` suffix.

## Playback recovery

The player retries through the signed-in portal when the Worker stream fails or
the browser cannot load its metadata. The portal relay supports the same byte
ranges and checks the same Drive folder permissions. If the Worker is unavailable,
the portal uses the same-origin route from the start.

The portal queues conversion to H.264 and AAC for high-bitrate originals and when
the browser cannot decode an original's video. It stops the original stream during
preparation and loads the playable copy directly through the signed-in portal.
The first play may take time, especially for large recordings. Playback no
longer waits for the optional poster once the compatible MP4 is published.
Backend logs report download, encoding, and local publication durations without file identifiers.
Install FFmpeg on the Oracle backend. The portal runs one conversion at a time,
using up to two encoder threads, and caps
automatic conversion at a 2 GiB source and 20 minutes of processing. The original
can be downloaded separately.

Converted MP4s and posters are published by an atomic move into a private
process-owned temporary directory on the Oracle backend, outside the public
site. No new preview files are uploaded to Google Drive. The original remains
untouched. Each local media request validates the live portal session, current
Drive folder ancestry and original checksum, and the viewer's temporary lease.
Local playback supports full and single-range responses; originals still stream
through the Worker, and downloads always save the original.

Multiple viewers share a temporary conversion within the same portal scope.
Files are deleted when the last preview closes, or after five minutes without
a viewer heartbeat; active conversions finish before cleanup. Queued conversions
with no remaining viewers are skipped. Startup and
periodic cleanup remove abandoned process directories after crashes. The store
caps published previews at 4 GiB in total and checks available space before
starting a conversion. An output-size/free-space watchdog aborts an encode if
it exceeds reserved capacity or disk headroom becomes too small. The system temporary directory must reside on a volume
with sufficient space; set TMPDIR to a private local-disk location if necessary.
Existing legacy Drive preview files are still handled by the old orphan cleanup.

The conversion queue permits at most one request per account, three pending
jobs globally, and six new jobs per account per hour. The converter still needs
sufficient disk and CPU; on CPU-constrained hosts large videos may not finish.

## Credentials and least privilege

The Worker shared secret authenticates the server-to-server broker; portal
`SESSION_KEY` signs the file/mode/scope/session tickets and stays on the portal backend.
Google client secrets and refresh tokens stay on the portal backend. Only the short-lived
Google access token crosses the authenticated HTTPS broker connection to the
trusted Worker, which uses it only at the fixed Google Drive API URL. Google
a single HTTPS Googleusercontent media redirect is allowed with the OAuth token omitted; other redirects, errors, and upstream headers are never relayed verbatim.

The access token retains the scopes of the existing owner authorization. It is
**not** cryptographically confined to the requested folder or file. The portal's
folder allowlist is an application boundary; the Worker and its account must be
trusted. Keep Shared and Admin-only roots distinct, with neither inside the other,
and never configure the broader TMC Files parent or donor folder as either root.
Use a separate Drive OAuth client/grant from Sheets where feasible. Google
recommends `drive.file` for individually app-authorized files, but changing the
existing grant blindly can break discovery of files uploaded directly to Drive.
A true reduction needs an inventory and explicit app authorization of existing
and future files, preserving portal document uploads/rename/trash. Do not change
scopes or Drive permissions as part of deployment without verifying that flow.

Do not log broker request/response bodies, `Authorization`, the shared-secret
header or full signed URLs. Wrangler disables persisted Worker invocation logs,
Logpush and traces. Review any account-level logs, Tail consumers, analytics,
error reporting and reverse proxies separately; redact query strings and secret
headers before temporarily enabling diagnostics. Wrangler also disables public
version URLs. The app itself logs no Google error bodies or ticket URLs.

Official references: [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth),
[Drive downloads and ranges](https://developers.google.com/workspace/drive/api/guides/manage-downloads),
[Wrangler observability](https://developers.cloudflare.com/workers/wrangler/configuration/#observability).

## Quotas and cost controls

Cloudflare currently documents 100,000 requests/day on Workers Free, 10 ms CPU
per HTTP request and 128 MB memory. Streaming HTTP responses have no enforced
body-size limit and can continue while the client remains connected. Each seek,
HEAD, retry or resumed download still consumes requests; every authorized media
request also uses portal/DB resources and Google API quota. Stream disconnections,
runtime updates and provider restrictions can still interrupt a transfer.

Check the actual Google Cloud project quotas, download/egress allowance and
billing status before launch. Google documents request quotas separately from
download/egress limits and evolving billing thresholds. Drive may throttle a
popular file or the shared organization account. The proxy fails closed on
upstream errors and does not create an automatic retry loop. Start on Free,
confirm any paid-plan settings, set usage/budget alerts, and inspect usage during
staging; neither provider has been configured or billed by this review.

References checked November 18, 2026:
[Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/),
[Drive usage limits](https://developers.google.com/workspace/drive/api/guides/limits).

## Required staging acceptance test

Automated tests use mocked Google I/O and a generated 1 GiB byte stream with
size/SHA-256 checks. They do not establish real Drive or browser compatibility.
Native controls/inline playback are wired, but codec support depends on the
browser: test an MP4 containing H.264/AAC, including its actual metadata layout.
MOV/WebM support varies; unsupported codecs should show the download fallback.

Before calling this production-ready, record results for a real, private ~1 GB
MP4 in each resource scope:

1. Log in as member and admin; verify discovery, playback past the former 8 MB
   boundary, seeks near the beginning/middle/end and fullscreen.
2. Test current desktop Chrome/Edge, Firefox and Safari, Android Chrome and iOS
   Safari, including inline/fullscreen transitions. Confirm media request
   User-Agent remains compatible with ticket binding (native players may vary).
3. Download the entire original. Compare byte size and SHA-256 with the owner
   copy. Interrupt and resume; if the file changed or If-Range is present, expect
   a complete 200 restart rather than blindly appending to an old copy.
4. Check missing/invalid/expired tickets, no login and member/Admin-only isolation.
   Retry a copied URL with the matching User-Agent to confirm the documented
   bearer limitation; logout, deactivate, demote, change portal group/password,
   move/trash the file, then confirm *new* requests are denied as appropriate.
5. Throttle bandwidth and go offline/reconnect. Confirm seeking/retry works and
   closing the player cancels the request. Reopen for a fresh ticket after expiry.
6. Confirm original media responses come from the Worker, with compatible
   previews streamed only from the authenticated portal backend. Inspect
   responses and sanitized diagnostics for absence of OAuth credentials.
7. Compare Worker request/CPU counts, Google quota/egress and portal traffic
   before/after testing. Verify account alerts and absence of unexpected charges.

Do not merge or deploy production until those results are reviewed and the owner
explicitly authorizes it.
