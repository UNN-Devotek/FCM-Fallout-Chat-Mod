# Guilds

Guilds replace parties. A guild is a persistent, named group with a short tag that is shown next
to every member's name on every chat surface (website, desktop overlay, in-game HUD, Discord relay).

Status: approved spec (owner decisions 2026-12-02). Implementation lands in phases; see
"Delivery phases" at the end.

## Retiring parties

- All parties, party members, party invites and party messages are deleted. Nothing is migrated
  and no notice is posted.
- The party feature is removed, not hidden: party REST routes, `party:*` socket events, the party
  reap job, the Party tab, party modals, party keybinds (parties 1-8, recent party) and the
  `/recent`, `/rp`, `/p1`, `/p2`, `/p3` commands all go away.
- Old clients degrade safely: `/api/parties` returns 404, which already hides the Party tab
  (`partyAvailability.ts`), and `party:*` socket frames get a `sendWsError` "Parties have been
  replaced by guilds." reply.
- The party tables are emptied by an idempotent migration in the guild launch release and dropped
  in a later release once nothing reads them.

## Rules

| Rule | Value |
| ---- | ----- |
| Guilds per user | 1 (enforced by a unique index on `guild_members.user_id`) |
| Max members | 50 by default; staff can raise it per guild |
| Create | Any linked account at least 3 days old, not banned or muted, not already in a guild |
| Ranks | `master` (Guild Master), `officer`, `member` |
| Recruitment | `open` (anyone joins), `apply` (application approved by an Officer or the GM), `invite` (invite only) |
| Pending applications | Up to 3 per user at a time |
| Invite / application expiry | 7 days |
| Joining one guild | Cancels the user's other pending invites and applications |
| Leaving | No cooldown before joining another guild |
| Name | 3-24 characters, unique ignoring case, zero-tolerance profanity check (same as parties used) |
| Tag | 2-5 characters, `A-Z` and `0-9` only, stored and shown uppercase, unique |
| Tag changes | At most 3 in any rolling 30 days (staff resets do not count and clear the count) |
| Name/tag hold | A disbanded guild's name and tag cannot be reused for 30 days |
| Color | One of the free name-color presets (`FREE_COLORS` in `backend/src/services/cosmetics/presets.ts`), stored as the preset id |
| Description | Up to 300 characters, profanity checked |
| Message of the day | Up to 200 characters, profanity checked, set by Officers or the GM |
| Emblem | Optional image, same upload path and limits as party images had |

### Rank permissions

| Action | Member | Officer | Guild Master |
| ------ | :----: | :-----: | :----------: |
| Chat, read history, leave | yes | yes | (must transfer or disband first) |
| Invite, approve/deny applications | | yes | yes |
| Kick | | Members only | anyone but themself |
| Set message of the day | | yes | yes |
| Edit name, tag, color, description, emblem, recruitment mode, member cap (up to 50) | | | yes |
| Promote / demote | | | yes |
| Transfer ownership, disband | | | yes |

### Leadership

- The Guild Master cannot leave; they transfer ownership or disband.
- If the Guild Master is banned or their account is deleted or merged away, the longest-serving
  Officer becomes Guild Master. With no Officers the guild is disbanded.
- If the Guild Master has not connected for 60 days, any Officer can claim leadership
  (`POST /api/guilds/:id/claim`). "Connected" is tracked as `guild_members.last_active_at`,
  updated at most once an hour from authenticated socket activity.

## Tag moderation

A tag is accepted only if all of these pass:

1. Format `^[A-Z0-9]{2,5}$` after uppercasing.
2. Not on the reserved list (staff/brand impersonation), for example `FCM`, `MOD`, `MODS`, `ADMIN`,
   `ADMN`, `STAFF`, `DEV`, `DEVS`, `OWNER`, `BETH`, `BGS`, `FO76`, `HELP`, `SYS`, `BOT`, `NEXUS`.
   The list lives in one backend module and staff can extend it at runtime
   (stored in system settings).
3. Not on the short-tag blocklist: a curated list of slurs and profanity that fit in 5 characters,
   matched after a leetspeak fold (`0->O`, `1->I`, `3->E`, `4->A`, `5->S`, `7->T`, `8->B`), both
   exact and as a substring.
4. `findProhibitedPhrase` (the automod prohibited-phrase check parties used) returns nothing for
   the tag or its leetspeak fold.
5. Not used by another live guild and not held by a disbanded guild in the last 30 days.

Staff can force-reset a tag (the guild then has no tag until the GM picks a new one) or a name,
remove members, raise the member cap and disband. Every guild action is written to the audit log.

## Chat

- Each guild has one chat channel. Messages are stored in `guild_messages` and fan out only to
  members (plus the existing privileged moderator-observer copies).
- Guild messages also appear in the General feed for members, exactly as party messages did
  (`shouldShowInMainFeed`, with `source: 'guild'`), and moderators can still mute a guild out of
  their aggregate feed.
- `/c <message>` sends to your guild ("clan"). Without a guild it replies privately
  "You are not in a guild." `/g` stays General.
- Automod, mute checks, rate limits and the 500-character limit apply as they did to party chat.
- Guild messages can be reported (reports must resolve ids in `guild_messages`) and edited by
  their author; staff can delete them.
- Retention follows the normal message retention schedule.

## Names and tags on messages

- The name-decoration pipeline (`attachCosmetics` / `attachCosmeticsToHistory`) adds
  `guildTag` (string) and `guildColor` (hex) to every message from a user who is in a guild that
  has a tag. Fields are omitted when empty, so older clients are unaffected.
- This applies to every live send path and every history path, including guild chat (the old
  live `party:send` broadcast skipped decoration; guild chat must not).
- Tag, color, join, leave, kick and disband changes invalidate the decoration cache and push
  `user:identity_updated` so open clients re-render names.
- Render order everywhere: `[GUILD]` chip in the guild color, then the supporter `[tag]`, then the
  star badge, then the name.
- In-game HUD: the relay adds `gt=` (tag) and `gc=` (color) fields beside the existing `t=`
  supporter-tag field. Not `g=`: that key is already the private command-feedback line in send
  ACKs, and deployed widgets would show the tag as a notice. The HUD draws `[GUILD]` before the
  supporter tag, using the guild color as a solid text color (no styles or effects in-game).
- Discord: the relay posts through the bot with a bold author prefix (there is no webhook), and
  that author segment starts with `[GUILD] ` (`**[General]** **[ABC] ★ Name**: ...`), clamped to
  80 characters. Discord nicknames are not changed and guild chat is not bridged to Discord.
- Public website: tags show on public messages. Guild rosters, chat and settings are never
  exposed in public mode.

## Guild directory and ranking

The Guild page lists guilds with the most activity and the most active members at the top.

A job recomputes activity every 10 minutes into columns on `guilds`:

- `active_members_7d`: distinct members who sent at least one message (guild chat or public chat)
  in the last 7 days.
- `messages_7d`: messages sent by members in the last 7 days (guild chat plus public chat), with
  each member's contribution capped at 50 so one spammer cannot carry a guild.
- `activity_score = active_members_7d * 25 + messages_7d`.

Sort order: `activity_score` desc, then `member_count` desc, then `created_at` asc. The directory
shows name, tag, color, emblem, member count, active members, recruitment mode and description,
with a search box (name or tag) and a filter for recruitment mode. The public website shows the
same directory without join actions.

## Data model (new tables)

All tables follow the existing conventions (`snake_case` plural, uuid ids, `timestamptz`).

- `guilds`: `id`, `name`, `name_normalized` (unique among live guilds), `tag`, `tag_normalized`
  (unique among live guilds, nullable until a tag is chosen), `color_preset_id`, `description`,
  `motd`, `emblem_url`, `recruitment` (`open|apply|invite`), `max_members` (default 50),
  `master_id`, `member_count`, `active_members_7d`, `messages_7d`, `activity_score`,
  `activity_computed_at`, `tag_changed_at`, `tag_change_times`, `last_message_at`, `disbanded_at`, `created_at`,
  `updated_at`.
- `guild_members`: `id`, `guild_id`, `user_id` (unique: one guild per user), `rank`
  (`master|officer|member`), `joined_at`, `last_active_at`.
- `guild_invites`: `id`, `guild_id`, `invitee_id`, `inviter_id`, `status`
  (`pending|accepted|declined|cancelled|expired`), `created_at`, `responded_at`.
- `guild_applications`: `id`, `guild_id`, `applicant_id`, `message` (up to 200 chars), `status`
  (`pending|approved|denied|withdrawn|cancelled|expired`), `reviewed_by_id`, `created_at`,
  `responded_at`.
- `guild_messages`: same shape as `party_messages` with `guild_id`, `source` default `guild`.
- `guild_name_holds`: `name_normalized`, `tag_normalized`, `released_at` (30 days after disband).

Migrations are additive and idempotent (`IF NOT EXISTS`, `DO $$` constraint guards), per
`docs/database/migrations.md`.

## REST API (`/api/guilds`, behind client auth)

Authentication is `requireClientOrWebUser`: the overlay sends `X-Auth-Token` (checked by
`requireClientAuth` exactly as before), and the signed-in website is accepted through its Discord
browser session when that Discord account is linked to a game user (the same server-side mapping
`/auth/ws-ticket` uses for website chat). A website session with no linked game user gets 403
"Link your Discord account in the overlay to use this feature."; no session gets 401.

| Method and path | Who | Purpose |
| --------------- | --- | ------- |
| `GET /api/guilds?q=&recruitment=&cursor=` | any | Ranked directory |
| `GET /api/guilds/me` | any | Caller's guild (or null), rank, pending invites and applications |
| `POST /api/guilds` | eligible user | Create (name, tag, color, description, recruitment) |
| `GET /api/guilds/:id` | any | Public profile; members also get motd |
| `GET /api/guilds/:id/members` | members, staff | Roster with ranks and online flag |
| `PATCH /api/guilds/:id` | GM (motd: Officer+) | Edit fields |
| `POST /api/guilds/:id/join` | any (`open` only) | Join |
| `POST /api/guilds/:id/apply` | any (`apply` only) | Apply |
| `POST /api/guilds/:id/applications/:appId/approve` and `/deny` | Officer+ | Review |
| `DELETE /api/guilds/applications/:appId` | applicant | Withdraw |
| `POST /api/guilds/:id/invite` | Officer+ | Invite a user |
| `POST /api/guilds/invites/:inviteId/accept` and `/decline` | invitee | Respond |
| `POST /api/guilds/:id/leave` | Member, Officer | Leave |
| `POST /api/guilds/:id/kick` | Officer+ | Kick (rank rules above) |
| `POST /api/guilds/:id/promote` and `/demote` | GM | Change rank |
| `POST /api/guilds/:id/transfer` | GM | Make another member GM |
| `POST /api/guilds/:id/claim` | Officer | Claim after 60 days of GM inactivity |
| `DELETE /api/guilds/:id` | GM | Disband |
| `POST /api/guilds/upload-emblem` | GM | Emblem upload |
| `GET /api/guilds/public` | public | Ranked directory for the public site |
| `/api/admin/guilds...` | staff | List, view messages, reset tag/name, remove member, set cap, disband |

Errors use RFC 7807 Problem Details; success wraps in `{ "data": ... }`.

## Socket events

Client to server: `guild:send { content, clientCreatedAt }`, `guild:history { before? }`,
`chat:typing { guildId }`, `chat:edit { source: 'guild', ... }`.

Server to client: `chat:message` with `source: 'guild'` and `channelId` = guild id,
`chat:history`, `chat:edit`, `chat:delete`, `chat:typing`, `guild:invite`, `guild:application`
(to Officers and the GM), `guild:member-update`, `guild:updated` (name, tag, color, motd,
recruitment), `guild:disbanded`, and `user:identity_updated` for tag changes.

## Delivery phases

1. Backend: tables, rules, tag moderation, REST, sockets, `/c`, name decoration, activity job,
   admin tools, party removal and wipe migration, docs and Jest tests.
2. Website and overlay: Guild tab and directory, create and settings, invites and applications,
   roster, guild chat in the General feed, `[GUILD]` chip everywhere, `/c` autocomplete, removal
   of party UI and keybinds, Vitest tests.
3. In-game HUD and Discord: relay `gt=`/`gc=` fields, HUD tag rendering with a Ruffle scenario
   and the full harness, Discord author-prefix tag.
4. Later: Officers-only chat, guild activity log, custom rank names, HUD guild chat tab.

Guilds are always on: there is no feature flag. They ship to dev first, then to production with
the normal dev to prod promotion.
