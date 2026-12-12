# WebSocket Protocol — Message Type Catalog

All frames are JSON objects with a `type` string and a `payload` object. Direction is from the perspective of a game client (Electron overlay).

**Legend:** C→S = client sends, S→C = server sends, S↔C = either direction

The native `/relay` additionally accepts private `FCMCTL/1/NAMEPLATES;` cosmetic
reads and emits `FCMNAMEPLATES/1;` system replies. They are excluded from desktop
community/public feeds and history. See [the strict request/reply protocol,
session ownership and expiry](../overlay/zfe/blue-nameplates.md#presence-and-authentication).

---

## Browser Connections (`/auth/ws-ticket`)

The `/auth/ws-ticket` REST endpoint issues a 60-second single-use token that upgrades a WebSocket connection at `/ws?ticket=<token>`.

**Role routing:** Sessions with role `owner`, `admin`, or `moderator` receive an
`admin` ticket and enter `handleAdminObserver`; the role is re-validated during
upgrade as defense in depth. Regular Discord guild members receive a `web` ticket
containing the server-resolved game-user ID and enter the standard client handler,
where normal guild/private-chat, block, ban, mute, rate-limit, and per-frame
authorization rules apply. A non-staff session without a linked/provisioned game
user receives HTTP 403.

**Ticket JSON shape stored in Redis:**
```json
{ "type": "admin", "discordId": "...", "username": "...", "role": "moderator" }
```

or:

```json
{ "type": "web", "userId": "..." }
```

---

## Backpressure

Broadcast loops (`localBroadcast`, `broadcastToGuildMembers`, `broadcastToSession`, `broadcastToUsers`) check each socket's `bufferedAmount` before sending. If `bufferedAmount` exceeds `WS_MAX_BUFFERED_BYTES` (5 MB) the frame is skipped for that socket and a warning is logged. This prevents the Node.js event loop from stalling on a slow or stuck client.

---

## Cross-Instance Delivery (Redis Pub/Sub)

The backend can run as multiple instances behind a load balancer. Broadcasts use Redis pub/sub channel `chat:broadcast` with the following envelope scopes:

| Scope | When used | Delivery key |
|-------|-----------|--------------|
| *(none)* | Global channel chat | all local clients |
| `scope:'guild'` | Guild chat and guild state frames | `memberUserIds` array |
| `scope:'session'` | Server/world-session chat | `sessionId` UUID |
| `scope:'users'` | Private-message delivery / read receipts | `userIds` array |

Each instance ignores envelopes where `instanceId` matches its own `INSTANCE_ID` (echo suppression). If Redis is unavailable at startup, `initPubSub` retries automatically every 30 s — multi-instance delivery degrades gracefully rather than staying permanently disabled.

**Note:** Presence state (who is connected to which instance) is in-memory per instance. Multi-instance deployments that need accurate cross-instance presence (e.g. `isUserConnected()`) require either Redis-backed presence or sticky sessions at the load balancer.

---

## Deprecated Aliases (one-release compat)

| Old name | New name |
|----------|----------|
| `send-message` | `chat:send` |
| `load-history` | `chat:history` |
| `user-join` | `room:join` |

`handlers.ts:1773–1778`

---

## Connection / Presence

### `ping` (C→S)
No payload. Server replies with `pong`.

### `pong` (S→C)
Response to `ping`. Payload `{}`.

### `room:join` (S→C broadcast)
Sent to all other clients when a user connects.
```json
{
  "type": "room:join",
  "payload": {
    "username": "Devotek",
    "timestamp": "2026-06-04T12:00:00.000Z"
  }
}
```
`handlers.ts:1699`

### Connection supersession (token-keyed `clients` map)

The `clients` map is keyed by **session token**, and the desktop overlay reconnects with the **same token** across WS flaps (the relay proxy reuses `sessionToken` until a re-register). During a reconnect flap two sockets can briefly coexist for one token: a fresh socket has already run `clients.set(token, NEW)` while the old socket is still settling.

The close / error / heartbeat handlers therefore guard every `clients.delete(token)` with `isSocketSuperseded(clients.get(token)?.ws, ws)` (`websocket/socketSupersession.ts`, unit-tested). A **superseded** stale socket tears down **quietly** — it does NOT delete the (newer) map entry and does NOT fire `room:leave` / schedule a peer-leave. Without this guard, a stale socket's close evicted the **live** socket from the map, after which no broadcasts or presence reached the user — the chat went blank and new messages stopped arriving until the next reconnect (root cause of the in-game "blank chat after auto-hide / return-to-game" reports). The per-IP connection counter is still decremented independently by `server.ts`'s own `ws.on('close')`.

> The repeated socket *drops* that trigger the flap are transport-level (e.g. a `1006` abnormal close from a Cloudflare idle timeout / NIC sleep / AV). The overlay's `onclose` now logs `code=<n> reason="…"` to make the next occurrence diagnosable.

### `room:leave` (S→C broadcast)
Sent on a non-forced socket disconnect, immediately. Superseded stale sockets suppress it.
`WS_FLAP_GRACE_MS` delays community presence expiry, not this frame or a server-room leave.
```json
{
  "type": "room:leave",
  "payload": {
    "username": "Devotek",
    "timestamp": "2026-06-04T12:00:00.000Z"
  }
}
```
`handlers.ts:3309`

### `presence:state` (S→C, on connect)
Current account/role snapshot sent immediately on connect. Desktop world detection was removed;
this frame does not carry endpoint or world membership. Native HUD room confirmation is a
separate protocol. The optional background mod authorizes desktop access through the private
`bridge:*` frames below; `presence:state` does not grant membership.
```json
{
  "type": "presence:state",
  "payload": {
    "userId": "<uuid>",
    "role": "user"
  }
}
```
`handlers.ts:1661–1671`

### `client:status` (C→S)
Reports fullscreen mode and whether FO76 is currently running. The `inGame` flag gates "online" presence — WS-connected but `inGame: false` = OFFLINE for online counts.
```json
{
  "type": "client:status",
  "payload": {
    "fullscreen": false,
    "inGame": true
  }
}
```
`handlers.ts:2690–2706`

---

## Chat Messages

### `chat:send` (C→S)
Send a message to a channel. `channelId` is either a UUID (regular channel) or `server:<endpoint-or-UUID>` (virtual server channel). Optional `mentions` array maps display names to Discord IDs for the Discord relay. Optional `metadata` object is persisted (JSONB) and echoed back on `chat:message` / `chat:history` — used for rich cards (e.g. `{ "type": "wiki_share", "wikiTitle": "...", "name": "...", "kind": "..." }`, which the overlay renders as a glowing in-overlay link that opens the entry in the WikiPanel). Card-share metadata includes the command and attribution fields, for example `{ "type": "card_share", "command": "/minerva", "label": "Minerva's Big Sale", "sourceName": "Fallout Builds", "sourceUrl": "https://www.falloutbuilds.com/fo76/minerva" }`.
```json
{
  "type": "chat:send",
  "payload": {
    "channelId": "00000000-0000-0000-0000-000000000001",
    "content": "Hello wasteland",
    "clientCreatedAt": "2026-06-04T12:00:00.000Z",
    "mentions": [
      { "name": "Devotek", "discordId": "1234567890123456789" }
    ],
    "metadata": { "type": "wiki_share", "wikiTitle": "The Fixer", "name": "The Fixer", "kind": "weapon" }
  }
}
```

Validation rules:
- `content` max 500 characters
- `clientCreatedAt` must be within ±5 minutes of server time
- `channelId` must be a UUID or start with `server:`
- `metadata` capped at 2 KB serialized (oversized → dropped to `null`); rendered as plain text nodes client-side (no HTML injection). The Discord bridge normalizes compatible public FCM embeds into the same bounded `wiki_share`, `camp_item`, `minerva`, `nuke_codes`, and `server_status` metadata, while the HUD receives the compact text fallback.
- Shared-card title actions re-run only supported card commands (`/nukecodes`, `/serverstatus`, `/camp`, `/minerva`) against the clicked message's `channelId`. This preserves delivery in aggregate feeds where the selected parent channel differs from the message's child channel.
- Flood-limited to 5 msg/s; shared human channel chat permits three messages
  per rolling thirty seconds, then rejects the fourth for 35 seconds. Repeat floods
  escalate to five minutes; sixty attempts in a rolling minute triggers that hard
  cooldown. See
  [shared chat slowmode](../moderation/chat-slowmode.md).

`handlers.ts:1836–2461`

### `chat:message` (S→C broadcast)
Broadcast to all clients (or session members for server-channel messages) when a message is accepted.
```json
{
  "type": "chat:message",
  "payload": {
    "id": "<uuid>",
    "content": "Hello wasteland",
    "username": "Devotek",
    "userId": "<uuid>",
    "channelId": "00000000-0000-0000-0000-000000000001",
    "source": "game",
    "timestamp": "2026-06-04T12:00:00.000Z",
    "editedAt": null,
    "avatarUrl": "https://cdn.discordapp.com/...",
    "metadata": null,
    "nameColor": "#57DBDB",
    "effectId": "glow-soft",
    "tag": null,
    "badges": ["supporter"]
  }
}
```

`source` values:

| Value | Origin |
|-------|--------|
| `game` | Electron overlay client |
| `web` | Web dashboard / admin observer |
| `server` | Virtual server (same-world) channel |
| `bot` | `[Vault-Tec]` system message |
| `guild` | Guild-scoped message (carries `guildTag`/`guildColor`) |
| `discord` | Relayed from Discord |

`handlers.ts:2417–2429`

### `chat:edit` (C→S request)
Edit a message authored by the authenticated user. The client sends `source: "pm"` with
`conversationId` for private messages, `source: "guild"` with the guild UUID in `channelId`
for guild messages, or the original source plus a regular channel UUID for channel messages.
The server verifies ownership (and guild/conversation access), rejects deleted/system/server
messages, reruns AutoMod, and records `edited_at` before broadcasting the patch.

```json
{
  "type": "chat:edit",
  "payload": {
    "messageId": "<uuid>",
    "content": "corrected text",
    "source": "game",
    "channelId": "<channel-uuid>"
  }
}
```

Successful edits are broadcast as `chat:edit` with `messageId`, normalized `content`,
`editedAt`, and the source-specific routing fields. Structured bot projections
may additionally include their replacement `metadata`; clients must preserve
existing metadata when that field is absent. The sender also receives
`message:edit:ack` with the same payload. Invalid, unauthorized, muted, rate-limited, or
AutoMod-blocked edits return the standard `error` frame.

For bridged public channel messages, the server also retains the Discord message
snowflake. An edit made in the overlay mirrors to the bot-authored Discord copy.
An edit made to a human-authored Discord message updates the linked overlay row
and emits the same `chat:edit` broadcast. The bot cannot edit a Discord user's
original message, so overlay edits of Discord-origin messages remain local.

Bot messages (source `bot`, userId `system`, username `[Vault-Tec]`) are never block-filtered. `handlers.ts:742–749`

### Discord scheduled-event projection

Discord Scheduled Events are mirrored into the existing FCM Events channel as
normal `chat:message`/`chat:history` rows with `metadata.type =
"scheduled_event"`. Discord owns lifecycle and native Interested state; FCM
clients never send an attendance mutation frame.

The shared metadata contains the event code, source ID, public status, UTC
times, location, bounded summary, announcement/native URLs, and native
Interested count. It never contains attendee names or a shared
`isViewerInterested` value.

HUD clients that negotiate the current cosmetic carrier also receive the event's validated
`discordEventUrl` (and Discord channel-entity URLs) as the carrier's optional `u` field. It is used
only as the selected row's action target; the rendered URL remains abbreviated.

### `hud:open-url` (legacy S→C private desktop action)

Legacy HUD builds may submit the reserved `FCMCTL/1/OPENURL:` server-channel control with a
percent-encoded HTTP(S) URL. The relay validates and rate-limits it, then emits `hud:open-url` only
to sessions belonging to the linked FCM user. Only the Electron overlay acts on this frame; normal
browser clients ignore it. Electron revalidates the scheme before asking the OS to open the URL.
FCMChatWidget 2.10.91 and later open a user-selected, validated HTTP(S) URL directly through GFx;
they do not use this synchronous relay path or require Electron for link activation.

```json
{ "type": "hud:open-url", "payload": { "url": "https://discord.com/channels/123/456" } }
```

### `event:attendance-state` (C→S request)

An authenticated client may request its own native state for an event code after
history arrives. The server scopes the lookup to the session's verified Discord
identity; an unlinked account receives `isViewerInterested: null`.

```json
{
  "type": "event:attendance-state",
  "payload": { "eventCode": "EVT-ABC123" }
}
```

### `event:attendance-viewer` (S→C private response)

This frame is sent only to the requesting FCM user. The field is client-local
state and is never written into shared event metadata or a public cache.

```json
{
  "type": "event:attendance-viewer",
  "payload": {
    "eventCode": "EVT-ABC123",
    "status": "Upcoming",
    "isViewerInterested": true
  }
}
```

### `event:attendance-updated` (S→C broadcast)

Sent after Discord Scheduled Event User Add/Remove delivery and reconciliation.
The client patches matching event cards by `eventCode`; the event message's
`chat:edit` also carries the authoritative metadata replacement.

```json
{
  "type": "event:attendance-updated",
  "payload": {
    "eventCode": "EVT-ABC123",
    "status": "Upcoming",
    "interestedCount": 6,
    "updatedFields": ["interestedCount"]
  }
}
```

This is informational only. The overlay's `OPEN DISCORD EVENT` link is the
native attendance path; public mode and terminal event records remain
read-only.

### `message:ack` (S→C)
Sent back to the sender after each accepted message.
```json
{
  "type": "message:ack",
  "payload": {
    "messageId": "<uuid>",
    "rateRemaining": 2,
    "peerCount": 3,
    "channelKind": "server"
  }
}
```
`peerCount` is only present for server-channel messages (v1.1.59). `channelKind` is `"server"` for virtual server messages. `handlers.ts:2216–2219`

### `chat:history` (C→S request, S→C response)
Request historical messages for a channel.
```json
{
  "type": "chat:history",
  "payload": {
    "channelId": "00000000-0000-0000-0000-000000000001",
    "limit": 300,
    "offset": 0
  }
}
```
Response uses the same `type: 'chat:history'` with `payload.messages` (array, chronological). Limit is capped at 300, offset at 10000. Each row is decorated with the author's **current** resolved `nameColor`, `effectId`, `tag`, and `badges`, just like a live `chat:message`; cosmetics are not frozen into the message row, so changing an appearance remains visible after a tab/history reload.

For server channels (`server:<UUID>`): user must be a member of that session; history is bounded to the session's `createdAt`. `handlers.ts:2510–2688`

### `chat:typing` (C→S, S→C broadcast)
Ephemeral typing indicator. Never persisted. Clients should send at most once every 2 s. Server broadcasts to all other clients (for channel typing) or guild members only (for guild typing). Discord `typingStart` events for mapped relay channels use the same frame and add `source: "discord"`; this field is omitted from client-originated frames. The overlay automatically expires the indicator after four seconds because Discord has no typing-stopped event.
```json
{
  "type": "chat:typing",
  "payload": {
    "channelId": "00000000-0000-0000-0000-000000000001",
    "username": "Devotek",
    "userId": "<uuid>",
    "source": "discord"
  }
}
```
Guild variant sends `guildId` (the sender's own guild) instead of `channelId`; the server re-checks membership. `handlers.ts:2463–2508`

### `chat:delete` (S→C broadcast)
Sent when a moderator soft-deletes a message.
```json
{
  "type": "chat:delete",
  "payload": { "messageId": "<uuid>" }
}
```
`handlers.ts:1204–1206`

---

## Private Messages

Private messages use their own tables (`private_conversations`, `private_messages`) and their own WebSocket frames. They are delivered only to the sender and recipient, are never relayed to Discord, and never appear in public channel feeds, party feeds, or public website mode.

### `pm:list` (C→S request, S→C response)

Requests the caller's private-message inbox. The server responds with `payload.conversations`, sorted by most recent `last_message_at`.

```json
{
  "type": "pm:list",
  "payload": {
    "conversations": [
      {
        "conversationId": "<uuid>",
        "otherUserId": "<uuid>",
        "otherDisplayName": "Stealthmog",
        "lastMessagePreview": "meet at whitespring?",
        "lastMessageSenderId": "<uuid>",
        "lastMessageAt": "2026-06-25T15:53:00.000Z",
        "unreadCount": 2,
        "otherGuildTag": "RAID",
        "otherGuildColor": "#8CDB57"
      }
    ]
  }
}
```

`lastMessageSenderId` is the user id of the most recent non-deleted private message in the conversation, or `null` when the conversation exists but has no messages yet.

`otherGuildTag` / `otherGuildColor` (hex) are the other participant's `[GUILD]` chip, resolved
through the cached cosmetics resolver. Both are omitted when that user has no tagged guild or
guilds are disabled; a resolver failure drops the chip, never the inbox.

The server returns at most 50 inbox rows, ordered by most recent activity. Unread counts are
computed in one database aggregate using each participant's read watermark; clients must not
assume that an omitted conversation is deleted.

`pm:open` reuses the same response frame and adds `openedConversationId` when the server creates or finds the target conversation.

### `pm:open` (C→S)

Creates or returns the sorted-pair conversation for the caller and `targetUserId`.

```json
{
  "type": "pm:open",
  "payload": { "targetUserId": "<uuid>" }
}
```

### `pm:history` (C→S request, S→C response)

Loads one private conversation's history. Only participants may request it.

```json
{
  "type": "pm:history",
  "payload": {
    "conversationId": "<uuid>",
    "limit": 100,
    "offset": 0
  }
}
```

Response:

```json
{
  "type": "pm:history",
  "payload": {
    "conversationId": "<uuid>",
    "messages": [
      {
        "id": "<uuid>",
        "conversationId": "<uuid>",
        "senderId": "<uuid>",
        "senderName": "Stealthmog",
        "recipientId": "<uuid>",
        "content": "meet at whitespring?",
        "createdAt": "2026-06-25T15:52:00.000Z",
        "editedAt": null
      }
    ]
  }
}
```

### `pm:send` (C→S)

Sends a private message to exactly one recipient. Enforcement matches channel chat where applicable: authenticated users only, no self-PM, blocked pairs rejected with the generic error `Message unavailable.`, mute checks, rate limits, participant-only access, automod, and a 255-character content limit.

```json
{
  "type": "pm:send",
  "payload": {
    "conversationId": "<uuid>",
    "recipientUserId": "<uuid>",
    "content": "meet at whitespring?",
    "clientCreatedAt": "2026-06-25T15:10:00.000Z"
  }
}
```

### `pm:message` (S→C)

Delivered only to the sender and recipient.

```json
{
  "type": "pm:message",
  "payload": {
    "id": "<uuid>",
    "conversationId": "<uuid>",
    "senderId": "<uuid>",
    "senderName": "Stealthmog",
    "recipientId": "<uuid>",
    "content": "meet at whitespring?",
    "createdAt": "2026-06-25T15:10:00.000Z",
    "editedAt": null
  }
}
```

#### In-game HUD delivery (widget 2.10.155+)

The `pm:send` handler and the HUD relay share one governed send (`sendGovernedPrivateMessage` in
`websocket/handlers.ts`), so a PM sent from the in-game HUD with `/w <name> <message>` or
`/re <message>` is the same stored message, with the same rules, as one sent here, and both sides
see one history. After a PM is stored, the server broadcasts `pm:message` to the sender's and
recipient's sockets as above and notifies the native relay on the same instance. The relay also
treats a `pm:message` arriving on the Redis `chat:broadcast` channel from another instance as a PM
to deliver. The relay then sends a private `system` event to the PM-capable native subscribers
(widget `clientVersion` 2.10.155 or later) of those two users only; older widgets receive nothing.
Each event carries the PM id as `messageId`, a fresh `relaySeq` cursor, and the FCMHUD/1 carrier
keys `pm=in|out`, `pn=<peer name>` and `ph=1` for backfilled rows. Subscribe and static resync
replay up to 20 recent PMs for a capable widget. Wire details:
[native relay protocol](../overlay/zfe/native-chat-relay/protocol-spec.md#private-messages-widget-v210155).
The HUD never receives PMs through a channel feed, Discord, or public website mode.

### `pm:read` (C→S and S→C)

Marks the caller's read watermark for one conversation. The server echoes a `pm:read` frame to the caller's sockets so multiple overlay windows/tabs keep the unread badge in sync.

```json
{
  "type": "pm:read",
  "payload": {
    "conversationId": "<uuid>",
    "unreadCount": 0
  }
}
```

---

## Guild Chat

Guilds replaced parties ([product spec](../product/guilds.md)). A user is in at most one guild,
so guild frames carry no guild id: the server resolves the sender's own guild. Guilds are always
on; see the [API reference](../backend/api-reference.md#guilds-apiguilds).

### Retired `party:*` frames
Old clients may still send `party:send`, `party:history`, `party:typing` and other `party:*`
frames. The server answers every one with an `error` frame whose message is
`Parties have been replaced by guilds.` and does nothing else.

### Update notice for overlays released before guilds
Overlay 1.4.4 and older have no GUILD tab, and their Parties tab hides itself once
`/api/parties` returns 404. On WS connect the server reads the overlay's `X-Client-Version`
header; for a plain release version below `MIN_OVERLAY_GUILDS_VERSION` (1.4.5) it sends one
private `[Vault-Tec]` `chat:message` (`source: "bot"`, `isPrivate: true`) to General:
`Parties have been replaced by Guilds. Update Fallout Chat Mod to the latest version to use
Guilds: download it again from falloutchatmod.com or Nexus Mods.` Old overlays keep live rows
when history loads, so the line stays in General. The website (no header) and QA builds
(`1.4.4-qa.<stamp>`, cut from dev with guilds) never get it, and each backend instance sends it
at most once per user every 6 hours so hide/show reconnects do not repeat it
(`backend/src/services/overlayGuildsNotice.ts`). The first overlay release with guilds must be
1.4.5 or later. Until the overlay version is bumped, a local unpackaged dev overlay (1.4.4)
also gets the line.

### `guild:send` (C→S)
Send a message to the sender's guild. The `/c <message>` chat command (any tab, overlay or HUD)
takes the same path.
```json
{
  "type": "guild:send",
  "payload": {
    "content": "Let's raid the vault",
    "clientCreatedAt": "2026-12-02T12:00:00.000Z"
  }
}
```
Content is trimmed and capped at 500 characters, runs AutoMod with the guild id as the channel,
and is refused for non-members (`You are not in a guild.`), muted users (plus a `user:muted`
frame) and banned users. Accepted messages are stored in `guild_messages`, acked with
`message:ack`, and broadcast as `chat:message` with `source: "guild"`, `channelId` = guild id
and the sender's `guildTag`/`guildColor`. The sender receives the broadcast too. A message
starting with `/` is routed through the chat command service first.

#### Moderator fan-out (`_modObserver`)

After broadcasting to guild members, the server performs a second pass over all connected
clients. Any connected client whose stored role is `owner`, `admin`, or `moderator` and who is
**not** a member of the guild receives the identical frame with `_modObserver: true` inside
**`payload`** (not at the frame top level). This applies to guild chat frames only (message,
edit, delete, typing), never to roster or settings frames.

```json
{
  "type": "chat:message",
  "payload": {
    "_modObserver": true,
    "id": "...",
    "channelId": "<guildId>",
    "source": "guild",
    "content": "...",
    ...
  }
}
```

Key guarantees:
- **Members** receive the frame **without** `_modObserver` in payload.
- **Privileged members** receive the frame once via the member path, without `_modObserver`; the member path takes precedence, preventing double delivery.
- Observer delivery is **server-enforced**; the client never requests or gates observer access.
- Block logic applies on the member path only; mod observers always receive the message regardless of block relationships.
- Cross-instance correctness: each backend instance fans out to its own privileged sockets after the Redis pub/sub `scope:'guild'` delivery.
- Privileged observers are **never** added to `guild_members` and never appear in `guild:member-update` frames or `GET /api/guilds/:id/members`.

The role stored on the `ClientEntry` is resolved at connect-time via `getEffectiveRole()` (Redis-cached) and defaults to `'user'` on any resolution failure.

#### In-game HUD delivery (widget 2.10.156+)

The in-game HUD sends guild chat as `/c <message>` through the native relay, which uses the same
guild chat service (`sendGuildMessage`) as `guild:send`, so the HUD and the overlay share one guild
history. After a guild message is stored and broadcast, the server notifies the native relay on the
same instance; a guild `chat:broadcast` envelope from another instance is delivered the same way.
The relay sends a private `system` event to the guild-capable native subscribers (widget
`clientVersion` 2.10.156 or later) of current members only, skipping members who blocked the
sender; older widgets receive nothing. Each event carries the message id as `messageId`, a fresh
`relaySeq` cursor and the FCMHUD/1 carrier keys `gm=in|out` (or `gm=obs` with `gt=<guild tag>`
for a staff subscriber outside the guild), `gn=<sender name>` and `gh=1` for
backfilled rows. Subscribe and static resync first send a membership marker, then replay up to 12
recent guild messages. Staff who are not members receive live rows as observed events
(`gm=obs`), filtered by their `/guild mute` list. Wire details:
[native relay protocol](../overlay/zfe/native-chat-relay/protocol-spec.md#guild-chat-widget-v210156).

The rest of the guild system reaches the HUD as `/guild <verb> ...` relay commands (directory,
roster, settings, join/apply/invite/accept, rank and membership actions, MOTD and other settings)
that call the same `guildService` functions as the REST routes below, so permissions and
validation are identical; banned accounts are refused before any of them (the REST routes refuse
them in `requireClientAuth`, Discord's `/guild` in `runHudGuildCommand`). Every guild state frame below also refreshes the affected players' HUD
membership marker (with its pending count): `notifyUsers` hands the user ids to the native relay
on its own instance, and the `chat:broadcast` `scope: "users"` envelope of a `guild:*` frame does
the same on other instances. The relay answers views with private `FCMGUILDVIEW/1;` events
([guild system](../overlay/zfe/native-chat-relay/protocol-spec.md#guild-system-widget-v210156)).

### `guild:history` (C→S request)
```json
{ "type": "guild:history", "payload": { "before": "<ISO timestamp, optional>", "limit": 50 } }
```
Replies with `chat:history` where `source` is `"guild"` and `channelId` is the guild id (or `null`
with no messages when the user has no guild or guilds are disabled).

### Guild state frames (S→C)
Sent to the affected users (members, invitee or applicant) after REST actions:

| Type | When | Payload |
|------|------|---------|
| `guild:updated` | Settings, tag, name, MOTD or emblem changed | `{ guildId, fields, guild }` (`guild` is the serialized guild) |
| `guild:member-update` | Join, leave, kick, rank change, transfer or claim | `{ guildId, action, userId, rank?, previousMasterId?, inviteId? }`, a delta only: it never carries the roster |
| `guild:invite` | An invite was sent to the recipient | `{ inviteId, guildId, guildName, guildTag, guildColorHex, inviterName, createdAt }` |
| `guild:application` | An application was created, approved, denied or withdrawn | Leaders: `{ guildId, applicationId, applicantId, applicantName, message, status }`; applicant: `{ guildId, applicationId, status }` |
| `guild:disbanded` | The guild was disbanded by its Guild Master, staff or succession | `{ guildId, name }` |

Clients should refetch `GET /api/guilds/me` on any of these, and the roster
(`GET /api/guilds/:id/members`) on `guild:member-update`.

---

## Server (World Session) Channel

### `server:leave-manual` (C→S)
User clicked "Leave Server" in the overlay. Detaches from current world session, clears server endpoint state. Sets `manualLeaveActive` to block FSM re-attach.

No payload required. Responses:
- `server:leave-manual:ack` `{ ok: true }` on success
- `server:leave-manual:ack` `{ ok: false, reason: 'rate-limit' }` if rate-limited
- `channels:refresh` is also pushed to trigger UI update

`handlers.ts:2717–2848`

### `server:join-manual` (C→S)
User clicked "Join Server" or "Refresh". Clears `manualLeaveActive`, calls `joinOrMintSession`, and pushes `channels:refresh`. Optional `endpointHint` is validated against server-side state before use (must match in-memory or DB endpoint).
```json
{
  "type": "server:join-manual",
  "payload": {
    "endpointHint": "tcp:1.2.3.4:3001"
  }
}
```
Response: `server:join-manual:ack` `{ ok: boolean, sessionId?, minted?, reason? }` plus `channels:refresh`. `handlers.ts:2851–3071`

### `server:leave-manual:ack` / `server:join-manual:ack` (S→C)
Acknowledgement frames for the manual join/leave actions.

### `channels:refresh` (S→C)
Tells the overlay to re-fetch its channel list (e.g. after joining/leaving a server session or a block add/remove). Payload `{}`. `handlers.ts:2813`

### `presence:members` (S→C)
Sent to peers when a member joins or leaves a session, prompting a member-list refresh. Payload `{}`. `handlers.ts:2824`

---

## Client Configuration

### `client:set-manual-mode` (C→S)
Opt out of FSM auto-detect. When `enabled: true`, all auto-attach paths are suppressed; Join/Leave Server buttons remain functional.
```json
{
  "type": "client:set-manual-mode",
  "payload": { "enabled": true }
}
```
`handlers.ts:3074–3083`

---

## Moderation (Overlay → Server)

These frames are only accepted from clients whose effective role is `moderator`, `admin`, or `owner`.

### `mod:kick` (C→S)
```json
{
  "type": "mod:kick",
  "payload": { "userId": "<uuid>", "reason": "Spam" }
}
```

### `mod:mute` (C→S)
```json
{
  "type": "mod:mute",
  "payload": {
    "userId": "<uuid>",
    "durationMinutes": 60,
    "category": "Harassment",
    "reason": "repeated insults"
  }
}
```
Max duration: 30 days (43200 minutes).

### `mod:unmute` (C→S)
```json
{
  "type": "mod:unmute",
  "payload": { "userId": "<uuid>" }
}
```

`handlers.ts:1791–1834`

---

## User State Events (S→C)

### `user:muted`
Pushed on connect (if muted) and on any mute action. Greys out the chat input in the overlay.
```json
{
  "type": "user:muted",
  "payload": {
    "until": "2026-06-04T13:00:00.000Z",
    "reason": "Repeated spam",
    "category": "Spam"
  }
}
```

### `user:unmuted`
Pushed when a mute is lifted.

### `user:identity_updated`
Broadcast to all instances when a user's display name changes (e.g. after registering an FO76 in-game name). Connected overlays update their name cache in real time without reconnecting.
```json
{
  "type": "user:identity_updated",
  "payload": {
    "userId": "<uuid>",
    "username": "VaultDweller76",
    "displayName": "VaultDweller76"
  }
}
```
`handlers.ts:411–421`

---

## Telemetry kill-switch (deprecated)

### `telemetry:set` (S→C) — deprecated kill-switch
Emitted once on connect. Telemetry was removed; this event is a permanent kill-switch and is never toggled. The payload is always `{ "enabled": false }`.
```json
{
  "type": "telemetry:set",
  "payload": { "enabled": false }
}
```
`handlers.ts:1690–1696`

### `report:new` (S→C, admin observers only)
Delivered to admin observer sockets when a `/report` or `/bug` command is submitted.
```json
{
  "type": "report:new",
  "payload": {
    "id": "<uuid>",
    "reportType": "player",
    "content": "/report PlayerName griefing",
    "username": "Devotek",
    "userId": "<uuid>",
    "createdAt": "2026-06-04T12:00:00.000Z"
  }
}
```

### `channel:update` (S→C broadcast)
Sent when a channel is archived or updated (admin REST action).
```json
{
  "type": "channel:update",
  "payload": { "action": "archive", "channel": { "id": "...", ... } }
}
```

### `commands:updated` (S→C broadcast)
Sent when the admin updates the slash-command list.
```json
{
  "type": "commands:updated",
  "payload": { "commands": [ ... ] }
}
```

### `app:update-available` (S→C, sent on WS connect)
Sent by the backend to each client immediately after the WS connection handshake (alongside
`presence:state`). The payload carries the latest published version from the server's
in-memory cache, initialized at boot and refreshed by `POST /admin/releases`.

The client compares `latestVersion` against its own build version (`APP_VERSION`). If the
server version is newer, the overlay shows a **passive OS notification** (Windows toast /
Linux libnotify / macOS) with a click handler that opens the Nexus Mods page for a manual
download. The overlay **downloads and installs nothing**.

This is a connect-time handshake message, not a broadcast. A once-per-app-session guard in
the client suppresses duplicate toasts on reconnects within the same session.

```json
{
  "type": "app:update-available",
  "payload": { "latestVersion": "1.3.90" }
}
```

**Nexus ToS compliance note:** the latest version rides over the existing chat WebSocket
(the crucial connection). No dedicated update network call is made by the binary.

### `mod:report` (S→C broadcast)
Broadcast when a report is filed (mirrors `report:new` for legacy admin panel consumers).

---

## Error Frame

```json
{
  "type": "error",
  "payload": { "message": "You are not on this server." }
}
```

### `rate:status`
Accompanies an `error` frame when the message rate limit is exceeded. Shared chat
slowmode adds `scope: "chat"` and reports the actual remaining cooldown in
`retryAfterMs` (35,000 on the fourth attempt of an initial flood, up to 300,000 for
repeat/extreme flooding). This also applies to
Server messages sent through the desktop bridge.
```json
{
  "type": "rate:status",
  "payload": { "remaining": 0, "retryAfterMs": 1000 }
}
```

---

## Giveaway Events

### `giveaway:update` (S→C broadcast)

Sent to all connected clients whenever the entry count or status of a giveaway changes (on join,
leave, cancel, or draw). Clients use this to update live entry counts and button state on
giveaway announcement cards without re-fetching.

```json
{
  "type": "giveaway:update",
  "payload": {
    "giveawayId": "<uuid>",
    "shortId": "A1B2C3",
    "entryCount": 7,
    "status": "active"
  }
}
```

`status` values: `"active"` | `"cancelled"` | `"completed"`.

Giveaway announcements and winner results arrive as persisted, relay-sequenced
`chat:message` frames from source `"bot"` in Events with a structured `metadata`
field. The creator's linked user ID attributes the persisted row; clients display
`[Vault-Tec]` as its sender. The native HUD receives the compact text through
its normal Events feed and history. `giveaway:update` remains the live count/status
signal for the overlay; Discord edits its original embed from the same giveaway row.

**Announcement** (`metadata.type = "giveaway"`):
```json
{
  "type": "giveaway",
  "giveawayId": "<uuid>",
  "shortId": "A1B2C3",
  "itemName": "Ultracite Flux x10",
  "creatorName": "Devotek",
  "endsAt": "2026-06-19T14:35:00Z",
  "durationMin": 5,
  "entryCount": 0
}
```

**Winner / end result** (`metadata.type = "giveaway_winner"`):
```json
{
  "type": "giveaway_winner",
  "giveawayId": "<uuid>",
  "shortId": "A1B2C3",
  "itemName": "Ultracite Flux x10",
  "winnerName": "Wastelander76",
  "entryCount": 12,
  "cancelled": false
}
```

`winnerName` is `null` when the giveaway ended with no entries. `cancelled: true` when stopped early.

## ZFE wire repair (in-game HUD clients)

ZFE 0.9.12–0.12.1 corrupt every **string value a mod passes through `chat.v1.*`**: each
character is emitted followed by the literal text `u0000` — the escape for the 0x00 high byte of
the UTF-16 code unit, with the backslash lost. ZFE's own values (relay token, cursors) are clean,
and ZFE parses the mod's JSON envelope correctly, so only the extracted values are damaged.

Proven on dev 2026-08-06 with widget v2.9.8: the widget logged `displayName=Abderaan` (8 clean
ASCII characters) and the relay stored `Au0000bu0000du0000eu0000ru0000au0000au0000n` (43). The
same transform hits `channel`, so `global` arrived as `gu0000lu0000ou0000bu0000au0000lu0000`,
failed `ALL_SLUGS.includes(slug)`, and **every in-game send was rejected `invalid_channel`**. The
`server` slug was mangled identically, so the world/roster control intercept never fired and
SERVER chat could never bind.

The widget cannot work around this — a clean string goes in and a mangled one comes out — so the
relay repairs it on receipt. `readWireString()`
([`wireSanitize.ts`](../../backend/src/services/relay/wireSanitize.ts)) is applied to the
mod-supplied `channel`, `body`, and `displayName` frame fields.

**It only repairs a string mangled end to end** (every character padded, final character bare).
Ordinary text that merely contains `u0000` is returned untouched, so message bodies are never
silently rewritten. Remove this once ZFE ships a fix *and* the affected builds are out of
circulation.

## Optional background Server bridge (0.2.0 source candidate)

The bridge writes credential-free scoped provider storage; it never authenticates or connects
to `/relay`. The authenticated desktop selects `bridge:watch {mode:"local-export"}` and forwards
validated schema-1 `bridge:observe` snapshots. `bridge:leave` revokes that connection immediately.
See the [exact snapshot contract](../overlay/zfe/background-server-bridge.md#local-export-contract).
Only header-authenticated desktop sockets with their own `client:status {inGame:true}` may observe.
Local-export mode never falls back to the legacy account-wide native lease. The existing HUD
authentication and ROSTER/LEAVE protocol are unchanged; both enter one room coordinator.

`bridge:state` reports ready/inactive/unavailable. Ready adds canonical `channelId`, opaque
`bindingId`, `sessionId`, `worldGeneration`, and accepted `sequence`. The desktop rejects stale
generation/binding confirmations. `bridge:history` and `bridge:message` contain binding/channel
plus normalized `messages[]`, preserving canonical `server:<room>:<sequence>` IDs.
Observation freshness is capped at 30 seconds from receipt minus reported age; queue time
consumes this budget. Heartbeats cannot extend it. Per-session connection ordering fences old
sockets across replicas; leave/exit synchronously fences already queued work and sends.

Server `chat:send` requires `content`, the current `channelId`, and `bridgeBindingId`; membership
is derived server-side again. Server sends are never queued offline. Snapshots/live events are
serialized, revalidated and deduplicated; stale bindings are discarded. Public mode and admin
observer sockets do not participate. Ordinary UUID channel history/typing is unchanged. See
[background bridge](../overlay/zfe/background-server-bridge.md) for authority, moderation,
installation, source ownership and the pending deployment/runtime acceptance.

### Desktop Server moderation feed

Authenticated desktop session sockets may explicitly send
`server:moderation:subscribe { enabled: true }` (disable with `false`). This is a
read-only moderator/admin/owner capability; web tickets, public and native HUD
transports do not subscribe. A claimed role or arbitrary room ID grants nothing.
The server responds with `server:moderation:state { status }`, where status is
`ready`, `inactive`, `denied`, or `unavailable`, followed by
`server:moderation:messages { historyReplay, messages }`. Each normalized row has
the ordinary canonical message `id`, `channelId: "server:<room>"`, `source: "server"`,
and numeric-string `serverDisplayId`, plus content/username/timestamp/account ID
and existing cosmetics. No roster, relay install identity or credentials appear.

Each history page considers ten rooms, each with at most 50 retained messages,
and returns at most 500 messages. History frames always include `hasMore` and
`nextCursor` (null when complete), including empty pages. A moderator can explicitly
request the next page with `server:moderation:history { cursor: nextCursor }`;
only the cursor issued to that socket is accepted, at most six requests/30 seconds.
Every page repeats the same authorization checks. A stable lexical room keyset means
keepalives cannot reorder rooms during traversal. New rooms preceding the cursor
appear on a fresh subscription; their live messages are delivered immediately.
The overlay traverses pages automatically at 5.5-second intervals, retaining a
bounded 500-message history buffer separately from 500 recent live rows. Normal
header Refresh restarts traversal; there are no standalone paging controls. Live delivery then
uses the existing Server publication channel. The subscription serializes snapshot
and live events and deduplicates them; clients must additionally deduplicate by
canonical message ID against their ordinary own-room bridge delivery. Display IDs
are labels only: moderators see `[Your server]` for their current room and
`[Server · 123]` elsewhere; regular users continue to see `[Server]`.

`server:moderation:prune-mutes { channelIds }` accepts 1–500 valid canonical Server
IDs on the current authenticated desktop staff subscription (two requests/30s).
It checks the activity index atomically and returns
`server:moderation:expired { channelIds }` containing only requested expired IDs.
An absent activity entry or one at least an hour old is expired. The index is updated by an
actual Server message (or an authorized split-history copy), not by roster membership keepalives;
this keeps moderation bookkeeping out of the global room-assignment lock. Authorization is checked before and
after the read. Redis failures do not produce an expiry response. This is
cosmetic preference cleanup, not room deletion, membership or history authority.

Display numbers are allocated atomically using Redis INCR, shared across backend
instances, never used as authority. Their room mapping lasts two hours after the room is
indexed by message/history activity (longer than one-hour history retention). The allocation
sequence does not expire. Ordinary roster keepalives do not allocate or refresh a moderator
label. A Redis dataset reset also resets this temporary numbering.

Every snapshot/live delivery validates the current socket, Redis session, account
ban/kick state and fresh database moderation role before and after data I/O. Idle
subscriptions revalidate every 30 seconds; failures revoke instead of falling back
to cached privileges. A pending queue of 128 disables the stream; explicit subscribe
requests are limited to four per account per 30 seconds. Unsubscribe, socket replacement
and teardown fence in-flight responses. No new send/history membership bypass is
introduced. Server edits/deletions are not supported by the existing Server protocol.
UI room muting is local presentation filtering, not authorization or leaving a room.
The role check reads the current database role, not Discord on each message. Existing
Discord role verification runs periodically and preserves roles during transient
Discord failures; therefore upstream Discord removal is not an instantaneous
revocation guarantee. Once the database role is removed, the next delivery/page
is denied, or the idle subscription is cleared within 30 seconds. No new Discord
authentication or role model is introduced by this feature.
