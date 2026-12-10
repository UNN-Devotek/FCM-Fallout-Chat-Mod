# Moderation Subsystem Overview

The moderation subsystem covers: role-based access control, content filtering (AI classifier + word filter + automod rules), spam detection, user reports, ban management with evidence storage, audit logging, and name validation.

> **AI content moderation:** chat, usernames, and guild names/tags are classified by the
> [OpenAI Moderation API](https://developers.openai.com/api/docs/guides/moderation). While enabled
> and reachable it is the **primary** content check, but chat enforcement is limited to
> high-confidence targeted attacks; ordinary Fallout profanity and gameplay violence are not
> chat violations by themselves. The keyword denylists become an offline fallback. This sends
> message text to a third party — see
> [ai-moderation.md](ai-moderation.md) for the privacy disclosure, the admin kill switch, and the
> shadow-mode rollout procedure.

> **Multi-surface chat moderation (kick / mute / ban):** for how these actions work across the
> dashboard, overlay, and the new in-game **chat.v1** `.ba2` under the Discord/Nexus/Steam auth lockdown —
> including the cross-surface eviction signal and the account-level ban target — see
> [kick-mute-ban.md](kick-mute-ban.md).

## Shared chat flood protection

Three messages per rolling thirty seconds, with repeated floods escalating from 35
seconds to five minutes. Sixty attempts in a rolling minute starts a hard
five-minute cooldown across connected Discord, HUD and overlay channel chat. See
[policy, permissions and retry behavior](chat-slowmode.md).

## Role Model

There are three staff roles, determined by Discord guild membership:

| Role | Privilege level | Environment variable |
|---|---|---|
| `owner` | Highest — all actions, cannot be moderated | `OWNER_ROLE_ID` |
| `admin` | Full mod actions, dashboard access | `ADMIN_ROLE_ID` |
| `moderator` | Kick, mute, ban, report resolution | `MODERATOR_ROLE_ID` |

Regular users default to `'user'`. A `'supporter'` level exists in the `EffectiveRole`
type definition (`userRoleService.ts:17`) but is **still not assigned by the role
verification flow, and deliberately so** — it survives only as a dev-login persona.

The paid supporter tier is tracked on a **separate, orthogonal axis** (`SupporterTier`
in `utils/supporterTier.ts`, persisted in `supporter_entitlements`), not through
`EffectiveRole` and not in `admin_users`. That table is reserved for elevated staff
identities, and `isPrivilegedRole()` must keep returning false for supporters: a paying
customer is not a moderator, and conflating the two would risk treating one as the
other. Supporter status gates cosmetics and nothing else.

See [Supporter tier](../product/supporter-tier.md) and
[monetization policy](../legal/monetization-policy.md).

### Server-Authoritative Roles

Roles are **server-authoritative** — they are determined by which Discord role IDs a user holds in the configured guild, not by any client-supplied claim. The role resolution hierarchy is defined in `backend/src/services/roleVerificationService.ts:14-19`:

```
owner > admin > moderator
```

If none of the three role IDs match, the user is treated as `'user'`.

### Role Verification Flow

1. **On login** — Discord OAuth2 callback checks guild membership and resolves the role via `resolveRole()`.
2. **Per request** — Every authenticated admin dashboard request re-checks the role. Redis cache (`role:verified:<discordId>`, 5-minute TTL) is checked first to avoid a Discord API call on every request.
3. **Background sweep** — `roleVerificationService.start()` runs a verification cycle every 5 minutes. It calls `GET /guilds/{id}/members/{discordId}` for each `admin_users` row. If the user left the guild or lost their qualifying Discord role, their `admin_users` row is deleted, all their Redis sessions are destroyed, and the role cache entry is cleared. This is logged as an `admin_role_revoked` audit entry.

Source files:
- `backend/src/services/roleVerificationService.ts` — background sweep + cache management
- `backend/src/services/userRoleService.ts` — `getEffectiveRole(userId)` + `isProtectedTarget(userId)` + `isPrivilegedRole(role)` used by WS handlers and REST mod endpoints

### Protected Targets

`isProtectedTarget(userId)` returns true for `moderator`, `admin`, and `owner`. All mod actions (`kickUser`, `muteUser`, `createBan`) call `ensureNotProtected(targetId)` first and throw `ProtectedTargetError` if the target holds a protected role. This prevents staff members from being moderated via the REST API.

## Moderation Actions

`backend/src/services/moderationActionsService.ts` implements kicks, chat mutes, and bans. Each action:

1. Validates the target is not protected (`ensureNotProtected`)
2. Mutates DB state (User flags + history rows in `bans`)
3. Mirrors to live WebSocket connections (`disconnectByUserId`, `markClientMuted`)
4. Propagates to Discord where applicable (timeouts, role stripping, guild ban)
5. Writes an `audit_logs` row
6. Posts a public system message into the General channel announcing the action
7. Posts a mod-log embed to Discord (#vault-security channel via `postModAlert`)

**Kick** — 5-minute `kicked_until` cooldown. Sends `user:kicked` WS event before disconnecting with close code 4002.

**Mute** — Minimum 60 seconds, maximum 30 days. Optionally propagates as a Discord timeout (up to 28-day API ceiling). `skipDiscord=true` used by `MUTE_OVERLAY` auto-mod action. Calls `markClientMuted()` to update live WS client state.

**Mute HUD auto-events** — In **Moderation → Users**, find the account by player name or UUID
and choose **Mute HUD auto-events**. Moderators, admins, and owners can use the control on
unprotected accounts. The mute takes effect on subsequent sends from every HUD linked to the
account and stays in force until staff choose **Unmute HUD auto-events**. Players can still chat
and use event commands under the usual moderation rules. Each change is recorded in the staff
audit log. See [native relay compatibility](../overlay/zfe/native-chat-relay/fcm-integration.md#automatic-hud-event-mute).

**Mute HUD auto-events for everyone** — Admins and owners can pause automatic announcements
server-wide from the top of **Moderation → Users**. The setting persists until an admin or owner
chooses **Unmute HUD auto-events for everyone**. Moderators can see its status. After the global
mute is lifted, each player's individual mute determines whether their automatic posts can resume.
The audit log records changes to the server-wide setting. In the desktop overlay, right-click a
chat message to access the per-player action or, for admins and owners, the server-wide action.

**Ban** — Requires at least one piece of evidence. Applies Discord lockdown: strips all manageable roles (below bot's highest), disconnects from voice, and for permanent bans applies a guild-level Discord ban. Strips roles are saved in `users.saved_discord_roles` for restoration on unban. Permanent bans also revoke the user's device keypair(s) in the `devices` table.

**Edit Ban** — `editBan()` changes an active ban's category, reason and/or length; a reversed or expired ban, or one the user is no longer held by, is refused (409). A new end time must be in the future (ending a ban now is a reversal). The user row holds one effective ban state, so it is recomputed from all of that user's active bans: a permanent ban wins, otherwise the one that ends last, and the response carries a warning when another active ban still keeps the user out. A ban that becomes permanent gets the permanent treatment (Discord guild ban, device and relay-token revocation). One that stops being permanent keeps its guild ban and revoked devices until it ends, because shortening a ban never restores access early. Each edit writes a `ban_edit` audit row with the before and after values and posts a "Ban Edited" mod-log embed. Edits are staff-only: `ban_edit` is not one of the public moderation log's actions. The dashboard edits from the ban list and the ban detail page; Discord uses `/moderate edit-ban`.

**Ban mod-log embeds** — The "User Banned", "Ban Edited" and "Ban Reversed" embeds link to the ban's dashboard page (`FCM_PUBLIC_BASE_URL` + `/moderation/bans/:id`): the embed title is the link and a "Ban Page" field repeats it. The link is left out when no public base URL is configured.

**Reverse Ban** — Clears `users.is_banned` flags, restores saved Discord roles, and lifts the guild ban if one was applied.

**Sweep** — `sweepExpired()` runs via node-cron every 5 minutes. It clears expired temp bans and mutes, restores Discord roles/timeouts, and clears `kicked_until` entries.

## Content Moderation

See [automod.md](./automod.md) for the full engine description.

## Reports

## Guild Chat Visibility and Staff Tools

Users with role `owner`, `admin`, or `moderator` receive **all guild chat from every guild** over
their WebSocket connection, including guilds they are not members of. This is enforced entirely
server-side.

### How it works

- At connect-time the backend calls `getEffectiveRole(userId)` (Redis-cached) and stores the result on the `ClientEntry`. Default is `'user'` if resolution fails (fail-safe).
- When a guild message is sent (`guild:send` or `/c`), members receive the normal `chat:message` frame. The handler then delivers the same frame to any connected privileged non-member with `_modObserver: true` inside `payload`. Edits, deletes and typing for guild chat follow the same rule; roster and settings frames do not.
- On multi-instance deployments the Redis pub/sub `scope:'guild'` subscriber on each instance performs the same local privileged fan-out.
- **Double-send prevention:** if a privileged user IS a member, the member path delivers the message (without `_modObserver`) and the observer path skips them.
- **In-game HUD (widget 2.10.156+).** A staff subscriber (role checked at relay subscribe and
  again as rows arrive, reused for 30 seconds, so a demotion takes effect within that time; a
  failed lookup is not treated as a demotion) that is
  not a member receives each guild row as a private observed event (`gm=obs`, guild tag or name in
  `gt`). The widget shows it in General only, never on the GUILD tab and never as unread. Rows from
  senders the moderator blocked are skipped. History replay is not observed.

### Muting guild chats

Moderators can hide one guild's chat from their General feed:

- **Overlay and website:** Settings -> GUILD FEED, or `/guild mute <TAG>` / `/guild unmute <TAG>`
  in the chat input. The list is stored in the local overlay settings (`mutedGuildIds`). A muted
  guild still shows on its own Guild tab.
- **HUD, Discord and any text surface:** `/guild mute <TAG>`, `/guild unmute <TAG>` and
  `/guild muted` (list). The relay stores this list per moderator in the Redis set
  `guild:observer-mutes:<userId>` (at most 200 guilds; `guildObserverMutes.ts`) and filters
  observed HUD rows with it. The overlay command also sends the verb so both lists match.
  `/guild unmute` also finds a disbanded guild on the moderator's own list by its former tag or
  name, and disbanded guilds are dropped from the list.
  Non-staff get `Only moderators can mute guild chats.`
- **Banned accounts** cannot run any `/guild` command on any surface, including Discord.
- **Rate limits:** HUD and Discord `/guild` actions spend per-account budgets with the same limits
  as the REST routes (create 4, join/leave 8, other changes 15 per minute; `guildActionRateLimit.ts`).

### Hard authorization boundaries

- Privileged observers are **never** inserted into `guild_members`.
- They **never** appear in `guild:member-update` frames or `GET /api/guilds/:id/members`.

### Staff actions

Owners, admins and moderators manage guilds through `/api/admin/guilds/*` (see the
[API reference](../backend/api-reference.md#guilds-apiguilds)): delete a guild message, reset a tag,
replace a name with a neutral placeholder, remove a member, change the member cap, disband, and
edit the extra reserved-tag list. Every action writes an audit log entry. Guild names, tags,
descriptions and MOTDs go through `findProhibitedPhrase()` (word filter plus the AI identifier
screen); tags also check a built-in reserved list, a leet-folded blocklist and the staff list.
Guild chat runs AutoMod with the guild id as the channel, and guild messages can be reported like
other chat.

See [`docs/realtime/websocket-protocol.md`](../realtime/websocket-protocol.md) — Guild Chat section — for the full wire contract.

See [reports-and-evidence.md](./reports-and-evidence.md) for player reports, ban evidence, audit logs, and name blacklist.

## OAuth MCP coverage

Production MCP exposes every moderation capability either as a dedicated Discord/embed tool or through
the bounded `fcm_actions_search` + `fcm_action_read`/`fcm_action_write` catalog. The catalog covers
users and aliases, message search/delete/scrub, reports, kicks/mutes/bans, evidence, audit history,
word filters, name blacklist, moderation/voice settings, Discord relay mappings, and AutoMod rules and
violations. Mutation schemas require `confirm: true` and `fcm:moderation:write`; reads require
`fcm:read`. Ban-evidence bodies are further restricted to owner/admin actors, while developers receive
metadata only. Discord embeds, managed uploads, custom emojis, and reaction-role panels remain
dedicated tools with `fcm:discord:write`.

## REST API Endpoints

Key moderation REST routes (all require `requireDiscordRole` middleware):

| Method | Path | Description |
|---|---|---|
| POST | `/api/moderation/kick` | Kick a user |
| POST | `/api/moderation/mute` | Mute a user |
| POST | `/api/moderation/unmute` | Unmute a user |
| GET/PUT | `/api/moderation/users/:userId/hud-auto-event-mute` | Read or change an account's automatic HUD event mute |
| GET/PUT | `/api/moderation/hud-auto-event-mute` | Read or change the server-wide automatic HUD event mute |
| POST | `/api/moderation/bans` | Create a ban with evidence |
| PATCH | `/api/moderation/bans/:id` | Edit an active ban: `category`, `reasonText`, `bannedUntil` (ISO 8601 time, `null` = permanent, omitted = unchanged) |
| POST | `/api/moderation/bans/:id/reverse` | Reverse a ban |
| GET/PUT | `/api/moderation/voice-settings` | Temp VC config |
| GET/POST/PUT/DELETE | `/api/moderation/discord-embeds` | Embed templates |
| GET | `/api/moderation/discord-roles` | Available Discord roles |
| GET/DELETE | `/api/moderation/reaction-role-panels` | Reaction role panels |
| GET | `/api/moderation/audit-logs` | Audit log viewer |
| GET/POST/PATCH/DELETE | `/api/admin/name-blacklist` | Name blacklist management |
| GET/POST/PUT/DELETE | `/api/admin/automod-rules` | AutoMod rule management |
