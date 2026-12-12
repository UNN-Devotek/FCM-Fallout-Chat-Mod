# REST API Reference

All routes under `/api/` are subject to `apiLimiter` (100 req/15min per session token, 500/15min per IP) unless noted. Responses use `{ "data": ... }` on success and RFC 7807 on error.

Auth abbreviations:
- **public** — no auth required
- **requireAuth** — `X-Auth-Token` session (desktop overlay)
- **requireClientAuth** — `X-Auth-Token` session + optional install-token binding check
- **requireClientOrWebUser** — `requireClientAuth` when `X-Auth-Token` is sent; otherwise a website Discord session whose Discord account is linked to a game user (403 when unlinked)
- **requireDiscordRole(...)** — Discord OAuth2 session with a qualifying role (owner/admin/moderator) OR `X-API-Key`
- **requireAdminKey** — `X-Admin-API-Key` header
- **requireDashboardAuth** — any signed-in web user (dashboard Discord session or public Discord session)
- **requireAnyAuthedClient** — any of: `X-Auth-Token` session, Discord OAuth session, public Discord session

---

## Auth (`/auth/*`, `/api/auth/*`)

These routes are outside `/api/` and not subject to `apiLimiter`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/auth/discord` | public | Initiate Discord OAuth2 (admin dashboard) |
| GET | `/auth/discord/callback` | public | OAuth2 callback; sets session |
| GET | `/auth/nexus` | public | Initiate Nexus OAuth2 + PKCE (feature-flagged) |
| GET | `/auth/nexus/callback` | public | Validate Nexus OAuth2 state, provision/link identity, set session |
| DELETE | `/auth/nexus` | requireAuth | Unlink Nexus identity unless it is the last provider |
| GET | `/auth/discord/link` | public | Initiate Discord link for desktop client (`?installToken=`) |
| GET | `/auth/discord/link/callback` | public | OAuth2 callback for desktop link |
| GET | `/auth/steam` | public | Initiate Steam OpenID sign-in for `/link` |
| GET | `/auth/steam/link` | public | Initiate Steam OpenID link for desktop client (`?installToken=`) |
| GET | `/auth/steam/callback` | public | Validate Steam OpenID assertion and establish/link the account |
| GET | `/auth/logout` | public | Destroy session |
| GET | `/auth/me` | Discord session | Current admin user identity + avatarUrl |
| GET | `/auth/ws-ticket` | Discord session | Issue 60s single-use browser WS ticket (staff observer or regular web client) |
| GET | `/api/auth/discord-status/:installToken` | public | Poll Discord link status for desktop client; when linked, also performs the bounded live supporter-role reconciliation |
| GET | `/api/auth/steam-status/:installToken` | public | Poll verified Steam link status for the desktop client |
| POST | `/api/dev/login-as` | loopback or `X-Dev-Persona-Key`, DEV-only | Issue an immediate synthetic persona session for an unpackaged local or hosted DEV overlay (`{ persona, installToken }`) |
| GET | `/auth/discord/dev-login` | public, DEV-only | Legacy OAuth-gated persona login (`?installToken=&persona=`); not used by the overlay DevAccount buttons |
| GET | `/api/auth/dev-login-status/:installToken` | public, DEV-only | Consume the one-time legacy hosted DEV persona session grant |

See [auth.md](./auth.md) for full details.

---

## Users (`/api/users`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/users` | requireDiscordRole(owner/admin/mod) | List all users |
| POST | `/api/users` | public + rate-limited | Register a new install (requires `X-App-Client-Key`) |
| DELETE | `/api/users/session` | requireAuth | Log out / invalidate session token |
| GET | `/api/users/mention-search` | public (apiLimiter only) | Username autocomplete for @mentions |
| GET | `/api/users/:id/profile` | public | Public-safe user profile (excludes ban reason, installToken, endpoint); adds `guildTag` / `guildColor` (hex) when the user is in a tagged guild and guilds are enabled |
| GET | `/api/users/:id` | requireDiscordRole(owner/admin/mod) | Full user record |
| GET | `/api/users/:id/aliases` | requireDiscordRole(owner/admin/mod) | Username alias history |
| GET | `/api/users/:id/messages` | requireDiscordRole(owner/admin/mod) | Messages by user |
| POST | `/api/users/:id/mute` | requireDiscordRole(owner/admin/mod) | Mute user |
| DELETE | `/api/users/:id/mute` | requireDiscordRole(owner/admin/mod) | Unmute user |
| POST | `/api/users/:id/kick` | requireDiscordRole(owner/admin/mod) | Kick user from chat |
| POST | `/api/users/:id/ban` | requireDiscordRole(owner/admin) | Ban user |
| DELETE | `/api/users/:id/ban` | requireDiscordRole(owner) | Unban user |
| POST | `/api/users/:id/wipe` | requireDiscordRole(owner) | Wipe all user data |
| DELETE | `/api/users/:id` | requireDiscordRole(owner) | Delete user record |

`POST /api/users` applies `registerIpFloodLimiter` + `registerLimiter` + `authLimiter` in sequence. See `routes/users.ts`.

The staff list and detail responses include `hudAutoEventsMuted`. For `GET /api/users`, `search`
accepts player name and Steam ID prefixes or an exact user or installation UUID. The list
includes resolved `displayName` and `fo76Name` fields for linked accounts.

## Provider links (`/api/link`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| DELETE | `/api/link/provider/:provider` | requireAuth | Unlink Steam/Nexus when another provider remains; Discord unlink also revokes the current overlay session and evicts its live relay connections |

Discord unlink clears the Discord identity fields but preserves the FCM account and
Discord-keyed entitlements. The caller is logged out and must complete provider sign-in
again before the overlay can reconnect.

---

## Auth Routes (under `/api/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/auth/session` | public | Issue session token for an installToken |

Defined in `routes/auth.ts`.

---

## Devices (`/api/devices`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/devices/enroll` | public (rate-limited) | Enroll a device keypair (ECDSA P-256 public key) |
| GET | `/api/devices/admin/list` | requireDiscordRole(owner/admin) | List enrolled devices |
| DELETE | `/api/devices/admin/:installToken` | requireDiscordRole(owner/admin) | Revoke device keypair |

See [auth.md](./auth.md) for the keypair auth protocol.

---

## Channels (`/api/channels`)

Uses `channelsLimiter` (500 req/15min) instead of `apiLimiter`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/channels` | public | List all active channels |
| POST | `/api/channels` | requireDiscordRole(owner/admin) | Create a channel |
| PATCH | `/api/channels/:id` | requireDiscordRole(owner/admin) | Update channel |
| DELETE | `/api/channels/:id` | requireDiscordRole(owner) | Archive channel |

---

## Messages (`/api/messages`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/messages/public` | public | Recent messages (public read-only mode) |
| GET | `/api/messages/search` | requireDiscordRole(owner/admin/mod) | Full-text message search |
| GET | `/api/messages` | requireAuth | Message history (authenticated) |
| POST | `/api/messages` | requireDiscordRole(owner/admin/mod) | Publish an admin message live and relay to Discord; no history row |
| POST | `/api/messages/scrub` | requireDiscordRole(owner/admin) | Replace content of the supplied message UUIDs with `[REDACTED]` |
| DELETE | `/api/messages/:id` | requireDiscordRole(owner/admin/mod) | Delete a message |

Authenticated administrator WebSocket chat is a separate persisted path using
`source: "web"`. Its ACK UUID and broadcast timestamp are retained through Bull
and the composite `(id, created_at)` SQL key. The REST publication above remains
live-only and passes that generated UUID/time to the ordinary Discord relay. Its original
input/prefix is retained privately until verified relay completion, without adding a history
row. Required relay uncertainty blocks maintenance drain even though the existing HTTP 201
availability response is preserved; see [runtime maintenance](runtime-maintenance.md).
Audited mutations resolve the internal actor before changing data;
unconfirmed attribution returns HTTP 503 under the [audit attribution rules](auth.md).

---

## Guilds (`/api/guilds`)

Guilds replaced parties (product spec: [docs/product/guilds.md](../product/guilds.md)). One guild per
user, enforced by the unique `guild_members.user_id` index. `/api/parties` and `/api/admin/parties`
are gone (404), so old clients hide their Party tab.

Guilds are always on (there is no feature flag). Errors are RFC 7807 with the guild rule's message
in `detail` and, for client errors, a stable `code` (below); success bodies are wrapped in
`{ "data": … }`. Malformed guild ids return 404 (`guild_not_found`).

Public (unauthenticated, registered before the auth-gated mount):

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/guilds/public` | public (guildsListLimiter) | Directory fields only (`?q=&recruitment=&cursor=&limit=`); never rosters, chat, MOTD or settings |

Authenticated endpoints (`requireClientOrWebUser` on the whole router, so the overlay and the
signed-in website share them):

| Method | Path | Limiter | Description |
|--------|------|---------|-------------|
| GET | `/api/guilds` | guildsListLimiter | Directory, activity-ranked; `q` matches name or tag prefix, `recruitment`, offset `cursor`, `limit` (max 100) |
| POST | `/api/guilds` | guildCreateLimiter | Create (`name`, optional `tag`, `color`, `description`, `recruitment`) → 201. `recruitment` is `open`, `apply` or `invite`. Requires a linked Discord account, not muted/banned, not already in a guild |
| GET | `/api/guilds/me` | guildsListLimiter | `{ guild, rank, joinedAt, pendingApplicationCount, invites, applications }`. `guild` uses the serialized shape (`color` = preset id, `colorHex` = hex); invites carry `id, guildId, guildName, guildTag, guildColorHex, inviterName, createdAt` |
| POST | `/api/guilds/upload-emblem` | guildEmblemUploadLimiter | Emblem upload (multer memory, raster formats only); returns the URL to save with PATCH |
| GET | `/api/guilds/:id` | guildsListLimiter | Profile (members see MOTD) |
| GET | `/api/guilds/:id/members` | guildsListLimiter | Roster (members only) |
| GET | `/api/guilds/:id/messages` | guildsListLimiter | Guild chat history (`before`, `limit`; members only) |
| PATCH | `/api/guilds/:id` | guildInviteLimiter | Edit `name`, `tag`, `color`, `description`, `recruitment`, `emblemUrl` (Guild Master); `motd` (Officer+) |
| DELETE | `/api/guilds/:id` | guildInviteLimiter | Disband (Guild Master) |
| POST | `/api/guilds/:id/join` | guildJoinLimiter | Join an `open` guild |
| POST | `/api/guilds/:id/apply` | guildJoinLimiter | Apply to an `apply` guild (`message`) → 201; max 3 pending per user |
| GET | `/api/guilds/:id/applications` | guildsListLimiter | Pending applications (Officer+) |
| POST | `/api/guilds/:id/applications/:appId/approve` · `/deny` | guildInviteLimiter | Review an application (Officer+) |
| DELETE | `/api/guilds/applications/:appId` | guildJoinLimiter | Withdraw my application |
| GET | `/api/guilds/:id/invite-search` | guildsListLimiter | `?q=` (2+ chars) → `{ users: [{ userId, displayName, avatarUrl, inGuild }] }`, max 10, blocked users excluded (Officer+) |
| POST | `/api/guilds/:id/invite` | guildInviteLimiter | Invite `userId` → 201 (Officer+) |
| POST | `/api/guilds/invites/:inviteId/accept` · `/decline` | guildJoinLimiter | Answer an invite |
| POST | `/api/guilds/:id/leave` | guildJoinLimiter | Leave (the Guild Master must transfer or disband first) |
| POST | `/api/guilds/:id/kick` | guildInviteLimiter | Remove `userId` (Officers remove Members; the Guild Master removes anyone) |
| POST | `/api/guilds/:id/promote` · `/demote` | guildInviteLimiter | Change rank of `userId` (Guild Master) |
| POST | `/api/guilds/:id/transfer` | guildInviteLimiter | Hand Guild Master to `userId` |
| POST | `/api/guilds/:id/claim` | guildInviteLimiter | Claim leadership after the Guild Master is inactive 60 days (Officer) |

Accounts younger than 3 days cannot use guilds (403). Rule outcomes worth knowing: a full guild is **409 "This guild is full."**; a 4th tag change inside
any rolling 30 days is **429** (`tag_cooldown`; serialized guilds carry `tagChangesLeft` and `nextTagChangeAt`); an expired (7-day) invite or application is **410**; a reserved,
blocklisted or prohibited name/tag is **400**.

Problem `code` values (`GuildError` third argument; `errorHandler` emits a string `code` only on
4xx): `name_required`, `name_length`, `name_characters`, `name_taken`, `name_held`, `name_blocked`,
`text_blocked`, `tag_format`, `tag_reserved`, `tag_blocked`, `tag_prohibited`, `tag_taken`,
`tag_held`, `tag_cooldown`, `not_eligible`, `guild_not_found`, `not_member`, `already_in_guild`,
`guild_full`, `recruitment_mismatch`, `already_applied`, `application_limit`, `target_in_guild`,
`already_invited`, `expired`, `master_cannot_leave`, `master_active`. Refusals without a code
(rank checks, bad input) carry only `detail`.

Staff endpoints (`requireDiscordRole('owner','admin','moderator')`, every action audited):

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/admin/guilds` | List all guilds (`?q=&includeDisbanded=`) |
| GET / PUT | `/api/admin/guilds/reserved-tags` | Read / replace the extra reserved tag list (`tags`) |
| GET | `/api/admin/guilds/:id` | Guild detail with roster |
| GET | `/api/admin/guilds/:id/messages` | Guild chat (`before`, `limit`, `includeDeleted`) |
| DELETE | `/api/admin/guilds/:id/messages/:messageId` | Soft-delete a guild message |
| POST | `/api/admin/guilds/:id/reset-tag` · `/reset-name` | Clear the tag / replace the name with a neutral placeholder |
| DELETE | `/api/admin/guilds/:id/members/:userId` | Remove a member (runs succession if it was the Guild Master) |
| PATCH | `/api/admin/guilds/:id/cap` | Set `maxMembers` |
| POST | `/api/admin/guilds/:id/disband` | Disband (`reason`) |

Read-only debug mirrors `/admin/debug/guilds`, `/admin/debug/guilds/:id` and
`/admin/debug/guilds/:id/messages` use `requireAdminKey`.

**Capacity guard.** Join, application approval and invite acceptance all go through
`joinWithCapacity`: one `prisma.$transaction` that first locks the guild row
(`SELECT … FROM guilds WHERE id = … FOR UPDATE`), then counts members and inserts. Concurrent
joins serialize on that lock, so membership never exceeds `max_members`. (A bare transaction
without the lock is not safe under READ COMMITTED.)

---

## Giveaways (`/api/giveaways`)

Community item raffles. Created and joined via the `/giveaway` chat command; draw timer fires
automatically server-side. The REST endpoints are for the dashboard and admin tooling.

| Method   | Path                        | Auth                                    | Description             |
|----------|-----------------------------|-----------------------------------------|-------------------------|
| GET      | `/api/giveaways`            | requireClientAuth                       | List active giveaways   |
| DELETE   | `/api/admin/giveaways/:id`  | requireDiscordRole(owner/admin/mod)     | Force-cancel a giveaway |

Overlay, Discord `/giveaway` and buttons, and the optional native HUD's
`giveaway start/list/last/join/leave/stop` commands share this service. HUD
commands are bound to the linked relay token. Announcements and results are
persisted in the channel where `start` was sent and mirrored as
Discord embeds in that channel's configured relay mapping, with live entry counts
and final results. Channels without a Discord mapping receive the in-app card
without posting to an unrelated Discord channel.

HUD event shortcuts are also accepted when they match an enabled `announce`
command. The relay enforces that command's source-channel restriction and
target (Events for the seeded commands), then ingests the announcement through
the normal moderation and Discord relay path. Other HUD slash commands retain
their existing rejection. The 33 seeded event shortcuts include `/gu` (Gearing
Up); the migration `20260926000000_restore_missing_event_commands` restores
`/acp`, `/bob`, and `/ct` only when those rows are absent, preserving existing
administrator edits. Hosted installations that use `prisma db push` apply the
same backfill through the startup post-push patches.

`id` in the admin delete path is the giveaway `shortId` (6-char, e.g. `A1B2C3`), not the UUID.

---

## Block (`/api/block`)

`requireClientAuth` applied to whole router.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/block` | requireClientAuth | List blocked users |
| POST | `/api/block` | requireClientAuth | Block a user |
| DELETE | `/api/block/:userId` | requireClientAuth | Unblock a user |

---

## Presence (`/api/presence`)

The old `/api/presence/server-messages`, `/api/presence/same-server` and
`/api/users/presence/same-server` routes are not mounted in the current backend. Retained Server
UI code still references some of them; those references do not constitute supported endpoints.
Current WebSocket presence is account/process status, not desktop world membership. Native HUD
rooms use `/relay`; the optional [background bridge](../overlay/zfe/background-server-bridge.md)
connects them through private authenticated `bridge:*` WebSocket frames in the local candidate;
it does not revive these REST routes. See [presence](../realtime/presence-and-sessions.md).

---

## Player List (`/api/player-list`)

Uses `playerListLimiter` (30 req/min per token). This is a compatibility snapshot endpoint;
the current desktop client no longer runs the old GameMonitor five-second reporting loop.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/player-list` | requireClientAuth | Submit nearby player list snapshot |

Accepted fields are `players`, optional `endpoint`, and optional `sessionId`/`worldSessionId`.
The route validates/caches names for compatibility and lookup commands; it does not establish
room membership or authorize a caller to send into a submitted session ID.

---

## Reports — Chat Message Reports (`/api/reports`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/reports` | requireAuth | Submit a report about a chat message |
| GET | `/api/reports` | requireDiscordRole(owner/admin/mod) | List reports |
| GET | `/api/reports/:id` | requireDiscordRole(owner/admin/mod) | Report detail |
| PATCH | `/api/reports/:id` | requireDiscordRole(owner/admin/mod) | Resolve report |

---

## Player Reports (`/api/player-reports`)

Player reports and bug reports submitted via the web form.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/player-reports` | requireDiscordRole(owner/admin/mod) | List player reports |
| GET | `/api/player-reports/mine` | requireDashboardAuth | Own submitted reports |
| GET | `/api/player-reports/mine/:id` | requireDashboardAuth | Own report detail |
| POST | `/api/player-reports` | requireDashboardAuth | Submit player/bug report |
| POST | `/api/player-reports/upload-image` | requireDashboardAuth | Attach images (multer, 5 MB × 3) |
| PATCH | `/api/player-reports/:id` | requireDiscordRole(owner/admin/mod) | Update/resolve report |

---

## Applications (`/api/applications`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/applications` | requireDiscordRole(owner/admin/mod) | List staff applications |
| GET | `/api/applications/mine` | requireDashboardAuth | Own application list |
| GET | `/api/applications/mine/:id` | requireDashboardAuth | Own application detail |
| POST | `/api/applications` | public + applicationsLimiter (3/hr/IP) | Submit staff application |
| PATCH | `/api/applications/:id` | requireDiscordRole(owner/admin) | Update application status |

---

## Cosmetics & Supporter tier (`/api/cosmetics`, `/api/supporter`)

Chat appearance personalisation and the paid supporter entitlement. Design record:
[docs/product/supporter-tier.md](../product/supporter-tier.md).

| Method | Path | Auth | Description |
| ------ | ---- | ---- | ----------- |
| GET | `/api/supporter/tiers` | public | Pricing data for the marketing page (tier labels, prices, option counts) |
| GET | `/api/cosmetics/catalog` | requireDashboardAuth | Colour + effect catalog, reserved colours, picker bounds and contrast floor. **Single source of truth** — the web picker, the Discord `/cosmetics` autocomplete and the user guide all render from this rather than re-declaring it |
| GET | `/api/supporter/status` | requireDashboardAuth | Caller's tier, entitled tier, whether privileges are active, and whether they need to rejoin the Discord; refreshes the caller's live tier role first |
| GET | `/api/overlay/cosmetics` | requireAuth (`X-Auth-Token`) | Electron overlay's self-only appearance payload: catalog, resolved/stored cosmetics and active Discord tier. Performs a bounded live role check first. The target comes solely from the install session, never from a renderer-supplied user id. |
| PATCH | `/api/overlay/cosmetics` | requireAuth (`X-Auth-Token`) + rate limit | Electron overlay's self-only cosmetic update. Rechecks the live role before applying the same `applyCosmetics()` service and PATCH semantics as the profile and Discord bot. |
| GET | `/api/users/:id/cosmetics` | requireDashboardAuth | Resolved + stored cosmetics. Self, or moderator+. A self-read refreshes the live tier role first. |
| PATCH | `/api/users/:id/cosmetics` | requireDashboardAuth + rate limit | Self only. Refreshes the live tier role before applying a partial patch |
| POST | `/api/admin/users/:id/cosmetics/reset` | requireDiscordRole(owner/admin/moderator) | Reset an abusive colour, effect or tag to defaults (#232) |

### PATCH semantics

An **absent** key means "leave unchanged"; an explicit **`null`** means "clear". The two
are distinct and the service relies on that.

Appearance patches include `starColorPresetId`, which is independent of
`colorPresetId`. It accepts the same catalog and tier rules as a username colour. The
fixed supporter marker remains `★`; clients never accept a glyph from the API. Clear it
with `starColorPresetId: null` (or Discord `/cosmetics clear field:star`).

```json
{ "colorPresetId": "cryo", "effectId": null }
```

`colorPresetId` and `customColorHex` are mutually exclusive — setting one clears the other.

### Error responses

RFC 7807 as usual, with a machine-readable `code` matching the service's rejection reason:

| Reason | Status | Meaning |
| --- | --- | --- |
| `tier_locked` | 403 | Option requires a higher supporter tier |
| `blacklisted` | 400 | Name/tag rejected by the blacklist or automod. **Deliberately does not say which pattern matched** — that would make the endpoint an oracle for probing the filters |
| `invalid_tag` | 400 | Length or charset |
| `invalid_color` | 400 | Unparseable, below the contrast floor, or too close to a reserved colour |
| `not_found` | 404 | No such user |

The cosmetic appearance PATCH routes are rate-limited at **120 / 5 min per IP**
(`cosmeticsAppearanceLimiter`; 500 for an unpackaged dev overlay). They do not submit
candidate display names to blacklist/automod matching, so the free chat-name endpoint
retains its separate, stricter 20 / 5 min anti-probing bucket.

## Free chat name (`/api/users/:id/chat-name`)

| Method | Path | Auth | Description |
| ------ | ---- | ---- | ----------- |
| PATCH | `/api/users/:id/chat-name` | `requireDashboardAuth` + write rate limit | Self only. Sets the user's free account chat name; `{ "chatName": null }` clears it and restores the Fallout 76 / Discord-derived name. No supporter tier or calendar cooldown applies. Names are 2–32 characters after sanitisation and pass the same blacklist/automod checks as other visible identity fields. |

### Note on ownership

`requireDashboardAuth` does **not** enforce ownership, so these controllers scope by the
caller's `discordId` themselves.

---

## Commands (`/api/commands`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/commands` | public | List available chat commands |
| POST | `/api/commands` | requireDiscordRole(owner/admin) | Create command |
| PATCH | `/api/commands/:id` | requireDiscordRole(owner/admin) | Update command |
| DELETE | `/api/commands/:id` | requireDiscordRole(owner/admin) | Delete command |

---

## Releases (`/admin/releases`, `/api/releases`)

Mounted at both paths. Auth is handled inside `releasesController` using `ADMIN_RELEASE_TOKEN`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/admin/releases` or `/api/releases` | Bearer `ADMIN_RELEASE_TOKEN` | Publish a new release; updates the server's in-memory `latestVersion` cache (new WS connects receive `app:update-available`) |
| GET | `/admin/releases` or `/api/releases` | public | List releases (current version + notes) |
| DELETE | `/admin/releases/:version` | Bearer `ADMIN_RELEASE_TOKEN` | Remove release entry |

**POST body:** `{ version, downloadUrl, releaseNotes, releaseTarget, announce?, suppressNotifications? }` where
`releaseTarget` is required and is one of `overlay`, `hud`, or `both`. `downloadUrl`,
`portableDownloadUrl` and `hudModUrl` must be `https` URLs on the configured downloads host
(`RELEASE_DOWNLOAD_HOST`, default `falloutchatmod.com`) under `/downloads/`, with no port, credentials,
query or fragment; anything else is a 400. The publish gate does not request the submitted string: it
probes a URL rebuilt from the configured host and the re-encoded path, and records the URL as submitted. `hud` and `both` require
`hudModVersion` plus `hudModUrl`; `overlay` must omit them. The target determines the embed title,
download links, and opt-in notification role(s). `announce` defaults to `true`; `suppressNotifications`
defaults to `false`. Release announcements never use `@everyone` or `@here`. Set `announce` to `false`
to skip Discord entirely, or `suppressNotifications` to `true` to retain the visible role mention
without sending push notifications. An announced publish whose target role setting
(`OVERLAY_UPDATE_NOTIFICATION_ROLE_ID` / `HUD_MOD_UPDATE_NOTIFICATION_ROLE_ID`) is unset or not a
Discord role ID is refused with `409` and `code: "release_announcement_not_configured"` before any
download probe, Discord post or database write. The site download, `latestVersion` cache / in-app `app:update-available`,
and GitHub Release still update in either quiet mode. See
[releasing-the-overlay.md](../deployment/releasing-the-overlay.md) → Step 6.

---

## Version (`/api/version`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/version` | public | Current backend version string |

---

## Health (`/api/health`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/health` | public | Service health (DB + Redis ping) |

During operator maintenance or a signal drain, health reports `data.status: "maintenance"`.
Frozen health probes bypass session/rate-limit writes. Other requests receive retriable HTTP 503
before mutation-producing middleware; existing static downloads and installer scripts remain
readable. See [runtime maintenance](runtime-maintenance.md) for activation and shutdown behavior.

---

## Admin Users (`/api/admin-users`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin-users` | requireDiscordRole(owner/admin/mod) | List admin users |
| PATCH | `/api/admin-users/:id` | requireDiscordRole(owner) | Update admin role |
| DELETE | `/api/admin-users/:id` | requireDiscordRole(owner) | Remove admin user |

---

## Audit Log (`/api/audit-log`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/audit-log` | requireDiscordRole(owner/admin/mod) | Paginated audit log |

See [../moderation/](../moderation/) for full moderation documentation.

---

## Moderation (`/api/moderation`)

Documented in [../moderation/](../moderation/). Covers:
- Bans, kicks, mutes (`/api/moderation/kicks`, `/mutes`, `/bans`, `/evidence`, `/users/lookup`)
- AutoMod rules (`/api/moderation/automod-rules`, `/automod-violations`)
- Settings (`GET`/`PATCH /api/moderation/settings`) — the key/value `moderation_settings` store.
  `PATCH` has three validation paths: `mod_log_channel_id` (Discord snowflake),
  the AI moderation keys (`ai_moderation_enabled` boolean string,
  `ai_moderation_mode` = `shadow`|`enforce`, `ai_moderation_thresholds` /
  `ai_moderation_identifier_thresholds` JSON of category → score in `(0,1]`),
  and everything else (positive integers). See
  [../moderation/ai-moderation.md](../moderation/ai-moderation.md).
- Voice settings, embed builder, reaction-role panels — see [../discord/](../discord/)

`GET /api/moderation/users/:userId/hud-auto-event-mute` returns the account's `hudAutoEventsMuted`
status. `GET` and `PUT` on this path require a moderator, admin, or owner, authenticated with a
Discord dashboard session or the desktop overlay's `X-Auth-Token`. Send `{ "muted": true }` to
mute automatic HUD event announcements and `{ "muted": false }` to restore them. The response
is `{ "data": { "hudAutoEventsMuted": true } }`
when muted. A missing user returns 404 and a protected staff target returns 409. Repeating the
same state adds no audit row.

`GET /api/moderation/hud-auto-event-mute` gives moderators and above the server-wide status as
`{ "data": { "muted": false } }` by default. `PUT` on the same path requires an admin or owner
and accepts `{ "muted": true }` or `{ "muted": false }`. Both methods accept the same dashboard
and desktop session types as the per-account control. The reply has the same
shape as `GET`. The setting persists in `moderation_settings`, and each change is audited.

---

## Community Stats (`/api/admin/community-stats`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/community-stats` | requireDiscordRole(admin) | Signup/message/version/download metrics (`?range=90d`) |

Debug mirror: `GET /admin/debug/community-stats` — `requireAdminKey`.

---

## Name Blacklist (`/api/admin/name-blacklist`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/name-blacklist` | requireDiscordRole(owner/admin) | List blacklisted name patterns |
| POST | `/api/admin/name-blacklist` | requireDiscordRole(owner/admin) | Add pattern. 400 when `matchType` is `regex` and the pattern is too long, does not compile or nests quantifiers |
| PATCH | `/api/admin/name-blacklist/:id` | requireDiscordRole(owner/admin) | Change `pattern`, `matchType`, `enabled` or `note`. The entry is judged as it will be stored, so changing only the pattern or only the match type is checked against the stored half; 400 for an unusable regex, 404 for a missing entry |
| DELETE | `/api/admin/name-blacklist/:id` | requireDiscordRole(owner/admin) | Remove pattern |

---

## Admin Status (`/api/admin/status`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/admin/status` | requireDiscordRole(owner/admin/mod) | Live service status snapshot |

---

## Discord Emojis + Tenor Search

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/discord-emojis` | requireAnyAuthedClient | Guild emoji list |
| GET | `/api/tenor-search` | requireAnyAuthedClient | Tenor GIF proxy (`?q=`) |

---

## Debug Overlay Reports

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/debug/overlay-report` | requireClientAuth + debugReportLimiter | Submit overlay diagnostic snapshot |
| GET | `/admin/debug/overlay-reports` | requireAdminKey | List submitted reports |
| GET | `/admin/debug/room-diagnostics` | requireAdminKey | List privacy-safe room/roster evidence (optional relay `userId`, `limit` 1–200) |

---

## Public Moderation Log

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/public/moderation-log` | public | Public-safe moderation action log |

---

## Public Stats (`/api/public/stats`)

Mounted **before** `requireClientAuth` so it is reachable with no auth. Exposes
only world-readable aggregates — no PII, no per-user rows. Rate-limited 60 req /
15 min per IP (Redis-backed, fail-open). Heavy aggregates are cached in memory
30 s in `publicStatsService`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/public/stats` | public | World-readable aggregate community stats |

Response (`{ data: {...} }`):

```jsonc
{
  "data": {
    "onlineNow": 12,            // current WS client count (same source as /api/health websocket_clients)
    "totalUsers": 4210,         // count(*) from users
    "totalMessages": 98300,     // lifetime non-deleted messages (pg_class reltuples estimate, exact fallback)
    "usersOverTime": [          // LAST 7 DAYS, daily buckets, CUMULATIVE running total
      { "bucket": "2026-05-29T00:00:00.000Z", "total": 4150 }
      // ... 7 entries, UTC-midnight day boundaries
    ],
    "onlineOverTime": [         // LAST 7 DAYS, daily buckets, PEAK (max) online that day; 0 if no snapshot
      { "bucket": "2026-05-29T00:00:00.000Z", "online": 9 }
      // ... 7 entries, SAME 7 day-boundaries/order as usersOverTime
    ]
  }
}
```

Both time-series share an identical 7-day daily axis (UTC-midnight boundaries via
`generate_series`) so the frontend can zip them by `bucket` for a single dual-line
chart. Every day appears in both arrays — `online` is `0` for days with no
snapshot yet — so the arrays are always equal length and aligned order.

---

## Migration Suite (`/admin/migration`)

Outside `/api/`; gated by `requireMigrationKey` (10 req/15min per IP).

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/admin/migration/sql` | requireMigrationKey | Execute ad-hoc SQL (returns up to 1000 rows) |
| POST | `/admin/migration/dump` | requireMigrationKey | Stream `pg_dump` as `.sql` attachment |
| POST | `/admin/migration/restore` | requireMigrationKey | Pipe SQL dump into `psql` (overwrites data) |
| POST | `/admin/migration/storage/dump` | requireMigrationKey | Stream allowed wiki/CAMP objects as a tar archive |
| POST | `/admin/migration/storage/restore` | requireMigrationKey | Add allowed objects from a raw tar stream; returns `{ data: { restored, rejected, failed } }` |
| POST | `/admin/migration/backfill-images` | requireMigrationKey | Start wiki image backfill, optionally CAMP; returns HTTP 202 |

Accepted restores remain tracked after the HTTP client disconnects. Database
restore awaits verified child closure; storage restore awaits archive entries and
each object PUT. Child/input/archive failures and unconfirmed PUTs retain private
runtime failure evidence and prevent a clean maintenance drain. A nonzero storage
`failed` count remains a required-effect failure even when the counter response is
HTTP 200. Invalid object keys are rejected before writing and counted separately.
Read-only dump disconnects cancel reads and await teardown. See
[runtime maintenance](runtime-maintenance.md#accepted-work-accounting-and-close-ordering).

---

## Static Assets

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/avatars/default` | public | Default Pip-Boy SVG avatar |
| GET | `/avatars/:discordId` | public | User Discord avatar (streams MinIO, falls back to CDN) |
| GET | `/party-images/:imageId` | public | Guild emblems and historical party images (streams MinIO `party-images/` prefix) |

---

## Developer Role Verification (`/api/internal/verify-dev-role`)

Production endpoint. Used by the hosted dev environment dual-role gate to ask the prod backend whether a Discord user holds the prod developer role. See [docs/deployment/hosted-dev-environment.md](../deployment/hosted-dev-environment.md) for the full design.

Rate-limited: 30 req/min per IP.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/internal/verify-dev-role?discordId=<id>` | Bearer `PROD_VERIFY_TOKEN` (constant-time) | Returns `{ data: { hasDevRole: boolean } }` |

**Auth:** `Authorization: Bearer <PROD_VERIFY_TOKEN>` header required. 403 if missing, invalid, or if `PROD_VERIFY_TOKEN` / `PROD_GUILD_ID` / `PROD_DEVELOPER_ROLE_ID` are not configured (fail-closed).

**Query parameter:** `discordId` — numeric string (1–32 digits), required. 400 if absent or non-numeric.

**Responses:**

| Status | Condition |
|--------|-----------|
| 200 | `{ "data": { "hasDevRole": true\|false } }` — member not in guild resolves to `false`, not an error |
| 400 | Missing or invalid `discordId` |
| 403 | Bad/missing token, or endpoint not configured |
| 502 | Discord transport failure (do not treat as "no role") |

Source: `backend/src/routes/verifyDevRole.ts`, `backend/src/controllers/verifyDevRoleController.ts`

---

## Simulation Routes (`/api/admin/sim/*`)

**DEV-ONLY** — mounted only when `NODE_ENV === 'development'` and `ENABLE_DEV_LOGIN` is set. All routes require `Authorization: Bearer <ADMIN_API_KEY>`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/admin/sim/users` | Bearer `ADMIN_API_KEY` | Bulk-create simulation users (default 100, max 200); returns session tokens |
| DELETE | `/api/admin/sim/users` | Bearer `ADMIN_API_KEY` | Delete all simulation users (those with `installToken` starting with `sim-`) |
| POST | `/api/admin/sim/stream` | Bearer `ADMIN_API_KEY` | Drip synthetic FO76-flavored chat messages through the real WS broadcast path |

### POST `/api/admin/sim/stream`

Drips `count` synthetic messages authored by existing sim users through the **real** `broadcast()` / `localBroadcast()` path — identical to the live `chat:message` hot path. Messages are also queued for write-behind persistence via `messagePersist`. Fire-and-forget: returns immediately; self-terminates after `count` messages.

Request body:

| Field | Type | Default | Notes |
|-------|------|---------|-------|
| `count` | integer | 20 | Max 200 |
| `intervalMs` | integer | 1500 | Spacing between messages (ms); clamped 100–30 000 |
| `channelId` | string | General channel UUID | Target channel |

Response: `{ "data": { "started": true, "count", "intervalMs", "channelId", "authors" } }`

Source: `backend/src/routes/simUsers.ts`

---

## Admin Debug Mirrors Pattern

Endpoints under `/admin/debug/*` are exact mirrors of their `/api/admin/*` counterparts but gated by `X-Admin-API-Key` instead of a Discord OAuth session. They are NOT mounted under `/api/` and are not subject to `apiLimiter`. This pattern allows CLI tooling (curl, scripts) to access admin functionality without a browser OAuth session.

## CAMP Item Search (`/api/camp`)

Public endpoints — no auth required. Mounted **before** `requireClientAuth`. Served from the local `camp_items` Postgres table (populated from the 76-CAMPDatabase JSON on first boot; refreshable via admin endpoint).

| Method | Path | Auth | Rate limit | Description |
|--------|------|------|------------|-------------|
| GET | `/api/camp/search?q=&limit=` | public | `campSearchLimiter` (300 req/15min) | Case-insensitive LIKE search on `camp_items.name`. Returns items with `imageUrl` + `sourceLabel`. `limit` capped at 20. |
| GET | `/api/camp/img/:id` | public | none | Image proxy — streams the item's `.webp` thumbnail from MinIO; falls back to mrsblobby GitHub Pages CDN. In-memory byte cache (≤400 entries). |
| POST | `/api/admin/camp/ingest` | requireDiscordRole(owner/admin) | `apiLimiter` | Full re-sync: fetch JSON, upsert all rows (source labels + image mirror). Returns `{ data: { status, fetched, upserted, imagesAdded } }`. |
| GET | `/api/admin/camp/updates` | requireDiscordRole(owner/admin) | `apiLimiter` | Check whether the upstream JSON has changed since last sync. Cached ~5 min. Returns `{ data: CampUpdateStatus }`. |

### Query parameters — `GET /api/camp/search`

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| `q` | string | required | Search term |
| `limit` | integer | 8 | Capped at 20 |

### Response shape — `GET /api/camp/search`

```json
{
  "data": [
    {
      "id": "a1b2c3d4-...",
      "name": "Wood Stove",
      "category": "Furniture",
      "subCategory": "Appliances",
      "budgetCost": 2,
      "plan": "Plan: Wood Stove",
      "imageUrl": "/api/camp/img/a1b2c3d4-...",
      "sourceLabel": "Plan: Wood Stove",
      "sourceType": "plan"
    }
  ]
}
```

`plan` is `null` when no plan is required. `budgetCost` is `null` when unknown. `imageUrl` is `null` when no image has been mirrored yet.

### Response shape — `GET /api/admin/camp/updates`

```json
{
  "data": {
    "lastSyncAt": "2026-06-05T00:00:00.000Z",
    "updatesAvailable": 0,
    "checkedAt": "2026-06-05T12:00:00.000Z"
  }
}
```

`updatesAvailable` is `1` when the upstream JSON hash differs from the stored hash (a sync is recommended), `0` when up-to-date.

### `/camp` slash command

```
/camp <item name>
```

Sends a private (ephemeral) reply to the sender with the item's category, budget cost, required plan, and source. On no match: `No CAMP item found for "<query>".`

Metadata shape on match:
```json
{
  "type": "camp_item",
  "name": "string",
  "category": "string",
  "subCategory": "string",
  "budgetCost": 2.0,
  "plan": "Plan: Wood Stove",
  "imageUrl": "/api/camp/img/<id>",
  "sourceType": "plan",
  "sourceLabel": "Plan: Wood Stove",
  "source": "76 CAMP Database",
  "sourceUrl": "https://mrsblobby.github.io/76-CAMPDatabase/Live/"
}
```

---

## Retired legacy HUD transport

In deployments of this backend version, `GET /api/game/hud-feed` returns 404,
WebSocket upgrades at `/ws/hud` are rejected, and the backend does not listen
on TCP port 4001. The visible HUD uses native
`/relay`; the optional Server bridge sends its local exports through the desktop
overlay's authenticated `/ws` connection. The active `FCMHUD/1;...` native metadata
format remains supported.

Historical `hud_identity_blocks` records and the message `source = 'hud'` database
value remain readable for existing moderation and message history. New messages
cannot enter through the retired HUD transport.

---

## Wiki Catalog (`/api/wiki`)

Public endpoints — no auth required. Mounted **before** `requireClientAuth`. Served exclusively from the local Postgres catalog (`wiki_entries` / `wiki_aliases`). **Never calls Fandom.**

| Method | Path | Auth | Rate limit | Description |
|--------|------|------|------------|-------------|
| GET | `/api/wiki/search?q=&limit=` | public | `wikiSearchLimiter` (300 req/15min) | Fuzzy `pg_trgm` search over entry names + aliases. `q` 1–100 chars, null bytes stripped. Returns `{ data: [{ id, name, kind, thumbnailUrl, score }] }`. |
| GET | `/api/wiki/entry/:title` | public | `apiLimiter` | Fetch a single entry by display name (case-insensitive; alias fallback). Returns `{ data: { id, name, kind, imageUrl, imageAspect, imageMime, imageWidth, imageHeight, imageSourceUrl, images, locations, articleUrl, wikiTitle, fields, attribution, campData } }`. `fields` is trimmed per-kind subset of the infobox. `images` is an array of `{ url, aspect, isMap, width, height }` ordered by position (primary first). `locations` is a string array of spawn/find location names. `imageUrl` = `images[0]?.url` (back-compat). `campData` is an array of matching CAMP buildable rows (empty when not a CAMP item). 404 if not found; 200 with `fields: {}` / `images: []` / `locations: []` / `campData: []` when no data. |
| POST | `/api/admin/wiki/ingest` | requireDiscordRole(owner/admin) | `apiLimiter` | Body: `{ mode?: "incremental"\|"full", titles?: string[] }`. Default incremental sync is awaited and returns 200 `{ data: { status: "completed", mode, ...counts } }`. Full/targeted runs return 202 `{ data: { status: "started", mode } }`; targeted titles override the mode/category walk and retain the full-run rate/lock guard (maximum 200 titles, 300 characters each). Returns 409 when the initial full-run guard refuses a running/rate-limited request. Failures after 202 remain in the private runtime drain journal; a competing lock-held skip is expected. |
| GET | `/api/admin/wiki/updates` | requireDiscordRole(owner/admin) | `apiLimiter` | Check how many wiki pages changed since last sync. Result cached ~5 min in Redis. Returns 200 `{ data: { lastSyncAt, updatesAvailable, changedPages, newPages, checkedAt } }`. |

### Query parameters — `GET /api/wiki/search`

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| `q` | string | required | Search term, 1–100 chars |
| `limit` | integer | 10 | Capped at 50 |

### Response shape — `GET /api/wiki/entry/:title`

`fields` contains only the per-kind subset (spec §3.4); absent infobox fields are omitted (never blank rows). `attribution` is always `"Fallout Wiki · CC-BY-SA 3.0"`. `articleUrl` is the canonical Fandom article URL.

| Field | Type | Notes |
|-------|------|-------|
| `images` | `{ url, aspect, isMap, width, height }[]` | All images ordered by `position` asc (position-0 = primary/carousel-first). `isMap=true` = spawn-map overlay. Empty array if none ingested. |
| `locations` | `string[]` | Spawn / find location names (e.g. `"Whitespring Resort"`). Empty array if not set. |
| `imageUrl` | `string \| null` | Back-compat alias for `images[0]?.url`. Prefer `images[0]` in new code. |
| `campData` | `{ id, name, category, subCategory, budgetCost, plan, sourceLabel, imageUrl }[]` | All CAMP database rows whose `name` exactly matches the wiki entry name (case-insensitive). Multiple rows indicate variants or multiple categories. `budgetCost` is the C.A.M.P. budget cost (integer or null). `imageUrl` = `/api/camp/img/<id>` when the item has a mirrored image, else null. Empty array when the entry is not in the CAMP database. |

---

Key debug mirrors:
- `/admin/debug/community-stats` ↔ `/api/admin/community-stats`
- `/admin/debug/guilds/*` ↔ `/api/admin/guilds/*` (read-only subset)
- `/admin/debug/automod-rules` ↔ `/api/moderation/automod-rules`
- `/admin/debug/automod-violations` ↔ `/api/moderation/automod-violations`

Additional admin-key-only debug endpoints (no public API mirror):
- `GET /admin/debug/ws-clients` — snapshot of connected WebSocket clients
- `GET /admin/debug/presence-audit?userId=&limit=` — Redis ring buffer of raw `presence:update` payloads
- `GET /admin/debug/room-diagnostics?userId=&limit=` — 24-hour privacy-safe roster, HUD lifecycle, split and room-assignment evidence; `userId`, when supplied, is the `user_<32 lowercase hex>` relay identity, and omitting it reads the global ring
- `GET /admin/debug/users/:userId/aliases` — username alias history
- `POST /admin/debug/set-username` — force-set a user's username
- `POST /admin/debug/clear-rate-limit` — clear `rl_api:*` Redis keys
- `POST /admin/debug/merge-users` — merge a duplicate user row into the canonical one
- `POST /admin/nuke-users` — hard wipe of all users (requires `?confirm=yes-delete-everything`)

The former `peer-announce-events`, `server-messages`, `clear-matchmake-endpoints` and
`clear-user-endpoint` debug routes were removed with desktop world detection. The retained
`presence-audit` reader does not establish current room membership or imply the old
`presence:update` producer is still active.
