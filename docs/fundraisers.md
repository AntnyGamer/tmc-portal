# TMC fundraiser register

Open **Register** at `/pos` or use Register in the portal navigation. On phones the link is in **More**. The register needs an internet connection. Cash, Zelle and Cash App work without Square.

The Register is always available to authorized operators. Choose a fundraiser only when a payment belongs to one. Managers can configure default payment methods and products in Register settings; cash remains enabled. General payments are recorded under the internal General register ledger category.

## Access and setup

1. The portal owner can edit a person in **Member roster**. Use **Operate the fundraiser register** for a member or volunteer. For leadership, the same control and **Manage fundraisers** are in **Extra Permissions**. Existing administrators with default permissions have both. An explicit permission list replaces administrator defaults.
2. In **Management → Fundraisers**, create a fundraiser. Set the suggested dollar amounts, optional products, payment methods and optional payment instructions. New fundraisers start with the TMC Zelle and Cash App links from the fundraiser handout. Enable the methods you need and verify the instructions and payment links. Payment links are optional. Check any configured link with a separate device before opening the register.
3. Under **Register access**, a manager can narrow the operator list per fundraiser. Managers retain access. Close a fundraiser to stop new sales while retaining its history.
4. The automatic PR preview has a fictional community drive. Its manual entries are marked as practice. Zelle and Cash App show practice QR codes containing only the method, amount and a sample confirmation ID. Enter that ID to practice recording the transfer. Never send money or use real donor details in a preview.

## At checkout

Choose **Donation** for a contribution or **Purchase** for a sale. Tap a preset or enter cents. For products, the keypad changes only the custom amount added to the basket. Confirm cash received and return the displayed change. Never enter payment card details in any field.

For **Card**, choose **Tap to Pay** or **QR code** (minimum $1.00). Tap to Pay opens the Square Point of Sale app on an iPhone or Android phone with Tap to Pay enabled. The browser hands off the exact amount, checkout reference and signed callback state, and returns to `/pos` automatically after payment. The portal never trusts the return URL alone: the server verifies every completed payment directly through Square's REST API before marking it **Paid (Square-verified)**. If the phone does not return automatically, use **Check Square status** (which also searches Square by checkout reference) or enter the Square payment/order ID under **Verify by Square ID**. Multiple operators can take card payments simultaneously on separate phones.

**QR code** creates a single-use Square-hosted checkout for the exact register amount. Scan it with a customer's phone or open the checkout link; no app is required. The register checks the linked Square order automatically, or choose **Check now**. Cancel unused checkouts in the register to deactivate the link. If cancellation or payment is uncertain, check the same checkout again before collecting another payment. A checkout cannot use both card options.

For **Zelle** and **Cash App** in production, choosing the method creates an **Awaiting transfer** checkout with a unique reference (`TMC-XXXXXXXX`).
- **Cash App** QR codes and links officially support pre-filled amounts via `https://cash.app/$cashtag/<amount>`, and do **not** officially support pre-filled memo/note query parameters.
- **Zelle** QR codes stay untouched in their official `enroll.zellepay.com` format because banking apps do not reliably honor custom amount or memo fields inside static QR codes.
- Have the payer include the displayed `TMC-XXXXXXXX` reference in the memo/note. If the Gmail monitor is configured and detects an authenticated matching payment email, the checkout updates automatically as **Email-detected**. Otherwise (or if a reference was omitted or delayed), open **Confirm manually** and enter the confirmation ID after verifying receipt in TMC's account.

Share or save a receipt before choosing **Next sale**. Managers can reopen a transaction for another copy. Donation receipts identify the amount and organization without making a tax determination. Optional donor details are validated before payment and used for donation log synchronization, restriction tracking and explicitly requested acknowledgments; they are never included in receipts, ledger exports or payment verification.

## Square Point of Sale configuration

The portal integrates with the **Square Point of Sale API** (iOS `square-commerce-v1://` and Android `intent:#Intent;action=com.squareup.pos.action.CHARGE`) for phone-based Tap to Pay without dedicated hardware or paid subscriptions, paired with direct server-side verification over Square's REST API v2 (`/v2/orders`, `/v2/payments`, `/v2/refunds`, `/v2/locations`). The QR option uses `/v2/online-checkout/payment-links` with a persistent per-sale idempotency key and linked order. No Square npm SDK dependency is required.

1. Create a Square application in the Square Developer Console and note the **Application ID**, **Access Token** and **Location ID**. Ensure the Access Token has read/write permissions for Payments, Orders and Refunds (`PAYMENTS_READ`, `PAYMENTS_WRITE`, `ORDERS_READ`, `ORDERS_WRITE`, `MERCHANT_PROFILE_READ`).
2. Under **Point of Sale API** settings in the Square Developer Console, register the exact HTTPS Web Callback URL matching `PUBLIC_BASE_URL` (default: `https://<portal-origin>/pos`).
3. Create a Square webhook subscription pointing to `https://<portal-origin>/api/pos/square-webhook` subscribed to `payment.created`, `payment.updated`, `refund.created`, `refund.updated` and `order.updated`. Copy the **Signature Key** into `SQUARE_WEBHOOK_SIGNATURE_KEY`.
4. **Sandbox testing**: Square's mobile Point of Sale app does **not** support Sandbox app-switching. With `NODE_ENV=production`, `TMC_DEPLOYMENT_BRANCH=main`, `TMC_DEPLOYMENT_PREVIEW=false`, Sandbox credentials (`SQUARE_APPLICATION_ID=sandbox-sq0idb-...`), and `SQUARE_POS_LIVE=false`, the Register runs **Complete test payment** through Square's Sandbox Payments API using `cnon:card-nonce-ok` so server verification, processing fees, refunds, cancellations and webhook signature checks can be tested end-to-end against Square's real Sandbox environment. The QR option uses the Sandbox Payment Links API and its hosted test checkout instead. Never enter real card details there.
5. **Production activation**: Live payments require **all** of: `SQUARE_POS_LIVE=true`, `NODE_ENV=production`, `TMC_DEPLOYMENT_BRANCH=main`, `TMC_DEPLOYMENT_PREVIEW=false`, an HTTPS `PUBLIC_BASE_URL`, and non-sandbox Square credentials. Live card mode is hidden unless complete configuration is present. Keep all tokens server-side and never commit secrets.
6. Optional overrides: `SQUARE_POS_CALLBACK_URL`, `SQUARE_WEBHOOK_NOTIFICATION_URL`, `SQUARE_API_VERSION` (defaults to `2026-11-18`) and `SQUARE_MERCHANT_ID`.

## Gmail read-only Zelle and Cash App detection

Automatic transfer detection uses the Gmail API with **`https://www.googleapis.com/auth/gmail.readonly`** scope on `themoralcoalition@gmail.com` via existing `google-auth-library` owner OAuth infrastructure. No additional processing fees or paid services are introduced.

1. In Google Cloud Console (same OAuth project used for Drive/Sheets where practical), enable the **Gmail API** and authorize an external-published OAuth refresh token for `themoralcoalition@gmail.com` with scope `https://www.googleapis.com/auth/gmail.readonly` only. (Tokens from an app left in Testing mode expire after 7 days.)
2. Set `GOOGLE_GMAIL_CREDENTIALS_JSON` to the authorized-user JSON (`{"type":"authorized_user","client_id":"...","client_secret":"...","refresh_token":"..."}`). On startup and health checks the server verifies `users/me/profile` matches `themoralcoalition@gmail.com` before reading any messages.
3. **Verified incoming notification formats** (inspected directly in `themoralcoalition@gmail.com`):
   - **Cash App** (`cash@square.com`, and future `noreply@notifications.cash.app` noted in Cash App's own footer): `Subject: Payment received`, `multipart/alternative` where `text/plain` omits memo, status and transaction number while `text/html` contains the payer note (`For <memo>`), `+$X.XX`, `Complete`, `Payment received`, `Deposited to Cash balance`, and `Transaction number #D-...` (normalized without leading `#`). Both MIME parts are read; `Sender:`/`Recipient:` names are never extracted.
   - **Fulton Bank Business Zelle** (`fultonbankzelle@customercenter.net` — matched by exact address, **not** all of the shared `customercenter.net` domain): `Subject: We deposited your payment`, HTML-only template `Email ID: ZEL913` with `Confirmation Number`, `Amount`, ignored `From`, and `To` (masked account suffix after `#####`). Note: the inspected `ZEL913` deposit email did **not** include a memo row (likely left blank by the sender); if Fulton Bank omits payer memos on deposit emails, those transfers safely appear in **Reconciliation** for manual confirmation without guessing.
   - **DKIM alignment**: Gmail's `mx.google.com` `Authentication-Results` emits `header.i=@square.com` / `header.i=@customercenter.net` (as well as `header.d=` on some senders), so alignment checks both `header.d` and `header.i`.
4. Optional environment variables: `GOOGLE_GMAIL_ZELLE_ACCOUNT_LAST4` (verifies the masked account suffix in Fulton Bank's `To` row when set), `GOOGLE_GMAIL_ZELLE_SENDERS` and `GOOGLE_GMAIL_ZELLE_DOMAINS` (only if TMC adds/changes banks).
5. **GoFundMe email monitoring (opt-in, format pending sample)**: Set `GOOGLE_GMAIL_GOFUNDME_ENABLED=true` (or specify non-marketing addresses in `GOOGLE_GMAIL_GOFUNDME_SENDERS`) to surface incoming GoFundMe donation notifications sent to `themoralcoalition@gmail.com`. Marketing senders (`marketing.gofundme.com` and `marketing.*` subdomains) and non-donation notices are ignored, and donor names are never extracted or stored. Because no genuine GoFundMe donation receipt has been inspected in `themoralcoalition@gmail.com` yet, all detected GoFundMe emails remain **Unmatched** for manual reconciliation until a real sample confirms the exact template.

## Fulton Bank sync via Plaid Trial plan (optional, alongside Gmail)

Plaid offers a free **Trial plan** (US/CA teams created on or after April 15, 2026) covering up to **10 live Production Items** including `POST /transactions/sync`. It can run alongside the Gmail transfer email monitor with no extra fee under that cap (verify Fulton Bank availability inside the Plaid Dashboard before linking).

- Set `PLAID_CLIENT_ID`, `PLAID_SECRET`, and `PLAID_ACCESS_TOKEN` (plus optional `PLAID_ACCOUNT_ID` and `PLAID_ENV=production`, or `sandbox` for testing). Only `production.plaid.com` and `sandbox.plaid.com` are allowed, and `production` requires `NODE_ENV=production`, `TMC_DEPLOYMENT_BRANCH=main`, and `TMC_DEPLOYMENT_PREVIEW=false`.
- The worker polls `/transactions/sync` every 5 minutes (plus **Sync Fulton (Plaid)** in **Reconciliation**), stores only an opaque sync cursor in `pos_plaid_state`, and restarts cleanly from the saved cursor if Plaid returns `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`.
- Only posted inflows (`pending !== true`, `amount < 0`, USD) matching Zelle, GoFundMe, or a `TMC-XXXXXXXX` checkout reference are recorded. Descriptions and counterparty names are scanned only in memory for `TMC-XXXXXXXX` and payment-type keywords, then discarded immediately.
- **Coexistence with Gmail**: When a deposit carries a unique `TMC-XXXXXXXX` reference matching an already paid or email-detected Zelle sale of the exact amount, it stamps `reconciled_at` without creating a duplicate ledger entry or duplicate donation-log write. If the checkout is still `awaiting_transfer` with exact amount and window, it marks the sale `paid` (`provider_verified`, shown as **Bank-verified (Plaid)**). Deposits without a unique reference and GoFundMe batched payouts stay **Unmatched** for manual reconciliation.

### Security and matching rules

- **Authentication**: Messages in Spam/Trash, replies/forwards (`Re:`/`Fwd:`/`In-Reply-To`/`References`), and messages not delivered to `themoralcoalition@gmail.com` are ignored. Gmail's own `mx.google.com` `Authentication-Results` header must verify `dmarc=pass` or aligned `dkim=pass` + `spf=pass`. Unauthenticated notifications are flagged for manual review and never auto-matched.
- **No name matching**: Sender, donor, customer and account holder names are never extracted, stored, checked or required. Missing, misspelled or mismatched names never reject or delay a payment.
- **High-confidence auto-match only**: Automatic recognition requires an authenticated incoming email, matching payment method, exact USD amount, exact unique `TMC-XXXXXXXX` checkout reference, timestamp inside the checkout window (`created_at - 2 min` to `created_at + 24 h`), and matching configured destination (`$cashtag` or Zelle token) when present in the email.
- **Simultaneous identical amounts & safety**: Missing references, duplicate references, mismatched amounts, reused references, destination mismatches and duplicate provider transaction IDs never auto-match; ambiguous or unmatched emails appear under **Management → Fundraisers → Reconciliation** for manual matching or dismissal.
- **Distinction from provider settlement**: Auto-matched transfers are explicitly labeled **Email-detected** (never **Square-verified** / provider-verified). Managers can mark them **Statement reconciled** after checking actual bank/Cash App records. Raw email bodies and personal names are never persisted.

## Reconciliation and historical records

The startup migration adds/updates `pos_fundraisers`, `pos_sales`, `pos_audit`, `pos_payment_events`, `pos_plaid_state`, `pos_donation_sync` and the `pos_ledger` view. Keep these in normal PostgreSQL backups. Historical card records from a retired processor remain intact in `pos_sales`, `pos_audit`, `pos_ledger`, reports and CSV exports as read-only archived card records; do not delete them.

Fundraiser totals include reviewed, assigned bank income not linked to a register sale, minus assigned expenses. Link deposits to existing register payments or classify payouts already recorded in the register as transfers so they are not counted twice.

History filters use the original checkout date in America/New_York, inclusive, and show the latest state. Gross excludes unpaid (`pending`, `awaiting_transfer`) and voided entries. Net subtracts confirmed refunds and fees. Card fees stay pending until Square posts USD `processing_fee` entries; a background reconciliation worker refreshes pending Square payments and unsettled fees every 5 minutes, and managers can also run **Reconcile Square** or **Reconcile with Square** on any individual Square payment. Manual transfer fees start at zero and may be corrected. CSV exports include `provider`, `verification`, `payment_ref` and `reconciled_at` (never donor PII) with integer US cents, up to 10,000 matching rows.

Square refunds request the remaining balance from `/v2/refunds` using a durable `idempotency_key` (`refund_key`). Pending refunds remain `refund_pending` until Square confirms `COMPLETED` or `FAILED`/`REJECTED`. Refunds made in the Square Dashboard (including partial ones) are caught during reconciliation. Manual refunds require returning the money separately and confirming that action (with a unique return transfer ID for Zelle/Cash App). Use **Void** only for an unpaid checkout or an erroneous manual entry.

## Donation log synchronization

New real register donations are queued automatically in `pos_donation_sync` once payment is confirmed (`paid_at IS NOT NULL`, including cash, Square-verified card payments, and email-detected or manually confirmed transfers). Unpaid checkouts (`pending`, `awaiting_transfer`), purchases and practice payments are excluded. The worker claims a short database lease before calling Google Sheets so network calls never hold an open transaction, retries failures with exponential backoff (1 to 60 minutes), and exposes pending/failed counts with a **Retry sync** button under **Management → Fundraisers**.

The existing donation log receives optional first name, last name, email, phone, contact permission and donation date (anonymous and Eastern payment date by default), donation amount less confirmed refunds (before processing fees), and register transaction ID, method, status and fundraiser in columns H–K. Corrections to purchases and voids retain a zero-value audit row. Do not delete or edit register IDs, or sort or restructure the sheet while synchronization is writing.

## Financial review and acknowledgments

Fundraiser managers can open **Monthly and annual summaries**. Every 15 minutes
the portal refreshes separate register, donation log and current ledger totals. Register
refunds and known fees update the original Eastern payment period. Restricted
donations are a subset of gifts. Ledger totals use posted dates and keep
transfers separate. Review each source separately because deposits may already
include register payments. Reports can change as transactions settle.

The existing Sheets connection checks the donation log against register IDs.
For read-only comparison with TMC Current Financial Ledger, set
`TMC_FINANCIAL_LEDGER_ID` to that spreadsheet's ID and verify the existing
`GOOGLE_SHEETS_CREDENTIALS_JSON` account can read it. The reader checks row 8
of **Transactions** and reads columns A–C and E–G. A unique register UUID or
checkout reference must also agree on type, payment state, amount and date.
Missing, repeated or ambiguous references require review. Only counts, totals
and up to 50 exception descriptions per source are cached. These checks
never verify a payment, rewrite the ledger or match a person by name.

To authorize [gift acknowledgments](https://www.irs.gov/charities-non-profits/charitable-organizations/charitable-contributions-written-acknowledgments),
configure the existing verified Resend sender and set
`TMC_DONATION_ACKNOWLEDGMENTS=true` alongside `NODE_ENV=production`,
`TMC_DEPLOYMENT_BRANCH=main`, and `TMC_DEPLOYMENT_PREVIEW=false`. The donor must request an
email, permit contact and receive no goods or services. Confirm those details
at checkout. Purchases, practice payments, suppressed addresses and old gifts
without a request are excluded. The worker waits ten minutes and requires
received cash, Square verification or a statement-reconciled transfer.
A Gmail detection alone is insufficient. Retries reuse the same provider key
and payload for at most six attempts within 23 hours of the first try.
Check uncertain deliveries, later corrections and any gifts of $250 or more
without a recorded acknowledgment. Provider acceptance appears in payment history.

## Remaining account configuration and real-device testing

Before enabling live card payments or automatic transfer detection in production:

1. **Square account setup**: Confirm Square nonprofit eligibility/pricing, create the Square app and webhook subscription, configure `SQUARE_*` environment variables, and verify live `/api/pos/square-webhook` delivery over HTTPS.
2. **Real-device Tap to Pay testing**: Test on a physical iPhone (iOS Tap to Pay) and an NFC-capable Android phone with the Square Point of Sale app installed, verifying automatic amount handoff, auto-return to `/pos`, server verification, `processing_fee` population, cancellation, dropped callback recovery via reference search, and full/partial refunds (including Square Dashboard refunds).
3. **Memoed test transfers for Cash App & Zelle**: Send small real test transfers **with a `TMC-XXXXXXXX` reference in the memo/note** to verify (a) Cash App renders the memo inside the HTML receipt section before `Don't forward this email` (and confirm whether `noreply@notifications.cash.app` changes the layout when Cash App migrates), and (b) whether Fulton Bank's `ZEL913` Zelle deposit email includes the payer's memo row (and update `parseFultonZelleReceipt` if it appears in a labeled row).
4. **Gmail OAuth setup**: Publish the Google OAuth app (so refresh tokens do not expire after 7 days), authorize `https://www.googleapis.com/auth/gmail.readonly` for `themoralcoalition@gmail.com`, configure `GOOGLE_GMAIL_CREDENTIALS_JSON` (and optionally `GOOGLE_GMAIL_ZELLE_ACCOUNT_LAST4`), and verify live detection including simultaneous identical amounts and missing references.
5. **Live Google Sheets sync**: Verify database trigger execution and live row writes/refund updates against the donation log spreadsheet in production.
6. **Plaid Trial Fulton Bank linking**: Create a Plaid Trial account, verify Fulton Bank is supported in Plaid Link, store `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ACCESS_TOKEN` (and optional `PLAID_ACCOUNT_ID`) server-side, and confirm posted Zelle/GoFundMe deposits reconcile without duplicate entries.
7. **GoFundMe receipt sample**: Forward or route a real GoFundMe donation email to `themoralcoalition@gmail.com` so the parser can be tightened against the exact template before enabling any auto-matching.

Live payment verification, Plaid bank sync, GoFundMe receipt parsing and automatic email matching have **not** been tested against live Square, Plaid, Gmail or Google Sheets accounts yet.
