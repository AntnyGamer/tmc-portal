# WhatsApp Cloud API integration

For the optional unofficial group-chat connection, see [WhatsApp linked-device bot](whatsapp-linked-device.md). It is separate from the official integration described here.

The portal supports an optional, test-only Meta Cloud API adapter in `src/portal/whatsapp.js`. It uses the existing portal HTTPS service, PostgreSQL database, and shared commands in `bot-commands.js`. Discord's adapter and functionality remain separate.

## Cost and scope

Use Meta's official [Cloud API setup guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started/) and its free test number. Do not add a payment method or purchase a number. Review the [Business Messaging Policy](https://business.whatsapp.com/policy) before onboarding (business/contact/privacy information, opt-outs, and human support).

Meta's [pricing policy](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/) effective October 1, 2026 permits 1,000 delivered service messages per business phone number per billing month; without a payment method, Meta blocks service messages beyond the free allowance. The adapter is stricter: at most **1,000 attempted service replies** per configured dedicated number per billing month, including failed or ambiguous attempts. No template, scheduled, marketing, paid, or unsolicited messages are sent. Only signed text commands from explicitly allowed test recipients are accepted and only within the 24-hour customer-service window. Keep the test number dedicated to this bot.

TMC's 501(c)(3) status does not by itself establish Meta's nonprofit pricing approval. Eligible community nonprofit accounts may qualify for the current policy through December 31, 2027. With a protected authorized management token, verify `GET /v25.0/<WABA_ID>?fields=id,name,service_pricing_policy`; only an actual `PAID_EXEMPT` response confirms exemption. The application cap remains enabled regardless. Do not send tokens into chat or logs.

## Set up and verify

1. In the Meta Developer Portal, use the TMC Bot app's WhatsApp test-number setup. Add and verify only the intended test recipients. Use the displayed Graph version (for the current setup, v25.0). The temporary testing token is short-lived; use a properly scoped system-user token for a future long-running integration.
2. Prepare a root-owned, mode-0600 `/etc/tmc-portal/whatsapp.env`, separate from Git. Set the following values; do not paste real secrets into the repository or commands that log them:

   ```ini
   WHATSAPP_ENABLED=false
   WHATSAPP_GRAPH_VERSION=v25.0
   WHATSAPP_WABA_ID=
   WHATSAPP_PHONE_NUMBER_ID=
   WHATSAPP_TEST_NUMBER=
   WHATSAPP_TEST_RECIPIENTS=
   WHATSAPP_TEST_SENDER_IDS=
   WHATSAPP_BILLING_TIME_ZONE=
   WHATSAPP_ACCESS_TOKEN=
   WHATSAPP_APP_SECRET=
   WHATSAPP_VERIFY_TOKEN=
   ```

   `WHATSAPP_TEST_NUMBER` is the Meta test number in E.164 (+digits); `WHATSAPP_TEST_RECIPIENTS` is a comma-separated list of verified test recipient numbers as digits only, and `WHATSAPP_TEST_SENDER_IDS` is an optional allowlist of provider-authenticated business-scoped user IDs for test accounts whose phone numbers are not delivered. Do not use a live number. Set the WABA billing IANA time zone as shown by Meta (not necessarily the portal's Eastern time zone). Generate a random verification token of at least 32 characters and store it with the app secret and access token. Require all settings; previews never enable this adapter.

3. Add `EnvironmentFile=/etc/tmc-portal/whatsapp.env` under `[Service]` in a root-owned systemd drop-in for `tmc-portal.service`. Deploy the verified portal release with `WHATSAPP_ENABLED=false`. Once the credentials and billing timezone are confirmed, set `WHATSAPP_ENABLED=true`, reload systemd and restart the portal. Verify the portal health endpoint before continuing.
4. In Meta TMC Bot → Use cases → Customize → Configuration, set the callback URL to `https://portal.themoralcoalition.org/whatsapp/webhook` and enter the exact protected verification token. The endpoint must be enabled and public HTTPS before Meta's GET verification can succeed. Subscribe to the **messages** webhook field only. If needed, verify the app's subscription to the test WABA via the protected Graph endpoint `GET /v25.0/<WABA_ID>/subscribed_apps`, and subscribe the app with `POST` there if it is absent (requires the WABA permissions).
5. From the verified test recipient, send `!help`, then in Portal Settings → Connected accounts select WhatsApp, start linking, open WhatsApp and send the provided `!link CODE`. Return to the same portal session, check the link status, verify the masked sender hint if shown and confirm. Test `!profile`, `!tasks`, `!events`, and `!unlink`. Settings → Administration → WhatsApp shows usage and link count. Verify the reply budget increases only for attempted replies; no live number, templates or billing should be enabled.

## Behavior and safeguards

- The GET challenge is verified with a constant-time token check; the POST endpoint verifies HMAC-SHA256 against exact uncompressed request bytes before JSON parsing. It validates WABA, phone number ID, messaging product, message type, sender allowlist and timestamps, ignores delivery statuses, and handles batches. Duplicate message IDs persist in PostgreSQL; stale deliveries are ignored. An event is acknowledged after its durable claim, then executed. A crash after the claim may lose a reply rather than send twice.
- A sender identity is authenticated by the Meta signature. Prefer BSUID (`from_user_id`) for identity. For delivery, prefer the signed, allowlisted test phone number using `to`; otherwise use the allowlisted BSUID with `recipient`. The database stores an app-secret-keyed identity digest, not a raw sender number, plus a temporary last-four hint when available. Rotating the app secret or changing identity requires relinking.
- A random single-use linking code expires after 10 minutes and is bound to the active authenticated portal session and credential version. Receipt of the code by a signed WhatsApp conversation is not enough on its own: the portal must explicitly confirm. The association is unique, requires an active credential-valid account, and can be removed from either side. A phone number alone never links the account.
- Replies reuse the shared executor with a `!` prefix and a WhatsApp-specific list of supported commands. `!help` includes human support and disconnect instructions. Discord-specific trivia and role operations are not available on WhatsApp. `!profile`, `!tasks`, `!events`, and `!volunteer` require a linked, active member account; the association and credential version are rechecked before reserving a private reply.
- A PostgreSQL transaction reserves one outbound attempt per inbound ID and atomically increments a per-number/month counter only below the cap. The 24-hour service window and billing month are rechecked before sending. An HTTP error, timeout or unknown delivery consumes the reserved attempt; no automatic resend. Inbound claim records are pruned only after two days, longer than the accepted message age. No body or token is logged.
- Administrators can pause or resume official Cloud API replies and linking in Settings without changing protected credentials, and linked accounts can still disconnect.
- No endpoint calls Meta unless enabled with explicit protected test configuration; the portal and Discord remain functional when disabled. No separate hosting or dependencies.

- Administration → WhatsApp bot reports configuration and observed activity rather than probing Meta. Signed, fresh messages from allowed test recipients are counted even when they are not commands; only valid commands are executed or replied to. Counts and last received/accepted reply timestamps are stored per configured phone-number ID and survive restarts; duplicate deliveries do not increase counts. Counts start when diagnostics are deployed, without reconstructing previous attempts. Reply success means Meta accepted the API request, not that the recipient received it. The newest 10 reply failures retain only timestamps, HTTP status and numeric Meta codes/subcodes, or fixed timeout/network categories. The monthly cap includes reserved attempts even when completion cannot be observed; no retries or paid/unsolicited messages are introduced by diagnostics.
- Administrators can independently enable or disable individual Discord and WhatsApp commands in Settings. Help lists only enabled commands; link, unlink, stop (WhatsApp) and help cannot be disabled. Command settings do not initiate Meta calls or change the monthly cap.

References: [Cloud API setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started/), [webhook setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint), [webhook signatures](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/), [webhook payloads](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/), [BSUID sending](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids), [service messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages/), [WABA subscriptions](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/subscribed-apps-api).
