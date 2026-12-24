# WhatsApp linked-device bot

The linked-device connection uses [Baileys 7.3.0](https://baileys.wiki/release-notes/v7-3-0) (an unofficial WhatsApp Web library), the existing Node portal and PostgreSQL. It is separate from the official Meta Cloud API connection. It does not require another server or buy messaging credits. The official test-only Cloud API connection and its attempted-reply budget are unchanged.

## Setup

1. Use an authorized, dedicated WhatsApp account and number. Install and register WhatsApp on that device yourself. Do not use another person's number or account without their permission.
2. In Portal Settings > Administration > WhatsApp bot, enter the dedicated number with its country code (for example, 15551234567) and select Get pairing code. The portal removes a leading plus sign and phone-number formatting before requesting the code. On the dedicated phone, open WhatsApp > Linked devices > Link a device > Link with phone number instead and enter the eight-character code. Only the requesting administrator session can view it. Never share it. If it expires, request a new one. Resume an existing session without entering a phone number.
3. Add the dedicated account to the intended WhatsApp groups using WhatsApp. Refresh the portal's group list, approve only the groups where members expect the bot, and save the selection. Communities, community announcements and admin-only groups have distinct labels; identical labels include their group IDs.
4. From an approved group, send !help. Members can connect their own TMC accounts from Settings > Connected accounts. Send the one-time link code privately to the linked-device bot, return to the same portal session and confirm. Never post the code in a group. If no direct-chat button appears, open a private chat with the bot from the group member list and send the displayed code.
5. Test !profile, !tasks and !events with the linked member. These commands show the caller's own information in the chat where they are requested, including an approved group. Members should use a private chat if they don't want their information visible to the group.

## Operation and safety

- The linked-device integration starts disabled. An administrator can pause it, reconnect or disconnect and forget credentials from Settings. Forgetting clears approved groups and linked-device member links; if it was offline, remove the old linked device on the phone as well. Credentials are stored encrypted in PostgreSQL using the existing protected server signing secret; a change to that secret can require pairing again. Backups remain encrypted. No credentials, pairing codes or private conversation contents belong in logs, Git or exported member data.
- Existing Cloud API links are not automatically trusted as linked-device identities: Meta business-scoped IDs and WhatsApp linked IDs have different scopes, so the member confirms each account separately. Both WhatsApp transports share the same command controls, but their authentication and connection states are independent.
- Commands run only in private chats or explicitly approved groups, never on ordinary conversation, historical messages or messages from the bot itself. Duplicate delivery is suppressed and replies are rate-limited. No automatic unsolicited messages, bulk sends, or retries of ambiguous sends. Private link challenges can only be completed in direct chat.
- A linked-device outage does not stop Discord, the official Meta adapter, or ordinary portal use. Preview deployments never connect a WhatsApp account.
- Baileys is not affiliated with or supported by WhatsApp. WhatsApp may change its protocol, restrict or suspend an account, and there is no guarantee of uninterrupted access. Follow [WhatsApp's terms](https://www.whatsapp.com/legal/terms-of-service) and use the official Cloud API where possible. A dedicated number limits the effect of a suspension; it does not prevent suspension.

The code can be verified locally with synthetic connection and message events. Actual phone-number pairing, group membership, delivery, reconnection after a real WhatsApp session change, and account-specific restrictions must be tested using the authorized dedicated number after deployment. No personal number is required to prepare or test the implementation.

References: [Baileys documentation](https://baileys.wiki/), [connection lifecycle](https://baileys.wiki/concepts/connection), [socket configuration](https://baileys.wiki/concepts/socket-config), [security advisories](https://github.com/WhiskeySockets/Baileys/security).
