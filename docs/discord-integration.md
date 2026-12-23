# Discord integration

The portal handles Discord HTTP interactions and OAuth directly. No Gateway connection, separate bot process, or new hosting is required. Preview deployments never contact Discord. Unconfigured production portals continue normally.

## Configure the official Discord application

1. In the [Discord Developer Portal](https://discord.com/developers/applications), use the official TMC application. Under OAuth2, add the exact redirect URI `https://portal.themoralcoalition.org/settings`.
2. Install the bot in the official server with the `bot` and `applications.commands` scopes. Grant View Channels, Send Messages and Manage Roles only where needed. Do not grant Administrator. Create dedicated member and leadership roles with zero server-wide permissions, beneath the bot's role, and configure their channel access separately.
3. Set `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_GUILD_ID`, `DISCORD_BOT_TOKEN` and `DISCORD_CLIENT_SECRET` in the production portal's protected environment. Do not commit values or paste tokens into commands, logs or chats. All five are required to enable integration.
4. After the verified portal release is running, set the Interactions Endpoint URL to `https://portal.themoralcoalition.org/discord/interactions`. Discord verifies it via signed PING. Run `node scripts/register-discord.cjs` on the host with the existing protected environment loaded. This registers the twelve guild commands; it does not overwrite unrelated commands.
5. In Portal → Settings → Discord, an administrator can select channels and dedicated roles and turn on daily verses, public event announcements and reminders. Posts are disabled initially; the verse time defaults to 9:00 AM Eastern. Test /link and /unlink with a non-administrator Discord account, confirm role assignment and removal, and test the first scheduled post in a test channel before enabling the intended channel.

## Behavior

- Account linking uses Discord OAuth with one-time, ten-minute state tied to the initiating portal session. It checks membership in the official guild, never stores Discord OAuth tokens, and enforces unique account associations. The existing strict portal cookie policy remains intact.
- Every interaction response is ephemeral, and personal assignments and events are scoped to the linked, active portal member. Only published Everyone events are announced in channels. Mentions are disabled. The donation button uses the current public website's donation destination.
- Trivia has one scored answer per Discord user per Eastern day, regardless of retries; the daily set cycles before repeating. Scores persist in PostgreSQL. The verse bank uses the public-domain US KJV translation and cycles daily without repeating until the bank is exhausted.
- Role synchronization periodically reconciles dedicated member and leadership roles. On unlink, deactivation, account deletion or changed membership status, previously managed roles are removed. No role with server-wide permissions is granted. Keep the bot above the dedicated roles and do not repurpose those roles for independent/manual assignments.
- Scheduled deliveries are claimed in PostgreSQL before sending. Definitive permission/rate-limit rejections may retry; an ambiguous delivery or interrupted send is not retried, preventing duplicate announcements after restart. The next daily verse remains eligible normally. The scheduler checks every minute and catches up the current day's verse if restarted after the configured time.
- If Discord is unavailable, ordinary portal operations are unaffected. A failed synchronization is retried on subsequent ticks; disabling credentials stops Discord communication and should be preceded by removing any managed roles that must no longer remain.
