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
administrator notification per sustained incident. A passing check resolves the
incident, marks its outage notice read and notifies the original recipients who
are still active administrators. Clicking either notice opens Diagnostics.
Google checks report Access verified after checking access without writing data;
the video worker reports Reachable after its health check. No queue issues means
no monitored delivery problems were found, not that delivery was verified.
Configured and Simulated do not confirm recovery. Missing or invalid probe
results report Unavailable.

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

## Assignments and leadership

The server enables live integrations and administrative workers only with
`NODE_ENV=production`, `TMC_DEPLOYMENT_BRANCH=main` and
`TMC_DEPLOYMENT_PREVIEW=false`. Keep separate databases for development,
previews and production. New built-in rules are on by default and can be
paused in Automations. No additional scheduler is needed.

Every five minutes a transaction claims the assignment scan. The task,
its unique source, assignment notice and activity entry commit together.
Deleting a task cancels that occurrence even after trash cleanup. A new
monthly, quarterly or yearly task follows completion and the five-minute
undo window. It retains the original day where possible, including after
February. Supporting links stay with the individual record. Use a restricted
Drive file or folder shared with the intended readers. Everyone who can read
the task can see the URL. The portal never changes Drive permissions.

* Active members and volunteers who joined and activated within the last
  30 days get one seven-day Getting Started task. Checking off the steps
  completes that task. Dismissing the checklist retires it.
* An accepted, unblocked assignment gets a follow-up after one day overdue
  and a single escalation after seven days to an eligible department head
  or executive. Date-only deadlines run through the end of the Eastern day.
  Missed goal cycles have a seven-day cooldown. At most three late or missed
  notices per recipient are queued in 24 hours. Task email and push settings
  still apply. The portal rechecks the assignee, date and status at delivery.
* The Dashboard shows assignment exceptions and vacant offices to assignment
  managers. Event managers see staffing gaps within 14 days when a minimum
  has been set. Only active participants marked as staff and going count.
  Leadership gets one weekly portal summary when there is work in scope.
* Custom rules support Monday and first-of-month schedules in Eastern time,
  a delivery condition, role recipients, portal plus email, and assigned tasks.
  Enable a rule before the next period starts. Tasks are due in seven days
  or at the public event start. Cancelling or rescheduling a public event
  retires its unchanged assignment. Rule-created tasks cannot trigger the
  overdue condition in another rule. Assignment rules recheck the author’s
  automation and assignment permissions. Custom email also requires
  `TMC_AUTOMATION_EMAIL_ENABLED=true` and an eligible recipient.
* Check Automations for execution history, Diagnostics for stalled processing
  and Fundraisers for [financial exceptions](fundraisers.md#financial-review-and-acknowledgments).
  Verify uncertain sends with the provider before contacting anyone again.

## TMC obligations

The calendar uses TMC's November 27, 2026 NJ incorporation, IRS determination
letter, organizational minutes, bylaws and current SAM registration. Tasks
appear up to 60 days ahead. Open tasks follow the office holder until manually
reassigned. Enter an approved extension on the affected task. Retain proof in
Drive and confirm completion in Tasks. The portal makes no government
submissions, approvals or payments and never completes an obligation itself.

* **Treasurer** — TMC's first short fiscal period ends December 31, 2026.
  The [annual IRS return or notice](https://www.irs.gov/charities-non-profits/annual-exempt-organization-return-due-date)
  is due May 17, 2027 after weekend adjustment. Check [990-N eligibility](https://www.irs.gov/charities-non-profits/annual-electronic-filing-requirement-for-small-exempt-organizations-form-990-n-e-postcard)
  each year. This is an information filing. No tax payment or sales tax
  schedule is configured. The first month-end after each fiscal year is an internal target
  for the Board financial summary. Only after a formal fiscal change, record
  the new short period's closing date in `TMC_FISCAL_CHANGES` as YYYY-MM-DD.
  Retain prior transitions in chronological order, separated by commas.
* **NJ charities** — Review the [small-charity exemption](https://law.justia.com/codes/new-jersey/title-45/section-45-17a-26/)
  before solicitation, when compensation changes and at year-end. Register
  gifts of at least $8,000 prompt an early review. Gross gifts above $10,000
  give a separate 30-day estimate. Other qualifying gifts can move that
  date earlier. Verify actual statewide and nationwide activity, exemption
  status and any registration or renewal dates separately.
* **Secretary** — Confirm the November 30 anniversary-month [NJ annual
  report](https://www.njportal.com/DOR/AnnualReports/) date against the
  Treasury notice. November 1 is an internal Board preparation target.
  The first officer election is due by November 28, 2027. Adjust subsequent
  dates to the adopted schedule and arrange the required written notices,
  elections and minutes outside the reminder system.
* **SAM.gov** — Check continued need before the recorded December 23, 2027
  expiration. Use the actual [renewal](https://sam.gov/entity-registration)
  date for the next task. Expirations can change when renewed early.
