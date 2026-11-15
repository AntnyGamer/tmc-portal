# Connect the existing donation sheet

The selected owner account is **themoralcoalition@gmail.com**. Email identifies the account; it is not an API credential. The Google Drive connection in the development chat cannot be exported or reused by the hosted portal.

Keep the original spreadsheet restricted. No public editing permission and no separate Google accounts for ordinary portal users are required: the server authenticates to Google and checks each user's personal portal session before reading or editing the one fixed spreadsheet.

## Runtime authorization

The configured method is a dedicated service account in the owner's Google Cloud project. It has no project IAM roles and has Editor access only to the existing donation spreadsheet. No domain-wide delegation is needed. The Google Sheets API and IAM API are enabled.

Its private credential is stored only in **GOOGLE_SHEETS_CREDENTIALS_JSON** in Render. Only a public X.509 certificate was uploaded to Google; the unused Google-generated key was deleted. Uploaded certificates expire, so rotate the server credential before its certificate expires and verify the new connection before deleting the previous working key.

The service account credential shape is:

```json
{
  "type": "service_account",
  "project_id": "the-organization-project-id",
  "client_email": "the-dedicated-service-account-email",
  "private_key_id": "the-uploaded-public-key-id",
  "private_key": "the-private-PEM-key",
  "token_uri": "https://oauth2.googleapis.com/token"
}
```

Never put actual credential values into source control, a PR, frontend code, chat, screenshots, or logs. The official Google authentication library obtains short-lived access tokens. Missing, expired, revoked, or insufficient-scope credentials fail closed.

Owner OAuth is also supported as an alternative. Authorize an organization-owned OAuth client as **themoralcoalition@gmail.com**, with offline access and these scopes:

- `https://www.googleapis.com/auth/spreadsheets`
- `openid`
- `email`

Install the resulting credential JSON in the private Render environment variable **GOOGLE_SHEETS_CREDENTIALS_JSON**. Its shape is:

```json
{
  "type": "authorized_user",
  "client_id": "the-organization-oauth-client-id",
  "client_secret": "the-organization-oauth-client-secret",
  "refresh_token": "the-owner-offline-refresh-token"
}
```

For owner OAuth, the portal validates that the OAuth identity is the verified owner email above before any sheet call.

Use an OAuth client suitable for production. Google issues seven-day refresh tokens for an external consent app in **Testing** when Sheets scopes are included; a testing token is not a lasting production connection. Follow Google's publishing and verification requirements for the organization's client.

## Verify before release

1. Confirm Drive metadata lists no `anyone` or public domain permission.
2. With the runtime credential, read the sheet metadata and a small existing range.
3. Pick an owner-approved empty test cell, write a temporary value through a personally signed-in portal session, read it back, and restore the original cell. Do not test by changing real donor entries.
4. Repeat access checks from an ordinary Leadership account and an ordinary Other account. Gates and logged-out requests must receive 401 for both read and write.
5. Confirm a stale cell revision receives 409, cross-origin writes receive 403, and no donor values or Google credentials appear in PostgreSQL or logs.

The automated Google fixtures and API tests verify application behavior. They do not establish live Google access. Keep deployment gated until the real credential and read/edit/readback have been verified.

Sources: [Google OAuth authorization](https://developers.google.com/identity/protocols/oauth2), [official Node authentication library](https://github.com/googleapis/google-auth-library-nodejs), [Sheets reads](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get), [cell updates](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update).
