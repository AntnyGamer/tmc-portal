# Background processing

The portal uses its existing PostgreSQL delivery records as persistent notification
queues rather than running another service. Push delivery checks for pending work
every 15 seconds; email delivery checks every 30 seconds. Task and announcement
emails honor provider retry deadlines, keep the same idempotency key, and retry
transient failures up to ten attempts within a conservative 23-hour notification
window. Stale claims are reclaimable after a restart. Push delivery still groups
related alerts and retains individual device cursors. Neither mechanism guarantees
delivery by the provider or by a device's operating system.

Integration checks run every five minutes and share the Diagnostics cache.
Two consecutive unavailable checks, at least four minutes apart, create an
administrator notification per sustained incident. A successful, explicitly verified check
resolves the incident, marks its outage notice read, and creates one recovery
notice for the original recipients who are still active administrators. A
merely configured or unprobed integration cannot confirm recovery. Clicking
either notice opens Diagnostics.
Google integrations report Access verified after a non-mutating provider access
check; the video worker reports Reachable after a successful health request.
Delivery checks report No queue issues when no monitored problems are detected,
without sending test messages or guaranteeing delivery. Simulated and Configured
are not verified success states. Probes must return an explicit recognized status;
missing or unexpected results are Unavailable.

The resource preview cache is process-local, with a 96 MiB total retained-byte
limit, 256 entries, 30-minute expiration and at most two simultaneous cache
fills. A cache entry is keyed by the configured Drive root, file ID, Drive
version and preview type; each request, including cache hits, checks current
file metadata and folder ancestry before using the entry. Original downloads
always bypass the cache. The background worker prioritizes recent portal uploads
and cycles through resources discovered by the existing Drive scan. It warms
small PDF previews, native Google-document PDF exports and available thumbnails.
Background-only exports stop at the 8 MiB per-entry cache limit. Unchanged
large exports are skipped for six hours (within a bounded version-keyed list),
while members can still stream their full previews on demand.
Existing Office-document and full video playback restrictions remain in place.

Supported raster images are converted to smaller WebP thumbnails where possible,
using the existing FFmpeg installation with a single thread, pixel/output limits
and a timeout. Transparent images retain alpha, and conversion failure falls back
to the existing image. Original Drive files and full-resolution image previews
remain unchanged. The cache is intentionally disposable on restart and is warmed
again automatically. It never exposes a private Drive URL or caches permissions.

On Linux hosts with both `pdftoppm` (Poppler utilities) and `prlimit` installed,
PDFs up to 8 MiB can also receive generated first-page JPEG thumbnails when
Google Drive does not supply one. The renderer handles one page and one job at
a time, limits output to 512 KiB, runs with a 512 MiB address-space limit and
times out after eight seconds. If the converter is missing, busy or unable to
render a document, the existing browser PDF preview remains available.

If neither Drive nor a compatible copy supplies a video poster, MP4, MOV and
WebM sources up to 16 MiB can receive a locally generated first-frame JPEG.
This requires FFmpeg and prlimit on Linux, verifies the original checksum,
limits the download to 15 seconds, and decodes one video at a time with an
eight-second timeout, 1 GiB address-space limit and 512 KiB output cap. It
does not prepare a full playable copy. Failed decode attempts are cooled down
for two minutes, while busy decoders remain retryable. Upload and poster staging
directories are removed after use; a periodic sweep discards only private
portal staging directories belonging to dead processes.

Background preparation does not evict thumbnails or previews used interactively,
unless a member actually requests an in-progress fill. New-upload and periodic
warming share in-flight tracking and a cooldown of 20 minutes after successful
checks or missing previews, and two minutes after transient failures.
Interactive requests still verify the current file version and permissions,
and new uploads retain priority.
