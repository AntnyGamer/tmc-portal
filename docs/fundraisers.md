# TMC fundraiser register

Open **Register** at `/pos` or use Register in the portal navigation. On phones the link is in **More**. The register needs an internet connection. Cash, Zelle and Cash App work without Stripe.

The Register is always available to authorized operators. Choose a fundraiser only when a payment belongs to one. Managers can configure default payment methods and products in Register settings; cash remains enabled. General payments are recorded under the internal General register ledger category.

## Access and setup

1. The portal owner can edit a person in **Member roster**. Use **Operate the fundraiser register** for a member or volunteer. For leadership, the same control and **Manage fundraisers** are in **Extra Permissions**. Existing administrators with default permissions have both. An explicit permission list replaces administrator defaults.
2. In **Management → Fundraisers**, create a fundraiser. Set the suggested dollar amounts, optional products, payment methods and optional payment instructions. New fundraisers start with the TMC Zelle and Cash App links from the fundraiser handout. Enable the methods you need and verify the instructions and payment links. Payment links are optional. Check any configured link with a separate device before opening the register.
3. Under **Register access**, a manager can narrow the operator list per fundraiser. Managers retain access. Close a fundraiser to stop new sales while retaining its history.
4. The automatic PR preview has a fictional community drive. Its manual entries are marked as practice. Zelle and Cash App show practice QR codes containing only the method, amount and a sample confirmation ID. Enter that ID to practice recording the transfer. Never send money or use real donor details in a preview.

## At checkout

Choose **Donation** for a contribution or **Purchase** for a sale. Tap a preset or enter cents. For products, the keypad changes only the custom amount added to the basket. Confirm cash received and return the displayed change. Verify transfers in TMC’s account and record the confirmation ID. Never enter payment card details in any field.

For a card, send the amount to the reader and wait for **Paid**. A reader prompt or an API acknowledgment alone does not confirm payment. After a decline, **Resume reader** prompts for another card on the same payment. Cancel to abandon it. If the connection drops, keep the original checkout open, reconnect and check the same payment. A reload can recover the transaction using a tab-local ID. Ask a manager to check history before collecting again if the outcome is uncertain. The service worker does not cache private sales or queue offline payments.

Share or save a receipt before choosing **Next sale**. Managers can reopen a transaction for another copy. Donation receipts identify the amount and organization without making a tax determination.

## Optional Stripe Terminal activation

The portal uses the [server-driven Terminal API](https://docs.stripe.com/terminal/payments/collect-card-payment?terminal-sdk-platform=server-driven) through the Stripe Node SDK. One internet-connected smart reader is configured per environment. The reader accepts the card or contactless wallet. This browser integration does not turn a phone into a native Tap to Pay reader. Review [Stripe pricing](https://stripe.com/pricing) and [nonprofit eligibility](https://support.stripe.com/questions/nonprofit-pricing-program) with Stripe before going live. No payments subscription or automatic discount is assumed.

1. In a Stripe sandbox, use a [simulated smart reader](https://docs.stripe.com/terminal/references/testing) at a test location. Set `STRIPE_SECRET_KEY` to the test secret and `STRIPE_TERMINAL_READER` to its `tmr_` ID.
2. Register a [signed webhook](https://docs.stripe.com/webhooks/signature) at `/api/pos/stripe-webhook` on the portal’s HTTPS origin. Put that endpoint’s signing secret in `STRIPE_POS_WEBHOOK_SECRET`. Subscribe to `payment_intent.succeeded`, `payment_intent.canceled`, `payment_intent.payment_failed`, `charge.updated`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `terminal.reader.action_succeeded` and `terminal.reader.action_failed`.
3. Leave `STRIPE_POS_LIVE=false`. Restart with the configured environment, enable Card on a fundraiser, send at least $0.50 and choose **Present test card**. Check the receipt and practice report, request a refund, replay the webhook and verify the ledger still has one sale. Exercise decline, cancellation, interrupted checkout and delayed fees. Confirm the reader and webhook on the intended network before live use.
4. After separate approval, configure the live Stripe account, location, compatible reader, live credentials and matching live webhook. Live payments require `STRIPE_POS_LIVE=true`, `NODE_ENV=production`, `TMC_DEPLOYMENT_BRANCH=main` and preview disabled. The register hides Card without complete configuration. Resolve open payments before changing Stripe environments or readers.

## Reconciliation

The startup migration adds `pos_fundraisers`, `pos_sales`, `pos_audit` and the `pos_ledger` view. Keep these in the normal PostgreSQL backups. The existing shared donation sheet remains separate. Do not re-enter sales from the register into the sheet. The manager-only ledger CSV uses the sale UUID as a stable import key. Update that row on a later export instead of appending it twice.

History filters use the original checkout date in America/New_York, inclusive, and show the latest state. A refund restates the original sale’s net. Gross excludes unpaid and voided entries. Net subtracts confirmed refunds and fees. Card fees stay pending until a USD balance transaction is available. Manual fees start at zero and may be corrected. CSV amounts are integer US cents. Unknown fees and their net values are blank in the ledger. Export up to 10,000 matching rows at a time.

Use **Reconcile with Stripe** for a delayed or uncertain card update. Card refunds request the remaining balance from Stripe. A pending refund stays pending until verified. If a request is interrupted, retry the same refund. Refunds made in Stripe, including partial ones, are reconciled from Stripe’s refund records. Manual refunds require returning the money separately and confirming that action. For Zelle and Cash App, enter the unique return transfer ID. Use **Void** only for an erroneous manual entry or an unpaid card. Record a reason for adjustments. To fix an incorrect manual amount, void the erroneous entry and record the correct one. Both remain in history.

## Donation log synchronization

New real register donations are queued automatically after payment. The existing donation log receives a donor entry using optional first name, last name, email, phone, contact permission and donation date (anonymous and Eastern payment date by default), donation amount less confirmed refunds (before processing fees), and register transaction ID, method, status and fundraiser in columns H–K. Corrections to purchases and voids retain a zero-value audit row; purchases and practice payments are not imported. Existing register payments are not automatically backfilled to avoid duplicating manually recorded donations. Do not delete or edit register IDs, or sort or restructure the sheet while synchronization is writing. The worker retries failed writes independently of checkout.
