# ChatOverlay — One Component, Three Surfaces

Desktop-only channel ordering, visibility and startup defaults are documented in
[overlay channel customization](../overlay/subtab-customization-and-bridge-review.md).
These controls are gated by the overlay shell; they do not change website or HUD UI.

**File:** `admin-dashboard/src/features/chat/ChatOverlay.tsx`

This is the single source of truth for the chat UI. It is rendered by all three
surfaces without forking. Any visual or behavioural change made here applies
everywhere simultaneously.

> The old `PublicChatOverlay.tsx` was deleted after it diverged from the main
> component. Never duplicate or fork this file.

## The Three Render Surfaces

### 1. Auth Dashboard — `/chat` route

- Rendered inside `AdminLayout` via React Router v6 (`App.tsx:91`).
- `user` is provided by `useOutletContext<{ user?: AuthUser }>()`.
- Connects to the backend over **WSS** immediately on mount.
- Full read/write: message input, slash commands, moderation controls for
  staff, guild system, settings modal.
- Settings persist to `localStorage` (key `fcm_web_overlay_settings`).

### 2. Public Website — Landing page CHAT tab

- Rendered from `admin-dashboard/src/features/auth/LandingPage.tsx` (imports
  `ChatOverlay` directly, no `user` in outlet context, no Electron shell global).
- `isPublicMode` evaluates to `true` because:
  `const isPublicMode = !user && !getOverlayShell();` (`ChatOverlay.tsx:1087`)
- **Read-only REST polling** at 3-second intervals — no WebSocket is opened
  (`ChatOverlay.tsx:2340`).
- Channel messages fetched from `GET /api/messages/public?channelId=<id>&limit=300`.
- Public messages carry `guildTag` / `guildColor`, so the `[GUILD]` chip renders on the public
  feed too. Guild chat itself is never polled publicly.
- The Guild tab shows a read-only directory from `GET /api/guilds/public` (plain `fetch`, no
  auth). There is no join, apply, roster, chat or settings in public mode.
- All write actions are disabled (see Public Mode Lockdown below).

### 3. Electron Overlay

- Rendered by the Electron renderer process. The shell sets
  `window.__FCM_OVERLAY_SHELL__` (type `OverlayShell`) before React mounts
  (`ChatOverlay.tsx:152–165`).
- `getOverlayShell()` returns the shell object (`ChatOverlay.tsx:166–169`).
- `isPublicMode` is `false` — the overlay authenticates via a provider-linked install-token
  session (Discord or verified Steam UUID → 24h session token in Redis). A fresh install is
  held at a sign-in wall until one of those providers is linked.
- Connects over WSS; `wsGameActive` / `wsOverlayVisible` gate the connection to
  avoid unnecessary traffic when the game is closed or the window is hidden.
- The Electron shell owns window chrome (drag, resize, minimize, close); the
  component's own gear icon routes to `overlayShell.onSettings()` when the shell
  is present, bypassing the built-in settings modal in favour of the shell's
  full settings panel.
- Background / text opacity are driven by CSS custom properties
  `--fcm-chrome-bg-alpha` and `--fcm-text-opacity` set by the shell; the
  component reads them via `MutationObserver` (`ChatOverlay.tsx:1135–1149`).
- Avatar and media URLs are prefixed with `overlayShell.relayBase` because the
  renderer origin differs from the backend origin (`ChatOverlay.tsx:182–213`).
- **Footer version + `[DEV]` indicator.** In the overlay the footer shows the
  **actual running app version** (from the shell bridge `getInfo().appVersion`,
  e.g. `1.3.91-dev`) rather than the latest-published `liveVersion` from
  `GET /api/version` — so a dev/QA build is never mislabelled with the relay's
  newest release. It appends `[DEV]` whenever the build is pointed at a non-prod
  relay, decided by the pure `isProdRelayHost(host)` helper against
  `getInfo().relayHost` (prod = `falloutchatmod.com` / `www.`). On the website
  (no shell) the footer keeps `liveVersion` and only shows `[DEV]` on
  `localhost`. See `isProdRelayHost` in [Key exported helpers](#key-exported-helpers).

## Surface Detection — How the Component Branches

```ts
// ChatOverlay.tsx:1087
const isPublicMode = !user && !getOverlayShell();

// ChatOverlay.tsx:1151
const overlayShell = getOverlayShell();
```

| Condition | Surface |
|-----------|---------|
| `user` truthy, `overlayShell` null | Auth dashboard |
| `user` falsy, `overlayShell` null | Public website (isPublicMode = true) |
| `user` falsy, `overlayShell` non-null | Electron overlay |

Everything shared (tab bar, message rendering, input box, scanlines, fonts,
spacing) is always rendered. The component only branches on `overlayShell`
(window chrome, settings routing, CSS-var opacity) and `isPublicMode` (lockdown
rules, data source, input visibility).

### Custom Discord emojis

Message content supports Discord custom-emoji tokens (`<:name:id>` and
`<a:name:id>`). On the website and Electron overlay, the renderer first loads
the asset from `cdn.discordapp.com`, retries `media.discordapp.net` if that
edge fails, and finally shows the readable `:name:` label instead of a broken
image icon. Animated tokens keep Discord's animated WebP form on both hosts.

The message tokenizer must preserve both asset URLs through to the renderer;
regression tests exercise static/animated tokens and image-error fallback in the
actual chat feed. Unicode picker cells (including Recent) use a dedicated color
emoji font stack instead of the selected decorative chat font. Picker labels and
the chat font remain unchanged. Unicode coverage still depends on installed OS
emoji fonts; font-stack tests do not prove every glyph renders on every OS.

The Electron `test:interaction` suite also exercises custom image success,
primary-host failure, both-host failure, picker insertion into an existing draft,
and sending through an isolated relay. Image responses are controlled fixtures,
not a Discord CDN availability test. Linux Electron UI verification passed on
2026-09-18; the picker screenshot showed colored glyphs in the visible grid.
The isolated native Windows packaged interaction run also passed picker/insertion,
custom-image fallback and send checks on 2026-09-18.

## Desktop Server moderation and unread indicators

The desktop overlay explicitly opts staff (owner/admin/moderator) into the
read-only `server:moderation:*` stream. The combined General view merges canonical
message IDs from ordinary membership and moderation without reposting messages.
Desktop chat initially constructs only the latest 100 filtered message rows.
Scrolling upward reveals cached rows in pages of 100 before the existing remote
history request runs. This is progressive rendering, not history deletion or a
permanent 100-row maximum: reading older pages grows the rendered range. A stable
message-ID boundary retains the reader's range across new arrivals; prepending a
cached page preserves the viewport by its scroll-height delta. Returning to latest
or switching conversations resets the render window. Explicit mention navigation
can reveal retained history so older mentions remain reachable. Filtering, unread
tracking and moderation continue to use the full retained message collection.
Website/public rendering and native HUD protocols are unchanged.

The channel sub-tab is labeled **Server** for everyone, including staff.
In message labels, staff see `[Your server]` for their backend-confirmed room and `[Server · N]` for
other rooms, using backend-assigned temporary numeric display IDs. Regular users
still see `[Server]` and receive no cross-room stream. Website/public views do not
opt in. HUD labels follow the same own-room role rule, but cross-room visibility
and muting are desktop-only; HUD authentication and membership are unchanged.

Right-click a Server message tag or the current Server sub-tab to mute that room
in the combined feed. Channel layout settings restore muted rooms. Mutes and their
numeric labels are bounded and stored locally per account/backend environment;
canonical IDs, not display numbers, identify the muted room. Muting does not leave
the room, delete messages, or grant/revoke backend authority.
While staff moderation is authorized, the overlay checks saved mutes every 30
seconds. Backend-confirmed expired rooms disappear from the Unmute list and local
preferences. Expiry follows the existing room activity index: one hour without a
Server message or authorized split-history copy. Roster membership keepalives do not refresh
the moderator index, so a quiet room can lose its saved mute/temporary label while membership
itself remains valid. Missing history,
disconnects, failed checks and authorization loss never imply expiry. Older
backends without the additive expiry control retain mutes until upgraded.

History automatically loads into General in sequential pages of up to ten rooms
(50 retained messages per room), paced 5.5 seconds apart to respect the existing
rate limit. Pages merge by message ID into a rolling 500-message history buffer;
another 500 recent live moderation messages are retained separately. Every indexed
room is traversed, but this is a bounded recent feed, not an unlimited archive.
There are no separate paging or refresh buttons. The normal header-menu **Refresh**
remounts chat and restarts Server history along with ordinary history. An unavailable
stream displays a small status directing staff to that same Refresh action.
Disconnect, revocation and unmount cancel pending page requests; repeated or
regressing lexical cursors cannot create a request loop.
Privileged buffers clear on denial, account/role change and connection replacement.
See the protocol document for authorization checks, rate bounds and the existing
Discord-to-backend role-sync delay; this does not guarantee immediate Discord-role
revocation or tamper-proof game membership.

Desktop channel tabs show a 6px theme-primary dot, 3px left of the label, for live
messages in channels other than the selected sub-tab. Selecting a sub-tab by click,
cycling keybind or other navigation clears its dot. The selected channel never
badges, even while the overlay is hidden or collapsed. General's combined feed
does not clear other channels' dots. Repeated/history/self messages do not badge.
Appearance → Channel layout → **Show unread channel dots** defaults on; turning it
off clears existing dots and ignores unread arrivals until enabled again. Reduced-motion preferences
disable the opacity pulse. Existing mention badges and Guild/PM controls remain.

Regression coverage: `serverModeration.test.ts`, `overlayStability.test.tsx`, backend
authorization/connection/wiring/Redis suites, and the isolated Electron interaction
runner (labels, mute/unmute, unread pulse/clear/reduced motion). Renderer-only own
room fixtures are explicitly injected after the native confirmation boundary;
they do not bypass or establish provider-export authorization in the live app.
See [candidate verification and security limits](../testing/server-moderation-overlay.md).

## Public Mode Lockdown Rules

Server enforcement is primary; these client-side checks are a backstop.

| Action | Behaviour in public mode |
|--------|--------------------------|
| Message input | Hidden entirely — no `<input>` rendered (`ChatOverlay.tsx:4067`) |
| Send message | Never called |
| Slash commands | Not available |
| Username context menu | Shows Copy items only; no moderation/account actions |
| Guild tab (GUILD) | Read-only directory from `GET /api/guilds/public` (plain `fetch`); no Join/Apply/Create, no pending invites, no roster, chat or settings. `GET /api/guilds/me` and every other authed guild endpoint are never called. |
| PM tab | Hidden entirely — no inbox, no PM conversation view, no `Message` context-menu item |
| Guild chips | `[GUILD]` chips render from the public message payload's `guildTag` / `guildColor` |
| Combined feed guild inclusion | None — `shouldShowInMainFeed` never admits `source: 'guild'` in public mode |
| WebSocket | Never opened — `isPublicMode` is folded into the connect gate (`deriveWsShouldConnect`), so public mode can never open the authed socket and a **session expiry** (`user` → null flips `isPublicMode` true) immediately tears down an already-open socket via the gate rather than leaving it open. Pure helper unit-tested in `wsGate.test.ts`. |
| Authenticated REST endpoints | Never called |
| Tag click navigation | `target = isPublicMode ? null : ...` — tags are not clickable (`ChatOverlay.tsx:4904`) |

## Pip-Boy Two-Row Tab Bar

The tab bar has two rows, both rendered inside the overlay header:

**Row 1 — Main channels** (e.g. "FALLOUT 76", "GENERAL"): one tab per top-level
channel (`parentId === null`). Clicking a main tab shows the combined feed for
that main channel plus all its sub-channels.

**Row 2 — Sub-channels + special views**: sub-channel tabs (`children` of the
active main) or the Guild sub-tab row (`data-fcm-subtab-row="guild"`). Members see
**chat** (`[TAG] Name`), **roster**, **settings** and **directory**; everyone else sees
only **directory** (`guildSubTabs` / `resolveGuildView` in `guilds/guildHelpers.ts`). The
**PM tab renders no sub-tab row** (inbox is the default view; return-to-inbox lives in the
open-conversation header).

The constant `GUILD_MAIN_ID = '__guild__'` (`guilds/guildHelpers.ts`) is used as the
`activeMainId` sentinel when the GUILD main tab is selected (it replaced `PARTY_MAIN_ID`).
`PM_MAIN_ID = '__pm__'` is the matching sentinel for private messages.

## Private messages

The shared `ChatOverlay.tsx` owns PM UI too — there is no separate DM panel or
forked component.

- **Top-level tab:** `PM` sits beside `FALLOUT 76` and `GUILD`.
- **Second row:** PM renders **no sub-tab row** at all (the old single `INBOX` sub-tab was removed as redundant). The inbox is the default view; per-user PM tabs are never added.
- **Inbox view:** search box (`Type to search...`), text-only conversation rows, no avatars, ordered by most-recent `lastMessageAt`, unread badge per row, and a sender-prefixed preview (`You: <message>` when the current user sent the latest PM, otherwise `<OtherUserDisplayName>: <message>`). Inbox filtering matches the participant name, raw preview text, and the sender-prefixed preview text. Typing at least two characters also searches eligible users through `GET /api/block/search`; selecting a result clears the search and sends `pm:open` with the returned database user UUID.
- **Conversation view:** a `< BACK TO INBOX` row, then the other participant's display name as the header, followed by the normal shared message renderer plus the normal 255-character composer/counter.
- **Composer routing:** when `activeMainId === PM_MAIN_ID` and `pmView !== 'inbox'`, Enter sends `pm:send` only. PM content never reuses `chat:send` or `guild:send`.
- **Context menu:** authenticated message rows add a `Message` item near the top. Selecting it switches to PM and sends `pm:open` for the sender's database user UUID; it is hidden for self, missing `userId`, bots/system rows, and public mode. If the socket is still connecting, the action reports that state instead of silently doing nothing.
- **Self-edit:** authenticated users get an `Edit message` item when right-clicking their own persisted channel, guild, or PM message. The composer is prefilled, `Enter` sends `chat:edit`, and a successful update shows an `(edited)` marker. The server re-checks ownership, participation, deletion state, length, mute/rate policy, and AutoMod; bot/system/server-feed messages and public mode never expose the action. Public channel edits mirror the bot-authored Discord copy when one exists, while human edits made in Discord arrive through the same `chat:edit` patch and update the overlay in real time.
- **HUD auto-events:** right-click a player's chat message to mute or unmute their automatic HUD
  event announcements as a moderator, admin, or owner. Admins and owners can also mute or unmute
  automatic announcements for everyone from the same menu. The menu loads the current state from
  the relay and the desktop uses its signed-in session. Players can still chat and use manual event commands.
- **WebSocket state:** the overlay requests `pm:list` when the authenticated user opens the `PM` tab (and rehydrates it after a reconnect while that tab is active), not during ordinary overlay startup; opening a conversation requests `pm:history`; incoming `pm:message` frames update the inbox summary and active thread in place; active-thread receives trigger `pm:read`. A background `pm:list` failure is kept out of the startup action-toast stream; the PM tab shows an inline temporary-unavailable message with a `RETRY` action so transient hydration failures do not interrupt ordinary overlay activation.
- **Isolation:** The server-feed and server-roster views require an active channel tab; a remembered Server sub-tab must not render over PM or Guild views. Public channel history and live @mentions stay in their original channels and never create PM conversations. PM messages live only in `privateMessages` state. They never merge into the shared `messages` array, so they cannot leak into the combined feed, sub-channel views, guild chat, or public-mode REST polling.

### Message-line wrapping

Each rendered message keeps its channel tag, timestamp, supporter/moderation badges, name, and
body in one inline formatting context. The identity prefix is a non-wrapping inline-flex run,
while the body remains inline; long body text therefore wraps from the message row's left edge
instead of starting every continuation line at a flex-sibling offset to the right. The shared
`data-fcm-message-line` and `data-fcm-message-body` markers are covered by the chat identity
alignment test.

## Guilds

The Guild tab replaced the Party tab (spec: [docs/product/guilds.md](../product/guilds.md)).
All guild UI lives in `admin-dashboard/src/features/chat/guilds/` and renders inside the one
`ChatOverlay` (never forked); `GuildErrorBoundary` contains any guild render error.

| File | Role |
|------|------|
| `guildTypes.ts` | Client shapes for `/api/guilds` responses (`GuildSummary`, `GuildDetail`, `GuildMember`, `GuildMe`, invites, applications, `GuildInviteCandidate`), matching the backend serializers: the server is the contract. |
| `guildHelpers.ts` | Pure rules: tag input (`normalizeGuildTagInput`, `validateGuildTag`), rank permissions, roster actions/sort, directory filter and row action, `/c` parsing, name-row order, payload normalizers, frames (`guildSendFrame`, `guildHistoryFrame`), feed inclusion, settings migration. |
| `guildAvailability.ts` | `loadGuildMe` / `loadGuildDirectory`: only an explicit 404 hides the Guild tab; other failures retry every 30 s. Replaces `partyAvailability.ts`. |
| `guildColors.ts` | `GUILD_COLOR_PRESETS`, a mirror of the backend `FREE_COLORS`; `guildColors.test.ts` fails on drift. |
| `GuildChip.tsx` | `[TAG]` chip (`.fcm-guild-tag`) in the guild color. |
| `GuildPanel.tsx` | Directory (search, recruitment filter, Join / Apply with optional 200-char message / INVITE ONLY / FULL, Create Guild dialog, pending invites and applications), roster, settings, MOTD banner, tag input. |

**Directory.** `GET /api/guilds?q=&recruitment=` in server order (activity ranking is the
server's). Rows show emblem, `[TAG]` chip, name, member count / cap, members active in 7 days,
recruitment mode and description. Search and the recruitment filter also apply locally while
the debounced request is in flight, without reordering.

**Contract.** The normalizers read the backend shape directly: a guild's `color` is the preset
id and `colorHex` its hex (create and PATCH send `color`); invites carry `id` (`inviteId` on the
live frame) and `guildColorHex`; roster rows use `displayName`. There is no `masterId`; the
caller's own rank comes from `/me`. `backend/tests/guildEndToEndReal.test.js` exercises this
contract against real PostgreSQL, Redis and sockets.

**Membership.** `GET /api/guilds/me` returns `{ guild, rank, joinedAt, pendingApplicationCount,
invites, applications }` and drives the tab, permissions and the pending badge.
`pendingApplicationCount` is the Roster sub-tab badge for Officers and the Guild Master. Pending invites (accept / decline via
`POST /api/guilds/invites/:id/accept|decline`) and the user's own applications (withdraw via
`DELETE /api/guilds/applications/:id`) list above the directory. A live `guild:invite` frame shows
a non-focus-stealing accept/decline toast.

**Guild chat.** The chat sub-tab sends `guild:send { content, clientCreatedAt }` and loads
history with `guild:history { before? }` (re-requested after reconnect). Messages arrive as
`chat:message` with `source: 'guild'` and `channelId` = guild id. The message of the day renders
as a banner above guild chat. Guild sends are never queued in the outbox.

**Roster** (`GET /api/guilds/:id/members`). Ranks (Guild Master / Officer / Member), online dots,
and per-row actions from `guildMemberActions`: the GM can promote, demote, transfer (confirmed) and
kick; Officers kick Members only. Officers and the GM review applications
(`GET /api/guilds/:id/applications`, approve / deny) and invite players (name search through
`GET /api/guilds/:id/invite-search?q=`, which returns `{ users }` with `inGuild`; players already
in a guild show "IN A GUILD" instead of INVITE; then `POST /api/guilds/:id/invite`). Member actions POST `{ userId }` to
`/api/guilds/:id/{promote,demote,transfer,kick}`.

**Settings.** Officers edit the MOTD. The GM edits name, tag, color (free presets), description,
emblem (`POST /api/guilds/upload-emblem`, multipart field `image`), recruitment and member cap
(clamped 2-50), sending only changed fields in `PATCH /api/guilds/:id`. The tag can change 3 times in
any rolling 30 days: the panel shows how many changes are left, and once none are left the tag
field is disabled until `nextTagChangeAt`. The server also sends `tagChangedAt` as the change that
holds the lock (null while changes remain), so overlay 1.4.5 and older, which lock for 30 days after
`tagChangedAt`, show the same lock. Officers and Members can leave; the GM cannot leave and instead
transfers leadership or disbands (`DELETE /api/guilds/:id`). Officers also get a confirmed
**CLAIM LEADERSHIP** button (`POST /api/guilds/:id/claim`); the server refuses it with
`master_active` until the Guild Master has been inactive 60 days. While any guild dialog is open,
`onModalOpenChange` holds idle collapse.

**Tag input.** 2-5 characters, auto-uppercased, `A-Z0-9` only, validated live. Server rejection
codes (the problem `code` field) map to readable reasons in `guildErrorMessage` (`tag_format`,
`tag_reserved`, `tag_blocked`, `tag_prohibited`, `tag_taken`, `tag_held`, `tag_cooldown`, plus
name and membership codes); any other problem, including `not_eligible`, shows its `detail`
verbatim.

**`[GUILD]` chip.** Message rows render the guild chip, then the supporter `[tag]`, then the
star, then the name (`composeNameRow` documents the order). `guildTag` / `guildColor` come from
message payloads, history rows and `user:identity_updated`, which re-renders history already on
screen. The profile page header (`GET /api/users/:id/profile` `guildTag` / `guildColor`) and PM
inbox rows (`pm:list` `otherGuildTag` / `otherGuildColor`, kept across live `pm:message` updates)
render the same chip. The Server roster has no chip: bridge roster names carry no account
identity, and `/api/presence/same-server` is not mounted. Only `#RRGGBB` colors are accepted
(`safeGuildHex`).

**Live frames.** `guild:application` refreshes the review list; `guild:member-update` (a delta
without the roster) refetches the roster; `guild:invite` is normalized like a `/me` invite; `guild:updated` refreshes membership and the
directory; `guild:disbanded` clears that guild's cached data and chat.

**`/c <message>`** sends to the caller's guild through `guild:send`. It is in autocomplete and
tints the input with the guild color. Without a guild the client shows "You are not in a guild."
`/recent`, `/rp` and `/p1`-`/p3` were removed. `/g` stays General.

**`/guild <verb>`** is the shared guild command set (the same verbs as the HUD and Discord;
`resolveGuildTextCommand` in `guilds/guildHelpers.ts`). `roster`/`members`, `settings`/`info` and
`directory`/`list`/`find <text>`/`search <text>` open that Guild view locally (search text fills
the directory search). For a moderator, `mute <TAG>` and `unmute <TAG>` also update the local
`mutedGuildIds` list (guild found by tag, then exact name, among the known guilds). Every other
verb, and the mute verbs, go to the server, which answers privately: through `guild:send` while
guild chat is open, otherwise as a `chat:send` on the current Fallout 76 channel (General when
the current tab is not a chat room). `.guild` is accepted as an alias and always sent as
`/guild` (`slashGuildText`), because the server only runs text starting with `/` as a command.
The autocomplete lists `/guild`, `/guild roster`,
`/guild find`, `/guild join` and `/guild mute`.

**Channel cycle.** `channel:next` / `channel:prev` (Page Down / Page Up) walk one cycle built by
`navigationSlots` (`channelNavigation.ts`): the visible Fallout 76 sub-channels, then each Guild
view from `guildSubTabs` (chat, roster, settings, directory; the directory alone without a guild
or in public mode), then PM (not in public mode), wrapping both ways. This is the same order as
the HUD widget's Page Up/Down.

## Guild moderation visibility

Privileged users (role `owner`, `admin`, or `moderator`) see every guild's messages **inline** in the main feed — the website **Feed** tab and the overlay **General** channel (both are `isMainFeedView`).

- **Gate:** active only when `isMod && !isPublicMode` — inert in public mode and for regular users.
- **Mechanism:** the `visibleMessages` main-feed branch calls the pure helper `shouldShowInMainFeed` (`guilds/guildHelpers.ts`, re-exported from `ChatOverlay.tsx`). Members see their own guild's messages (`source === 'guild'`, `channelId === myGuildId`); privileged viewers also see foreign guild messages (observer copies from the server).
- **Scope is General/Feed only:** observed guild messages never surface in sub-channel views or another guild's chat view.
- **Rendering:** guild messages carry a `[GuildName]` channel tag in the guild color (`channelTag`).
- **Server-enforced visibility:** the backend decides which `chat:message` frames reach the client. The client filter is defence-in-depth only.
- **Per-moderator mute:** privileged viewers can choose **Mute in General** from a guild message's context menu, use the settings modal's **GUILD FEED** section, or type `/guild mute <TAG>` / `/guild unmute <TAG>`. Muted IDs live in `fcm_web_overlay_settings.mutedGuildIds` on that device only; the typed command is also sent so the server-side HUD list (`guild:observer-mutes:<userId>`) matches. Muting removes the guild from the aggregate feed and mention notifications but never blocks delivery, and a muted guild (including the moderator's own) still shows on its Guild tab.

### Key exported helpers

| Export | Signature | Purpose |
|--------|-----------|---------|
| `isPrivilegedRole` | `(role: string) => boolean` | Returns true for owner/admin/moderator. Single source of truth, backed by `MOD_ROLES`. |
| `isGuildMutedForModerator` | `(m, ctx) => boolean` | Pure gate shared by aggregate-feed rendering and live mention notifications. Only authenticated privileged viewers can mute guild-source messages. |
| `shouldShowInMainFeed` | `(m, ctx) => boolean` | Pure: determines whether a message belongs in the main feed. Handles feedParent, child ids, the caller's guild, moderator mutes and mod-observer inclusion. Testable without React. |
| `formatMessageTimestamp` | `(value, format, opts?) => string` | Pure: formats a message's UTC timestamp in the VIEWER's local time. `format` is `'12h'`/`'24h'`; `opts.timeZone`/`opts.locale` exist for tests only. Returns `''` for missing/unparseable input. |
| `isProdRelayHost` | `(host) => boolean` | Pure: true only for the prod relay host (`falloutchatmod.com`/`www.`), case-insensitive, port-ignored. Drives the footer `[DEV]` indicator so a build on any non-prod relay self-identifies. |

## Combined Feed

Clicking a **main tab** activates `isMainFeedView = true`. The visible message
set includes:

- Messages whose `channelId === feedParent.id` (the main channel itself)
- Messages in any child sub-channel of that main
- Messages from the caller's guild (auth mode only; never in public mode)
- **Privileged users only (auth mode):** all guild messages (`source === 'guild'`), including foreign guilds. See [Guild moderation visibility](#guild-moderation-visibility).
- **Moderator guild mutes:** any guild ID in `settings.mutedGuildIds` is excluded for privileged viewers before own-guild or foreign-guild inclusion is applied. This does not affect regular users or public mode.

Each message in the combined feed is prefixed with a coloured `[TagName]` label:

| Message source | Tag name | Tag colour |
|---------------|----------|-----------|
| Discord-relayed | `Discord` | `#B57AFF` (purple) |
| Server (dormant) | `Server` | `#FFB000` (amber) |
| Guild | Guild's `name` | Guild's `color` (free preset hex) |
| Sub-channel (Trading) | `Trade` | Channel's `color` field |
| Any other sub-channel | Channel's `name` | Channel's `color` field |

The `Trading` → `Trade` abbreviation is hardcoded at `ChatOverlay.tsx:4868`.

Clicking a main tab shows the sub-channel in isolation (no combined-feed tag prefix).

## Display Name Priority

`ChatOverlay.tsx:1317–1322` (mention detection names) and the WS
`display:name-update` frame (`ChatOverlay.tsx:2653–2660`) show the resolution order:

1. `users.username` if set and not the default value `'Wanderer'`
2. `users.discord_username`
3. Raw username from the message frame

The component also maintains a live `knownDisplayNames` ref (Map of userId →
displayName) updated from `display:name-update` WS frames. On arrival, all
in-memory messages from that user are patched in place to stay current without a
refetch.

No `#XXXX` discriminator is ever appended.

## Message History

- In-memory cap: `MESSAGE_CAP = 2000` messages (`ChatOverlay.tsx:768`).
- Initial history batch: `HISTORY_PAGE = 300` per channel (`ChatOverlay.tsx:764`).
- History is requested for every sub-channel via `chat:history` WS frames
  on first connect (or when channels arrive before the WS opens).
- On WS **reconnect** (e.g. hide→show overlay visibility flip), channels tracked
  in `historyLoadedChsRef` are skipped — their existing messages are preserved in
  state and no visible "reload" flash occurs. Channels with no existing data and
  the active channel request history. The reconnect path logs `[ws-gate] reconnect — silent (N channels
  already loaded, state preserved)` to distinguish it from a genuine first-load.
  The exact set of channels re-requested is computed by the pure
  `reconnectHistoryChannelIds({ activeChannelId, alreadyLoaded, knownChannelIds })`
  helper (unit-tested in `wsGate.test.ts`).
- **Blank-after-show guard:** `reconnectHistoryChannelIds` ALWAYS includes the
  currently-active channel in the re-request set, even on a silent reconnect where
  it is already loaded. This fixes the in-game "blank chat after auto-hide" bug:
  when the socket flaps (the reconnect storm seen during gameplay), the `onopen`
  history burst can be cut off by the socket closing before the response arrives,
  leaving the visible pane blank until a stray live frame lands. Re-requesting the
  one active channel refills it; if its messages are already present the response
  is identical (no visible flash).
- **Visibility reconnect kick:** when the overlay becomes visible again
  (`onVisibility(true)`, e.g. the user pressed Insert after auto-hide) and the
  socket is disconnected and no ticket/connection attempt is in flight, the visibility handler bumps
  `wsReconnectTick` to force an immediate fresh connect instead of waiting out a
  long backoff or the 15 s watchdog. Logged as `[ws-gate] visible — forcing
  reconnect (was disconnected)`.
- On a **silent reconnect** (`alreadyLoaded.size > 0`), a transient dismissible
  notice is displayed in the message area: "Reconnected — you may have missed messages
  while offline." It auto-clears after 8 s. Only shown in auth mode (never in
  `isPublicMode`).
- Only the current socket can apply open/close/message callbacks; superseded
  callbacks cannot clear connection state, overwrite rows or start another retry.
  Channel metadata refresh requests only history not already loaded/requested.
- Lazy load (scroll to top) fetches older pages until a matching nonempty batch is
  smaller than `HISTORY_PAGE`. Legacy history replies lack request IDs, so only
  rows for the requested channel at/before its captured oldest timestamp consume
  the pagination lock. Unrelated recovery/guild replies use the normal merge path.
  Ambiguous empty replies leave the lock to expire after five seconds instead of
  falsely marking a channel complete. Disconnect/tab changes invalidate pending
  scroll restoration; reconnect preserves cached-channel pagination baselines.
- Wheel, scrollbar/touch, list navigation keys and explicit mention navigation
  establish reading intent and cancel deferred bottom-pin callbacks and initial
  pinning. Browser layout-generated scroll events do not disable bottom-follow.
  Event-driven resize/content/load observation coalesces repairs into one frame;
  teardown removes listeners, disconnects observers and cancels queued work. Recovery
  merges retain the reader's message anchor, draft and selected conversation.

## Fonts and live settings

`overlayFonts.ts` defines `fontId` choices (`theme`, `system`, `arial`, `verdana`,
`mono`) and fallback stacks. Missing/invalid preferences retain the theme font.
The web Settings modal and Electron Appearance panel expose the same choice and
sample text. Explicit fonts override theme typography and derive spacing/scale
from the selected family; Electron continues to use its single CSS zoom layer.

The shell mirrors settings, then emits `fcm-overlay-settings-changed` so the
shared component updates in place. Same-account authenticated status updates also
apply in place: omitted fields are unchanged; explicit role revocation/unlink is
authoritative. A different nonempty user ID clears the query cache and remembered
selection and remounts chat. The provider-login wall clears the previous account.

## Message Timestamps (optional, off by default)

Per-message timestamps are an **opt-in** appearance setting. Two
`WebOverlaySettings` fields drive them (persisted in `fcm_web_overlay_settings`):

| Field | Default | Meaning |
|-------|---------|---------|
| `showTimestamps` | `false` | Master toggle. When off, nothing renders. |
| `timestampFormat` | `'12h'` | `'12h'` ("3:07 PM") or `'24h'` ("15:07"). Only relevant when `showTimestamps` is on. |

**No per-user timezone is captured or broadcast.** Every message already carries a
UTC `createdAt`/`timestamp` (an ISO-8601 project convention). The renderer passes
it through `formatMessageTimestamp(msg.timestamp, settings.timestampFormat)`, which
uses `Date` + `toLocaleTimeString` **with no explicit `timeZone`** — so it renders
in each viewer's own local zone. The same instant therefore shows as the correct
local time for every reader, with zero extra wire data.

- **Placement:** rendered immediately to the right of the channel tag (before the
  username), dimmed (`0.45 × textAlpha`) with `tabular-nums`.
- **Both settings UIs expose it:** the component's built-in modal (website /
  dashboard) and the Electron shell's Appearance panel (`shell.ts`, mirrored into
  `WEB_SETTINGS_KEY` as `showTimestamps` / `timestampFormat`). The 12h/24h picker
  only appears while the toggle is on.

## Moderator Guild Feed Mutes

`WebOverlaySettings.mutedGuildIds` is a list of guild IDs that an authenticated
owner/admin/moderator does not want to see in the aggregate General/Feed view.
It defaults to `[]`, is persisted alongside the other local overlay settings, and
is mirrored through the Electron shell so shell-setting changes cannot erase it.
The preference is intentionally client-side: it does not alter server delivery,
guild membership, or moderation visibility for anyone else.
The Guild Feed section in the settings modal and the message context menu
provide the same mute/unmute action.

**Migration.** The retired `mutedPartyIds` is dropped on load: `loadSettings` runs
`migrateLegacyPartySettings` (website) and the shell runs `migrateGuildShellSettings`
(overlay). Party ids do not map to guilds, so nothing is carried over. Both migrations are
idempotent and run on every load.

## Reconnect / Auth-Terminal Behavior

### Ticket-fetch retry backoff

`/auth/ws-ticket` retries use the same `backoffDelay(attempt)` full-jitter
exponential backoff (capped at 16 s) as the WS `onclose` path — not a flat
3000 ms delay. This prevents thundering-herd storms when many clients reconnect
after a backend restart.

### Terminal auth state

The component tracks consecutive 401/403 responses from `/auth/ws-ticket` in a
per-effect counter (`consecutiveAuthFailures`). After 3 consecutive auth failures,
the retry loop stops and the component enters **terminal auth state**
(`authTerminalState = true`). An amber banner is shown in the message area:
"Authentication expired — please refresh or sign in again."

- Non-auth failures (network errors, 5xx) reset the consecutive-auth counter and
  keep retrying with backoff — they do not count toward the threshold.
- A successful ticket fetch resets both the counter and the terminal state.
- Any manual reconnect trigger (gate change, `wsReconnectTick` bump) resets the
  terminal state and starts a fresh connect sequence.

All authenticated Discord guild members may obtain a ticket. Staff tickets enter
the privileged admin-observer handler; regular-member `web` tickets enter the same
permission-checked client handler as the desktop overlay, including guild/private
chat, block, ban, mute, and frame-level authorization enforcement.

Pure helpers exported for testing:
- `nextTicketRetryDelay(attempt, rand?)` — same formula as `backoffDelay`; delegates to it.
- `isAuthTerminal(consecutiveAuthFailures)` — returns true at ≥ 3.

## Dedup Ring

Client-side message-ID dedup ring cap: **1000 entries** (raised from 200). UUID strings,
negligible memory (~50–80 KB). The larger cap prevents a >200-message burst on
dual-socket reconnect from evicting an id and allowing a duplicate render.
(`seenMessageIdsRef` / `seenMessageIdQueueRef`, `ChatOverlay.tsx`)

## @Mention System

### Notification keywords (issue #422)

Beyond `@mentions` of the viewer's own names, users can list arbitrary **notify keywords**
(`WebOverlaySettings.notifyKeywords`, edited via the overlay shell's "Notify keywords" chip
field). A message containing one is treated exactly like an `@mention` of the viewer — same
highlight, same unread badge, same jump-to-mention, same pop-the-overlay-from-tray. No separate
pipeline.

The matching lives in two exported helpers in `ChatOverlay.tsx`:

| Helper | Purpose |
| --- | --- |
| `contentMentionsName(content, name)` | Existing. Hard-codes an `@` prefix, so it can never match a bare word. |
| `contentMatchesKeyword(content, keyword)` | New. Bare words, case-insensitive. |
| `messageTriggersNotify(content, myNames, keywords)` | Combines both — this is what the feed and the live WS path call. |

`contentMatchesKeyword` requires a **leading** word boundary but allows trailing word characters.
That asymmetry is deliberate: `"ore"` must not fire on `"before"`, but a watch on `"nuke"` should
still catch `"nukes"` / `"nuked"`. Keywords shorter than 2 characters are ignored as too noisy.

The viewer's own `@mentions` always trigger regardless of the keyword list — the feature can never
switch mention notifications off.

### Notification sound (issue #437)

An optional audible ping fires from the same trigger as the highlight — the live-WS branch that
already dispatches `fcm-mention-appear`, so it is gated to live messages that are not your own
(history never pings).

| Setting | Default | Notes |
| --- | --- | --- |
| `notifySoundEnabled` | **false** | Opt-in. An unsolicited sound from a game overlay is a bad first impression, and the mirror reads a *missing* key as off so existing installs stay silent after an update. |
| `notifySoundVolume` | `0.5` | 0..1, applied to the `HTMLAudioElement`. |

**Rate-limited** by the pure `shouldPlayNotifySound(now, lastPlayed, minGap)` — `NOTIFY_SOUND_MIN_GAP_MS`
is 3000. A busy Trading channel with a common keyword can trigger many times a second; without a
floor the overlay machine-guns the ping, which is worse than no sound. A 50-message burst collapses
to exactly one ping (unit-tested).

The asset lives at `src/features/chat/assets/notify.wav` and is imported as a **module asset**, so
Vite fingerprints it into `dist` for the website *and* `dist-renderer` for the Electron build. That
deliberately avoids an `electron-builder` `files` entry — `dist-renderer` is already listed, so the
v1.3.82 class of "asset missing from the package" failure cannot happen here.

`play()` rejection is swallowed: browsers block autoplay before a user gesture, which is expected on
the website and harmless.

> **In-game HUD widget** still has no highlight concept — tracked separately in #438.

### Unread badges

`unreadMentions: Record<channelId, number>` is incremented in the WS `chat:message`
handler only when a live message mentions the current user AND the mentioning channel
is **not** currently in view (`viewCtxRef.current`). Per-tab badge counts are the
sum of the channel and all its sub-channels. Badges are clickable and call
`jumpToMainMention` / `jumpToSubMention`.

Dismissed mention IDs are persisted in `localStorage` (key `fcm-dismissed-mentions`)
so they do not re-appear across reloads.

### Central "Jump to mention" button

The central in-flow button (between the message list and the input) is shown
**only for cross-channel mentions** — i.e., an undismissed `@mention` that arrived
in a channel the user is NOT currently viewing. It is **never** shown for a mention
in the active channel (the user can already see those messages by scrolling).

| Condition | Button shown? |
|-----------|--------------|
| Undismissed @mention in active channel | No |
| Undismissed @mention in any other channel | Yes |

Clicking the button calls `jumpToMainMention` targeting `crossChannelJumpTarget`
(the main channel carrying the most cross-channel unread mentions). This switches
`activeMainId` / `activeSubId` to that channel, sets `pendingJumpRef`, and a
post-render `useEffect` fires `jumpToMention()` to scroll to the mentioning message.

Implementation state variables:
- `hasCrossChannelMention` — `useMemo` over `unreadMentions` filtered to non-active channels
- `crossChannelJumpTarget` — `useMemo` finding the main channel with the highest non-active unread count

### Auto-appear on @mention (Electron only)

The auto-appear trigger fires for **every** @mention of the current user —
**both** active-channel and cross-channel mentions. Rationale: when the overlay is
collapsed or hidden, the user cannot see even the active channel, so a mention there
must still pop the overlay out. (This is distinct from the jump button, which stays
cross-channel-only.)

When any @mention of the user arrives, the WS handler dispatches
`window.dispatchEvent(new CustomEvent('fcm-mention-appear', { detail: { chId } }))`
for every `mentionsMe` message (regardless of `inView`). The `unreadMentions` badge
and jump-button logic remain gated on `!inView` separately.

`shell.ts` listens for this event and:
1. Calls `markActivity()` — un-collapses the overlay if it is idle-collapsed to the header strip.
2. Calls `window.relayBridge.showForMention?.()` — asks main.js to show the window from the system tray if it is hidden.

When the overlay is already visible and on the active channel, this is effectively a
no-op: `markActivity()` only resets the idle timer, and `showForMention`'s
`canShowOverlay()` / already-visible path does nothing — no flicker, no focus steal.

`main.js` handles `overlay:show-for-mention` (IPC channel):
- Checks `canShowOverlay()` — does **not** show if FO76 is not running and the user is not privileged / force-visible.
- Clears `userHidden` so the overlay stays visible after the show (matching game-launch behavior).
- Calls `showWindowInactive()` so the overlay appears without stealing keyboard focus from the game.
- Logs a `[mention]`-tagged diagnostic line to `main.log` for debugging.

> **Device testing required:** the tray-unhide path (`showForMention` → `showWindowInactive`) cannot be verified without a real Electron overlay + game session. Mark as needing device testing before release.

## Tab Selection Persistence (Electron Only)

Module-level variables `lastSelectedMainId` / `lastSelectedSubId`
survive explicit refresh remounts. Settings and same-account metadata updates
retain the component itself. `resetRememberedChatSelection()` clears the saved
selection on account changes/login-wall transitions, alongside the query cache.
The website route manages its own selection state independently. Next/previous
commands have one owner in the shared component; the shell only resets idle time.
The eligible order excludes hidden channels and wraps through the caller's guild chat
(`channelNavigation.ts`: `{ kind: 'guild' }` slot; skipped for users without a guild).

## Wiki Lookup Panel (P3)

The wiki lookup feature is implemented entirely inside `ChatOverlay.tsx` without forking.

### Entry points

| Surface | How to open |
|---------|-------------|
| Auth dashboard / Electron overlay | Type `/wiki <term>` and press Enter |
| Auth dashboard / Electron overlay | Type `/wiki ` then 2+ chars — autocomplete dropdown appears |

The wiki lookup is **auth-only** — it is not available on the logged-out public website (no chip/button/panel).

### Slash-command autocomplete (wiki mode)

Activates when `inputText` starts with `/wiki ` and has 2+ chars of term. Runs on separate state (`wikiAcItems / wikiAcOpen / wikiAcLoading`) so it is mutually exclusive with the slash-command autocomplete. Debounced 280ms, AbortController cancels in-flight requests. Each row shows: thumbnail (28×24, `object-fit:contain`, `?` on error), name (ellipsis), kind badge. Keyboard: `ArrowUp/Down` wraps, `Enter/Tab` selects, `Esc` clears.

### WikiPanel component

Inline component (not a separate file) portalled to `<body>` at `zIndex 20000`, mirroring the `SettingsModal` pattern. Right-drawer layout (`min(420px, 45vw)`).

**States:** `loading` (spinner) / `success` (full card with image + stats) / `no-infobox` (image + "no stat data") / `error` (message + Retry) / `not-found` (message + Close).

**Chrome bar:** Back `◄` (disabled when history empty, cap 10) · `◈ FALLOUT WIKI` title · Close `✕`. Esc closes. Backspace also goes back (when not typing). The `navigate(title)` helper pushes the current `wikiTitle` onto the history stack (cap 10) then calls `fetchEntry(title, pushHistory=true)`; after navigating, the Back button becomes enabled.

**Image area / carousel:** Derives the display image list from `entry.images` (primary first); falls back to a single-item list built from `entry.imageUrl` for back-compat. When `images.length > 1`, renders a carousel: `‹` / `›` arrow buttons (Pip-Boy styled), dot indicators (click to jump), and an `n / N` counter. Left/Right arrow keys cycle when the panel is open and no `<input>` or `<textarea>` is focused (carousel index resets to 0 on every new entry). Each image: `object-fit:contain`, transparent bg. Max-height per `imageAspect` (or `images[idx].aspect`): ultrawide 72px / portrait 200px / square 160px / unknown 140px. Loading shimmer while loading; broken-image fallback `?` + "IMAGE UNAVAILABLE". A `MAP` badge overlay appears on images where `isMap=true`. Panel skipped entirely when no images are available.

**Stat rows:** per-kind field subsets (spec §3.4). Absent fields omitted. Mono-weight labels (`font-family` forced to Courier New when the theme is sans-serif). `other/unknown` kind shows first 14 raw infobox pairs.

**Locations section:** When `entry.locations.length > 0`, rendered between the stat rows and the actions bar: a `LOCATIONS` subheading (monospace, dimmed, uppercase) followed by a bulleted `<ul>`. Each location is a clickable hyperlink (`primaryColor`, underlined and fully bright on focus/hover, cursor pointer). Clicking or pressing Enter/Space on a location calls `navigate(locationName)` to open that location's wiki entry (which typically has a map image). Location rows participate in the roving-focus system (see Keyboard Navigation below). The focused row has a subtle `primaryColor` background tint and `locationFocusIdx` stays in sync with `panelFocusIdx`.

**Actions bar:** Share to Chat (hidden in `isPublicMode`) · View Article `↗` (uses `relayBridge.openExternal` in Electron, `window.open` on web) · Copy Link (uses `relayBridge.writeClipboard` in Electron; 2s "COPIED!" flash). All action buttons show a `primaryColor` outline + faint background when keyboard-focused via the roving-focus system.

**Share-to-Chat modal:** Clicking "Share to Chat" opens a Pip-Boy-styled modal (portalled to `<body>`, `zIndex 9100`) instead of posting immediately. The modal contains a `<select>` listing the four FO76 built-in channels (General / Trade / Events / Raids) followed by a separator and then the user's guild (when they have one). The Fallout 76 main channel is never listed. Confirming sends `chat:send` with `metadata.type = 'wiki_share'` to the chosen `channelId`; sharing to the guild sends `guild:send` with the plain `[WIKI] <name>` text (the guild contract carries no card metadata). Cancel or clicking the backdrop closes without posting. `WIKI_SHARE_CHANNELS` constant holds the four seeded UUIDs. `handleWikiShareToChat(entry, channelId)` in the parent now accepts the target channel or guild ID directly. The modal state is: `shareModalOpen` (bool) + `shareTargetId` (string, defaults to General UUID). Hidden entirely when `isPublicMode`.

**Keyboard hint footer:** A thin row below the actions bar always shows: `↑↓ navigate · ←→ images/move · Enter select · Backspace back · Del close`. Styled in `secondaryColor` at 45% opacity so it is visible but unobtrusive.

**Attribution footer:** `Fallout Wiki · CC-BY-SA 3.0` always visible (in the chrome bar title button).

### WikiPanel keyboard navigation

The panel uses a **roving focus** model — `panelFocusIdx` (integer, -1 = none) is an index into a derived `focusTargets` array that is recomputed from current render state. All keys fire only in the capture-phase keydown listener and are suppressed when `typing` is detected (active element is a non-empty input/textarea/contenteditable).

**Focus target order:**
1. Back button (chrome bar)
2. Close button (chrome bar)
3. Carousel prev `‹` (only when `carouselImages.length > 1`)
4. Carousel dot buttons × N (only when `carouselImages.length > 1`)
5. Carousel next `›` (only when `carouselImages.length > 1`)
6. Share to Chat (only when `!isPublicMode` and entry loaded)
7. View Article
8. Copy Link
9. Location link × M (one per `entry.locations` item)

**Key bindings:**

| Key | Behaviour |
|-----|-----------|
| `ArrowDown` | Move focus ring forward through all targets (wraps) |
| `ArrowUp` | Move focus ring backward through all targets (wraps) |
| `ArrowRight` | When focused on a carousel target → advance carousel image. Otherwise → move focus ring forward (same as Down) |
| `ArrowLeft` | When focused on a carousel target → retreat carousel image. Otherwise → move focus ring backward (same as Up) |
| `Tab` | Move focus ring forward (Shift+Tab = backward); prevents browser default |
| `Enter` | Activate the focused target (click its action) |
| `Backspace` | Go back a page (history pop); only when history is non-empty |
| `Delete` | Close the wiki panel |
| `Escape` | Close the wiki panel (fires even when typing) |

**Visual indicator:** Focused button gets `outline: 2px solid primaryColor; outlineOffset: 1px` and `background: primaryColor @ 12%` via `focusedStyle(targetId)` helper. Location rows additionally show a faint `primaryColor` tint on the row `<li>` background (synced via `locationFocusIdx`).

**Reset points:** `panelFocusIdx` resets to -1 on every navigation (`navigate()`, `goBack()`, `fetchEntry()`). The target list length is watched via `useEffect`; if the list shrinks below `panelFocusIdx`, it resets to -1 to avoid out-of-bounds activation.

### Chat embeds — the standard

Metadata-bearing messages render through two shared components in `components/`, with one shared stylesheet `components/chat-embeds.css` (the only chat code that uses CSS classes instead of inline styles — true responsiveness needs container queries). The rule that decides which to use:

- **Ephemeral / sender-only responses → boxed `ChatEmbedCard`** (`.fcm-embed*`). Used by `nuke_codes`, `server_status`, `camp_item`, and `minerva` (the private `/nukecodes`, `/serverstatus`, `/camp`, and `/minerva` replies). Distinct accent per type, a `tag`, optional `title`/`badges`/`inlineMeta`/`actions`, and an auto-fitting label→value `fields` grid. Container-query responsive: one row when wide, wraps as it narrows. Each card sets `--fcm-accent` + font-size custom properties; layout lives in CSS. Minerva carries a structured attribution link to Fallout Builds: `{ sourceName: "Fallout Builds", sourceUrl: "https://www.falloutbuilds.com/fo76/minerva" }`.

- **Static, broadcast-to-everyone messages → inline `ChatInlineEmbed`** (`.fcm-inline*`). Used by `wiki_share` and `card_share` (the party-invite embed was removed with parties). These DON'T render a box — they're built as the message **content** and returned via the `inlineContent` variable so the message falls through to the **normal message renderer**; the channel tag + sender name are therefore the exact same code as every other message. Composition: `[icon] [lead] [title (link+glow)] [badge] · [meta link] [action]`. Wiki: `◈ <name> [KIND] · Fallout Wiki ↗` (name opens the WikiPanel via `openWikiPanel`; the meta link opens the article externally for attribution). Card shares re-run the supported command in the clicked message's channel; the source meta link opens its external attribution.

Minerva uses `MinervaCard` inside that shared card shell, rather than putting inventory into the metadata grid. The visit summary groups location, arrival/departure countdown, and both start/end dates with the viewer's local timezone. A full-width table lists every item, with wrapping names on the left and right-aligned gold bullion prices. Prices sort numerically from highest to lowest; equal prices keep source order. The frontend splits only the existing ` — N Gold` suffix, preserving the API's string inventory format. Missing or unrecognized prices remain visible at the end as `Unknown`; unavailable inventory leaves the visit summary visible and offers retry guidance. List number, the next visit during an active sale, source attribution, and the share action sit below inventory. The source and share actions support keyboard activation. The table keeps its name/price columns at narrow overlay widths. `MinervaCard.test.tsx` covers these states and runs in the existing dashboard `unit-vitest` CI job.

Shared-card title actions use the message's `channelId`, not only the currently selected tab. This is required in aggregate General/feed view, where the selected tab can be a parent feed channel while the clicked card belongs to a child channel. Interactive titles and source attributions use native buttons so mouse and keyboard activation share the same browser/Electron event path.

Never `dangerouslySetInnerHTML`; the wiki share content carries no external URL itself (the bot bridges a hyperlink to Discord separately).

### Public mode

The wiki lookup is **not available** in logged-out public mode — there is no entry affordance (the input is hidden and no chip is shown). The feature is dashboard + Electron overlay only.

### Electron guards

- `relayBridge.openExternal` for View Article (keeps focus in the game window).
- `relayBridge.writeClipboard` for Copy Link.
- Panel closes on Esc (standard). No explicit idle-collapse or click-through guard added at component level (shell manages those).

### Colors and theming

All colors derive from the active `WebTheme` (uses `hexAlpha`, `menuBgColor`). Scanlines and glow honored for the chrome bar title. Kind badge colors are semantic constants (`WIKI_KIND_COLORS`) independent of the theme. Stat-row labels use a monospace stack regardless of theme font.

## Offline Outbox

When the WebSocket is down (disconnected, reconnecting), outgoing `chat:send` messages are queued
rather than silently dropped. The queue auto-flushes in FIFO order the moment the WS reconnects.

**Implementation:** `admin-dashboard/src/features/chat/outboxQueue.ts` — a pure, React-free
`OutboxQueue` class wired into `ChatOverlay` via `outboxRef` (`useRef<OutboxQueue>`).

**Limits:**
- Maximum **50** entries — the oldest is dropped when the cap is exceeded (newest intent is kept).
- Maximum **age 5 minutes** on flush — entries queued more than 5 minutes ago are discarded (not
  sent) to avoid delivering stale context to chat.

**Drain-from-front flush pattern:** `flush()` uses a `shift()`-based drain — each entry is
removed from the queue **only after a successful send**. A throw from `send()` (e.g. socket
closes mid-flush) leaves the failed entry and all subsequent entries intact in the queue for the
next reconnect. This prevents any un-sent entry from being silently lost if an exception occurs
anywhere in the flush loop.

**What is queued:**
- All `chat:send` user messages: direct channel sends, `/camp`, `/g /t /e /r /i` relay shortcuts,
  wiki shares, card shares from the CAMP/NukeCrypt/ServerStatus cards.

**What is NOT queued:**
- `guild:send` — membership may be stale after a reconnect; the send reports failure instead
  of queueing when the WS is down.
- `openSharedCard` re-runs — ephemeral; only relevant to the local session.
- `chat:typing`, keepalive/`client:status`, history requests — not user messages.

**Public mode:** the outbox is completely inert in `isPublicMode` (public mode uses REST polling
and never opens an authenticated WebSocket; `sendOrQueueChat` gates on `isPublicMode` before
enqueuing anything).

**Pending indicator:** while disconnected with queued entries, a small amber `N queued` label
appears next to the status dot in the overlay header (hidden in public mode).

**Tests:** `admin-dashboard/src/features/chat/__tests__/outboxQueue.test.ts` (Vitest, 14 tests —
includes drain-from-front invariant coverage).

## Electron WS Proxy Hardening (main.js)

The Electron main process owns `proxy:ws:open / proxy:ws:send / proxy:ws:close` IPC channels
that bridge the renderer's shimmed `WebSocket` to the upstream relay over an `X-Auth-Token`
session (install-token flow, no browser cookies).

### Token-ready gate (deferred open)

When `proxy:ws:open` arrives before `sessionToken` is set (race between registration and the
renderer's first connect attempt), the id is queued in `pendingWsOpens` (FIFO, capped at
`PROXY_OPEN_QUEUE_MAX = 8`) instead of immediately sending `proxy:ws:close { code: 4001 }`.
`flushPendingWsOpens()` is called at every point where `sessionToken` becomes non-null
(post-register, post-Discord-link, post-username-set). Once flushed, each pending open proceeds
through the normal `openRelaySocket()` path.

If the pending queue overflows (>8 entries), the oldest entry is evicted with a 4001 close and
the new id is accepted.

### CONNECTING-state send buffer

`proxy:ws:send` frames that arrive while the upstream socket is in `CONNECTING` state are buffered
in `relaySendBuffers` (per socket id, capped at `PROXY_SEND_BUF_MAX = 64` frames; oldest dropped
with a diag log on overflow). The buffer is flushed in order on the socket's `'open'` event.
Frames that arrive in `CLOSING`/`CLOSED` state are silently dropped (the renderer will receive
a `proxy:ws:close` event).

### Socket leak prevention

`proxy:ws:close` removes the socket from both `relaySockets` and `relaySendBuffers` and calls
`sock.close()` so the upstream relay connection is always torn down when the renderer's logical
socket closes.

## Supporter chat cosmetics

`ChatMessage` carries `nameColor`, `effectId`, `tag`, `badges` and `starColor`, resolved server-side
in `ingestMessage.attachCosmetics()`, plus the optional guild identity `guildTag` / `guildColor`
(hex) that renders the `[GUILD]` chip (see [Guilds](#guilds)). Channel and guild history batches resolve the
same fields per distinct author before they are sent, and the frontend preserves those
additive fields while normalising both live and history frames. Switching tabs or reloading
history therefore cannot flatten a selected appearance. Absent for the vast majority of
users, who render byte-identically to before the feature existed.

**Render contract** (`nameCosmeticProps()`, exported and unit-tested):

- No effect → inline `color` + `textShadow`, exactly as before.
- With an effect → a static `.fcm-name-fx--<id>` class plus three CSS custom properties
  set inline: `--fcm-name-color`, `--fcm-name-outline`, and the opacity-aware
  `--fcm-name-effect-outline`. **No inline `textShadow`** —
  the class owns it, and an inline one would win the cascade and silently flatten every
  effect to a plain name.
- `data-fcm-name` carries the rendered name for the glitch effect's `::before`/`::after`
  copies (`content: attr(...)`).

Effect keyframes live in `nameEffects.css`. No JS animation library may enter
this component's import graph — the feed retains a bounded message DOM, and the Electron
overlay draws on top of a running game. `noMotionInOverlay.test.ts` walks the import
graph transitively and fails CI if Motion ever becomes reachable from ChatOverlay.
Motion IS used in `CosmeticsPanel`, which the overlay never loads.

Shimmer uses one stepped whole-name color highlight per eight-second cycle (0.48 seconds
highlighted), with a stable phase and a fixed outline. Character spans are inert; there
are no per-letter animations or animated shadows. Retained names outside the viewport
pause, as do names when the document/native overlay reports hidden.

Appearance previews outside the chat viewport retain a separate stepped Chroma
preview animation on the website/dashboard. The desktop overlay freezes that
preview on its first frame. Chat usernames never use that CSS fallback.
The message scheduler also explicitly observes shell collapse/full-hide classes:
opacity-hidden content can still geometrically intersect a visible one-pixel
native window, so document/intersection visibility alone is insufficient.

Chroma Split preserves the dim resting shadow and three brief offset states, but
uses four discrete timer boundaries per message-specific 10.5–15.5 second cycle.
It does not run a CSS animation or per-frame JavaScript loop. The visibility
observer cancels timers on offscreen/hidden names, motion opt-out and teardown;
reduced-motion users retain the static shadow.

The desktop shell freezes repeating typing, unread, glow, CRT, shimmer,
and preview animations on their first frame (`ambient-motion.ts`). This avoids
recurring renderer/compositor work while the transparent window is above a game;
the static colors, shadows, outlines, typing label, and unread marker remain.
Glitch's two layers also stay paused, but advance at the four stepped tear boundaries
per 9.5–13.5 second cycle. One pending timeout per layer skips the idle portion of
the cycle; there is no frame loop or periodic animation sampling. The original
CSS keyframes, per-message duration and negative phase remain authoritative.
Offscreen names, document/native hiding, shell collapse/full-hide, reduced motion,
viewer opt-out, removed effects and teardown cancel those timeouts. Unrelated
DOM mutations do not restart or freeze an active burst.
Website/dashboard animation behavior is unchanged. Short collapse, full-hide,
and interaction transitions are not selected and continue normally. Chroma
username chips exclude text-shadow from their hover transition to keep shadow
changes discrete. These are renderer-only controls, with no chat-state/network
or provider changes.

Animated effects compose with the opacity-aware halo; static names keep the existing
multi-layer `textOutline`. The effect halo becomes lighter with transparent overlay chrome,
and CRT no longer uses a box-wide multiply pseudo-element, so shimmer/CRT/glow names do not
turn into black blobs over the game.

Animated effects collapse to a static sibling under `prefers-reduced-motion` and under
the viewer opt-out (`settings.disableNameMotion` → `fcm-no-name-motion`, applied on the
same element, hence compound selectors in the CSS).

Tag and badge render **before** the name so the name element's text node stays exactly
`Name: `. The badge is always the compact star glyph (`★`) for Supporter and Overseer's Circle,
with an accessible hover label, rather than an unexplained text abbreviation. The channel tag,
custom tag, star, name, and message body use centered line alignment; the star color is
independently selected from the catalog. Splitting the colon out broke `getByText(/Name:/)` queries
in the existing private-messaging tests.

Cosmetics updates arrive on the existing `user:identity_updated` frame, so the handler
that back-applies renames to rendered history covers colour changes too. A cosmetic-bearing
`chat:message` also becomes the latest authoritative projection for that immutable `userId`.
The overlay immediately reapplies it to retained rows for that user and to later history pages;
this covers HUD-origin sends that resolve supporter status after older feed rows were loaded.
Display names are never used for the match.

Full design record: [docs/product/supporter-tier.md](../product/supporter-tier.md).

## Discord scheduled-event cards

Scheduled events arrive as ordinary `chat:message`/`chat:history` rows in the
shared `ChatOverlay`; the renderer branches only on
`metadata.type === "scheduled_event"`. There is no event-only overlay fork.

In an Events view, the message uses the existing `ChatEmbedCard` shell shared
with Nuke Codes and related structured cards. It keeps the status, event name,
local start/end time (with a UTC fallback), location, native Interested count,
and a bounded creator summary visible. Upcoming cards may show a relative
countdown; Ended, Canceled, and Deleted cards retain the final count and stop
countdowns.

In an aggregate feed, the same message uses `ChatInlineEmbed` so it stays
compact rather than repeating the full card. The only action is a keyboard-
operable `OPEN DISCORD EVENT` link. It opens Discord's native event page; it is
not an FCM Join/Leave control. Public mode remains read-only and never receives
attendee identities or private viewer state.

The metadata contract is:

```json
{
  "type": "scheduled_event",
  "kind": "scheduled_event",
  "eventCode": "EVT-...",
  "scheduledEventId": "...",
  "name": "Moonshine Jamboree",
  "status": "Upcoming",
  "startUtc": "2026-09-08T20:00:00.000Z",
  "endUtc": "2026-09-08T21:00:00.000Z",
  "location": "Appalachia",
  "descriptionSummary": "...",
  "announcementUrl": "https://discord.com/channels/...",
  "discordEventUrl": "https://discord.com/events/...",
  "interestedCount": 6
}
```

Shared attendance updates use `event:attendance-updated` and patch the matching
event card by stable event code. Attendee identity and viewer-specific native
state are never placed in shared cached metadata.

Posting the URL of a scheduled event in a mapped Discord chat resolves the
existing mirror and uses this same card rather than displaying a bare URL. User,
role, and channel mentions use `metadata.entities` to preserve Discord snowflakes:
user and role mentions render as highlighted `@name` text and channel mentions
as a consistent `#channel` link that opens Discord. Labels are presentation only;
cross-surface identity and ping routing always use the Discord ID.

## Related

- [theming.md](./theming.md) — theme system and CSS variable details
- [../overlay/](../overlay/) — Electron shell (window chrome, IPC, keybinds)
- [../realtime/](../realtime/) — WebSocket protocol and envelope format

## Optional desktop Server bridge

Source candidate FCMServerBridge 0.2.0 uses the same `ChatOverlay` component. Electron main
discovers bounded provider exports and forwards observations using only its authenticated
session; renderer IPC cannot submit observations or choose a room. `bridge:watch` selects this
local-export mode. Only a fresh, generation-correlated backend `bridge:state` adds
a local Server child under Fallout 76; the REST channel tree remains static. The browser/public
surfaces do not initiate a bridge watch. Server appearing preserves the selected channel; an
actively selected Server follows its confirmed room changes. Once discovered, its tab and
accepted transcript stay visible during loading/travel, ambiguous discovery, or temporary
bridge unavailability until the game process exits. This remembered tab is display-only:
sends remain blocked until a fresh ready binding is confirmed. The retained bridge tab
never polls the legacy same-server roster or displays its empty member panel;
`presence:update` cannot force a legacy roster request during travel. Canonical
`server:r:` room selections also retain bridge ownership while a new binding
arrives and the selected Server tab follows it; that transition cannot activate
the legacy roster query or member panel.

Fresh accepted `bridge:message` rows use the same keyword/mention appearance, sound, and
unread alerts as ordinary channel messages. Own messages, restored history, duplicates,
foreign rows, and stale bindings never trigger these Server alerts.

`bridgeFeed.ts` merges private history/live by canonical message ID, including within-batch
duplicates. General and Server filter one collection. Accepted Server rows remain as a bounded,
in-memory transcript across room changes and WebSocket reconnects for the current game session;
General and the Server subtab both show rows from every room visited during that session in
timestamp order. A confirmed game-process exit clears that transcript, and an overlay restart
starts fresh. Old-binding frames are still rejected. Server sends carry the current binding and never enter the
offline outbox. Retired presence REST panels and UUID history pagination are excluded for the
bridge room. See [background bridge](../overlay/zfe/background-server-bridge.md) for setup and
remaining hosted/runtime acceptance.

Guilds are independent of Server discovery. Only an explicit HTTP 404 from `/api/guilds/me`
(or `/api/guilds/public` in public mode) disables the tab. Network, authentication,
rate-limit, server and malformed-response failures retain retryable query state, one immediate
retry and a 30-second recovery interval. The guild directory offers manual retry. Public visitors still use only the read-only public endpoint; account changes reset
feature discovery and use a separate query key.
