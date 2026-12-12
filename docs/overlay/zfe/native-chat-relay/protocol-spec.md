# ZFE Native Chat Relay Protocol (`chat.v1`) — Upstream Contract

> Historical upstream protocol snapshot with FCM-specific amendments. It is not a current
> verbatim contract or new DLL-inspection evidence. Use the [author’s chat relay guide](https://www.nexusmods.com/fallout76/articles/256)
> and [current FCM integration](fcm-integration.md) when changing code. Runtime capability checks
> and per-provider call signatures remain required; old rollout and version claims below are dated.

> **Status: SHIPPED in ZFE 0.9.8 (2026-06-23).** This is the relay contract ZFE's native chat client
> implements — **verified directly from the `dxgi.dll` binary** (the `zfe-chat-v1` capability, the
> `register`/`hello`/`send`/`poll`/`subscribe`/`report`/`moderationAction` ops, the error codes, the
> channel vocab, and the `chat.message` event schema are all present). Preserved here as a historical
> snapshot with later local amendments. For the implemented FCM adapter, see
> [fcm-integration.md](fcm-integration.md) for the integration status (epic #282).
>
> **Status (2026-08-31): end-to-end send works on native Windows and Proton/Wine.** The
> `chat.v1.send` path is verified against the FCM relay on the current project ZFE build. The
> older 0.9.8 `dispatch_failed` and Proton/Wine TLS failures apply only to pre-fix ZFE builds.
> See [ZFE version history](#zfe-version-history) and [Transport / TLS](#transport--tls--chatv1-is-not-schannel)
> below.
>
> The old generic-socket FCMHUD/1 line bridge has been retired. The protocol below
> is the current native JSON contract. The `FCMHUD/1;...` metadata envelope used
> within it remains active; it is distinct from the retired line transport.

ZFE is **relay agnostic**. A server can be written in any language as long as it speaks the
JSON-over-WebSocket contract below.

---

## ZFE version history

chat.v1-relevant ZFE builds:

| ZFE | chat.v1 status |
|-----|----------------|
| 0.9.8 | Protocol shipped, but `chat.v1.sendMessage` returned `dispatch_failed` (ZFE-side — the send never dispatched to the relay). |
| **0.9.9** | **Dispatch bug fixed → send works on native Windows.** This is the build the working Windows path needs. |
| 0.9.10 | Added Wine detection (`wine_get_version`) + a Zig TLS client + system-CA loading (Wine `Z:` paths), but chat still crashed under Wine. |
| 0.9.11 | Corrected misleading logging — the `Schannel/Winsock` line is the **legacy Text Chat** (now labeled `Legacy Text Chat transport backend`), not chat.v1. Added chat.v1 TLS CA logging (`TLS CA source: windows_store \| wine_pem_bundle`). |
| Current project-supported ZFE build | chat.v1 send and TLS work on native Windows and Proton/Wine. |

---

## Transport / TLS — chat.v1 is NOT Schannel

chat.v1 uses its **own Zig TLS client** plus a **PEM CA bundle**, on every platform. The
`Schannel/Winsock` line in older ZFE logs refers to the **legacy Text Chat** transport (SFE
compat), **not** chat.v1 — corrected in ZFE 0.9.11's logging.

The historical Proton/Wine partial-read failure was resolved in the current project ZFE build.
The FCM widget uses the same TLS-backed `chat.v1` path on native Windows and Proton/Wine; install
the current ZFE build rather than an older pre-fix binary. Plaintext public `ws://` endpoints remain
invalid; hosted packages use the target's `wss://` relay endpoint.

---

## What ZFE provides

ZFE runs inside Fallout 76 as the native bridge. A chat SWF calls ZFE through:

```actionscript
__ZFE.call(command, payloadJson)
```

ZFE handles, on the client side:

- **endpoint policy** — production `wss://`, loopback-only `ws://` for development;
- **server-issued auth token storage** — in a Windows **DPAPI**-protected local file;
- **reconnecting** the private live subscriber for production `wss://`;
- **forwarding** send / poll / report / moderation requests;
- **local validation** for channels, message size, and advertised permissions;
- **native hotkey and input** support used by chat UIs.

The SWF should **not** ask users to paste tokens. The relay issues a token on `register`, ZFE
stores it, and later ZFE authenticates with `hello`.

---

## Packaged config

For distribution, ship a **TextChat fragment** next to the BA2 instead of asking users to edit
`zfe.ini` by hand. The fragment filename must match the active `Data/hudmodloader.ini` entry for
the SWF:

```
Data/MyChat.ba2
Data/ZFE/TextChat/fragments/MyChat.ini
```

```ini
; Data/ZFE/TextChat/fragments/MyChat.ini
[TextChat]
OpenChatKey=PAGE_DOWN
DefaultChannel=global
AllowedChannels=local,global,server,trade,party,clan,whisper
EnableTimestamps=true
Endpoint=wss://chat.example.com/relay
AutoConnect=false
```

ZFE reads `Data/hudmodloader.ini` and applies the **first active matching fragment** it finds.
Inactive fragments are ignored, so an old fragment left in `Data` does not configure chat unless
the matching SWF is still active.

The canonical **user override** remains:

```ini
; Data/configuration/zfe.ini
[TextChat]
OpenChatKey=PAGE_DOWN
DefaultChannel=global
AllowedChannels=local,global,server,trade,party,clan,whisper
EnableTimestamps=true
Endpoint=wss://chat.example.com/relay
AutoConnect=false
```

Values in `zfe.ini` override fragment values **per key**. For example, if the fragment supplies
`Endpoint` and the user sets only `OpenChatKey`, ZFE uses the fragment endpoint and the user
hotkey. Use **`AllowedChannels`** to ship custom normal channel IDs for your SWF — for example
`global,market,raiders,whisper`.

For local relay development:

```ini
[TextChat]
Endpoint=ws://127.0.0.1:8788/
```

> **Endpoint policy.** Production endpoints **must** be `wss://` and **must** include a path such
> as `/relay` or `/`. Public `ws://`, LAN `ws://`, URL userinfo, fragments, malformed paths, and
> non-ASCII endpoint parts are **rejected** by ZFE.

---

## SWF client flow

At startup, read runtime info and require the online-chat capability:

```actionscript
var runtime:String = __ZFE.call("chat.v1.getRuntimeInfo", "{}");
// Require capabilities to include: zfe-chat-online-v1
```

Connect:

```actionscript
var payload:String =
  "{\"displayName\":\"" + escapeJson(characterName) + "\",\"autoRegister\":true}";
var result:String = __ZFE.call("chat.v1.connect", payload);
```

If the payload omits `endpoint`, ZFE uses `[TextChat] Endpoint` from the active TextChat fragment,
then applies user overrides from `Data/configuration/zfe.ini`. `displayName` is **presentation
metadata**; identity is the **relay-owned `userId`**.

Poll the ZFE event queue:

```actionscript
var events:String = __ZFE.call("chat.v1.pollEvents", "{\"max\":64}");
```

The SWF **still polls ZFE** even when production push is active. ZFE's private native subscriber
normalizes pushed relay events into the same `pollEvents` queue.

If a HUD widget is recreated while that native subscriber remains connected, `pollEvents` can be
empty because its queue was already drained. FCM's optional widget uses an authenticated reserved
`chat.v1.sendMessage` control (`FCMCTL/1/RESYNC`) to request a bounded replay from the relay; it is
not a new public `chat.v1` operation.
For a valid but unlinked relay identity, that same exact control restores only the private
link-code notice on its live subscriber. Ordinary sends, room controls, and malformed controls
remain denied. The server bounds requests per identity and does not clear or replace the
native credential. After the link completes, the widget requests normal history recovery.

Send:

```actionscript
__ZFE.call("chat.v1.sendMessage",
  "{\"channel\":\"global\",\"targetUserId\":\"\",\"body\":\"hello\"}");
```

Report:

```actionscript
__ZFE.call("chat.v1.reportMessage",
  "{\"messageId\":\"msg_1\",\"reason\":\"spam\"}");
```

Moderation UI calls, if exposed:

```actionscript
__ZFE.call("chat.v1.moderationAction",
  "{\"action\":\"deleteMessage\",\"messageId\":\"msg_1\",\"targetUserId\":\"\",\"reason\":\"spam\"}");
```

Use `chat.v1.getAuthState` to show connection and push health:

```json
{
  "success": true,
  "state": "authenticated",
  "connected": true,
  "userId": "user_123",
  "linkedUserId": "fcm-account-123",
  "displayName": "CharacterName",
  "roles": ["user"],
  "permissions": {
    "canReport": true,
    "canDeleteMessage": false,
    "canKickUser": false,
    "canMuteUser": false,
    "canUnmuteUser": false,
    "canBanUser": false,
    "canUnbanUser": false,
    "canSetSlowMode": false
  },
  "liveSubscriber": {
    "active": true,
    "reconnectAttempts": 0,
    "lastError": "",
    "nextReconnectDelayMs": 0
  }
}
```

FCM's implementation returns `linkedUserId` only in the authenticated caller's own auth-state
response. Persisted chat events identify authors with that linked account UUID in `senderUserId`,
while `userId` remains the relay-text session identity. HUD clients must retain both values for
self-echo reconciliation; clients must never supply either identity in a send payload.

> **Never display or log the raw token.** ZFE intentionally never returns it to the SWF.

---

## Relay WebSocket contract

ZFE sends JSON **text frames** over WebSocket. For request/response operations, the server reads
one JSON request frame and replies with one JSON response frame. The connection may then stay open
or close. For `subscribe`, the connection is **long-lived**.

### Success and error envelopes

All success responses include:

```json
{ "success": true }
```

All error responses use this stable shape:

```json
{ "success": false, "error": { "code": "rate_limited", "message": "Rate limit exceeded" } }
```

For auth failures, these codes are **stable** because ZFE keys behavior off them:

| Code | Meaning | ZFE behavior |
|------|---------|--------------|
| `auth_token_invalid` | Saved token is stale | ZFE may auto-register if allowed |
| `auth_token_revoked` | Token revoked | Do **not** auto-register around this token |
| `user_banned` | User is banned | Do **not** auto-register around this user |
| `rate_limited` | Operation hit server limits | Back off |

---

## Required relay operations

### Register

```json
{ "op": "register", "displayName": "CharacterName" }
```

Response:

```json
{
  "success": true,
  "userId": "user_0123456789abcdef0123456789abcdef",
  "displayName": "CharacterName",
  "token": "relay_token_secret",
  "role": "user"
}
```

The server **owns both `userId` and `token`**. Generate `userId` on the server; do **not** accept
an id supplied by the client.

### Authenticate a saved token (`hello`)

```json
{ "op": "hello", "token": "relay_token_secret", "displayName": "CharacterName" }
```

Response:

```json
{
  "success": true,
  "userId": "user_0123456789abcdef0123456789abcdef",
  "displayName": "CharacterName",
  "role": "user"
}
```

Do **not** return the token from `hello`. If `displayName` is present and non-empty, update the
stored display name for that authenticated user **without** changing `userId`, `role`, `token`,
mute state, ban state, or moderation history. This lets a client replace an old fallback name while
preserving server identity.

### Send

```json
{ "op": "send", "token": "relay_token_secret", "channel": "global", "body": "hello", "targetUserId": "" }
```

Response:

```json
{
  "success": true,
  "messageId": "msg_1",
  "tag": "X",
  "supporterStar": true,
  "starColor": "#FD4DA6",
  "guildTag": "ABC",
  "guildColor": "#00C8FF",
  "targetUserId": "FCMHUD/1;m=msg_1;s=1;c=%23FD4DA6;gt=ABC;gc=%2300C8FF;t=X"
}
```

The additive cosmetic fields appear only when the authenticated sender has the
corresponding server-resolved identity cosmetics. The HUD uses them to decorate its
authoritative live self-row; the same resolved supporter identity is also passed to
the Discord relay, where the immutable `★` is rendered beside the author. For widget
v2.10.16+, `targetUserId` carries the stable `messageId` as `m=...` plus the same validated
`FCMHUD/1;...` cosmetic envelope used by live events, because ZFE may strip newer JSON members
from native RPC responses. For older widgets the carrier is omitted. For capable widgets, the
carrier still includes `m=...` when the response has a stable message ID, even if no cosmetic
fields are present.

Carrier keys: `m` message ID, `n` name colour, `s=1` supporter star, `c` star colour, `gt` guild
tag (2-5 `A-Z0-9`), `gc` guild colour (only with `gt`), `t` custom tag, `u` link URL, `h` Server
history room, `g` private command feedback (ACK only), and the private-message keys `pm`
(`in`|`out`), `pn` (peer name) and `ph=1` (backfilled PM) on PM events (see
[Private messages](#private-messages-widget-v210155)). `guildTag`, `guildColor`, `gt` and
`gc` are omitted when the author has no guild tag. They are display-only and never change the
message ID, the dedupe key or the canonical room.

### Poll

```json
{ "op": "poll", "token": "relay_token_secret", "cursor": 0, "max": 64 }
```

Response:

```json
{
  "success": true,
  "events": [
    {
      "id": 1,
      "kind": "chat.message",
      "messageId": "msg_1",
      "channel": "global",
      "senderUserId": "user_0123456789abcdef0123456789abcdef",
      "senderDisplayName": "CharacterName",
      "body": "hello",
      "targetUserId": "",
      "createdAt": "2026-06-26T12:34:56.000Z"
    }
  ]
}
```

`id` is the **relay cursor**. It must **increase monotonically** for visible events. ZFE uses it to
avoid duplicate messages between push and poll. Recovery replay therefore receives fresh
transport IDs from `relay:seq`; it retains the original `messageId` and `createdAt`. Stored
historical cursors are unchanged. Consumers must deduplicate canonical messages by `messageId`
as well as delivery events by `id`.

`createdAt` is the message's **server send time** as an ISO 8601 UTC string (sourced from
`messages.created_at`). Clients render timestamps from this field. The system link-notice carries
the time it was issued. Older relays may omit it (treat absent/empty as "no timestamp").

FCM's relay adds optional HUD cosmetic fields to FCM chat events: `tag` (a validated
Overseer tag), `supporterStar: true` (an active Supporter/Overseer entitlement), and
`starColor` (a validated `#rrggbb` value). They may appear on live, polled, and
subscribe-time history events. Raw relay consumers receive these additive members. ZFE's native
bridge, however, filters unknown members before passing an event to Scaleform; therefore widget
v2.10.16+ also receives a `FCMHUD/1;...` envelope in the existing known `targetUserId` member.
For ordinary channel messages this is an empty transport slot, never a real recipient. The
envelope is capability-gated to v2.10.16+; older widgets receive an empty `targetUserId` and no
transport data. The relay records the negotiated token/version across separate connect and
subscribe sockets so the same gate applies to live, poll, and history delivery. The current Dev
widget v2.10.46 parses the stable message ID plus supporter fields and renders a fixed five-point
vector `Shape` in a row-local `Sprite`: 5px after the measured channel tag and centered on
the first message line with a 2px visual down-nudge. The marker and text share the same row and scroll offset; no document index
or global/local transform is used. The stable message ID lets an optimistic local send transaction
reconcile with its authoritative live echo exactly once, even when the native bridge strips
additive JSON members. If an extender presents different IDs on the ACK and event, the widget
first requires a proven local sender identity. For the old Dev bridge, the compatibility fallback
also requires one successful ACK, one unique candidate, a matching display name/channel/body, and
a 15-second window; an unknown/conflicting sender or ambiguous candidate is never merged by body
text alone. A live event may arrive before the send ACK; a stable-ID event can complete the one
pending local transaction in place, so the client still renders one row. It must never place U+2605
in `senderDisplayName` or `body`, nor use a bitmap, HTML image, or substitution token; see the
[Dev wire capture](dev-supporter-star-wire-capture-2026-09-02.md).

The event `body` remains canonical raw text for web and relay consumers. Current HUD
records preserve Unicode and Discord custom-emoji markup through replay and echo matching.
Display-only code may normalize custom tokens to `:name:` or attempt bundled sprite rendering;
it does not fetch remote emoji images. The 2.10.72 planning failure is superseded by
the 2.10.73/74 native sprite path. See the
[HUD emoji test record](../../../testing/hud-emoji-status.md). Public feed image/GIF
attachments continue to be rejected by the Discord bridge.

For an authenticated HUD send, the relay performs a bounded authoritative Discord
member-role refresh before decoration: once per linked Discord account per minute across
the deployment, coordinated by Redis. It derives the Discord ID from the linked FCM user,
never from the HUD frame. A successful refresh updates the entitlement and invalidates the tier
and resolved-cosmetics caches before the message is broadcast, including when the effective tier
is unchanged. If another backend replica owns the one-minute refresh slot, the sender's replica
still clears those shared read caches before decoration; this prevents the first few HUD messages
from retaining a stale pre-refresh `none` projection. Every subscriber and the sender's
acknowledgement therefore receive current supporter fields. The backend
delivers a finalized static-channel event directly to native subscribers on the same process before
publishing the web broadcast to Redis; other instances use the Redis subscriber path. The shared
instance guard prevents the direct and Redis paths from delivering the same event twice.
Transient Discord failures leave the last known entitlement in place; a definitive
member-not-found result is treated as loss of guild privileges.

When `cursor` is `0`, the server **may** include an initial visible history window. The history
size is relay policy, not a ZFE rule — a relay can return no history, five messages, twenty
messages, or another bounded count. Returned events still use their **real relay cursors** so the
client can continue from the newest event it received.

FCM's native subscriber implementation uses a separate bounded subscribe-time backfill so the
HUD receives context on first load. A cursor-zero subscription sends up to 15 recent rows for
each static feed (`global`, `trade`, `events`, `infests`, and `raids`) and up to 50 rows for the
current ephemeral `server` room, followed by one terminal `FCMCTL/1/HISTORY-DONE` system event.
For a PM-capable widget (2.10.155+) the Server window is the newest 30 rows and up to 20 recent
private messages precede HISTORY-DONE, so the snapshot stays at 125 events (75 + 30 + 20).
For a guild-capable widget (2.10.156+) the private budget is 25 rows: up to 12 PMs, the guild
membership marker and up to 12 guild rows, so the Server window is the newest 25 rows
(75 + 25 + 25).
This is an FCM relay policy chosen to fit xScal's queue; the widget requests 16 events per
`pollEvents` call and drains the ordered snapshot over multiple polls. Other relay consumers must
not assume this exact window.

### Subscribe

```json
{ "op": "subscribe", "token": "relay_token_secret", "cursor": 0, "max": 64 }
```

Acknowledgement:

```json
{
  "success": true,
  "op": "subscribed",
  "cursor": 0,
  "userId": "user_0123456789abcdef0123456789abcdef",
  "displayName": "CharacterName",
  "role": "user"
}
```

Push new events as they become visible to that user:

```json
{
  "op": "event",
  "cursor": 1,
  "event": {
    "id": 1,
    "kind": "chat.message",
    "messageId": "msg_1",
    "channel": "global",
    "senderUserId": "user_0123456789abcdef0123456789abcdef",
    "senderDisplayName": "CharacterName",
    "body": "hello",
    "targetUserId": "",
    "createdAt": "2026-06-26T12:34:56.000Z"
  }
}
```

The `subscribed` acknowledgement is followed by the subscription's initial history events when
the supplied cursor is `0`, then by live events. A nonzero cursor resumes after that cursor. This
subscription backfill is distinct from a short-lived `poll` response; it does not consume or alter
the cursor of any other connection. The relay holds live frames behind the initial snapshot and
flushes them in cursor order, preventing a live event from overtaking or duplicating the backfill.

An xScal bounded queue can report that already-consumed entries aged out. A retirement marker whose
sequence is contiguous with, or stale relative to, the widget's consumed cursor is an
acknowledgement boundary, not proof of unread loss; HUD 2.10.109+ advances/acknowledges it without
requesting history. A marker that skips forward, omits a usable sequence, or otherwise identifies
an unread gap still enters the authenticated `FCMCTL/1/RESYNC` recovery path. Do not collapse these
cases: the old unconditional resync replayed history into the same bounded queue and created a
self-sustaining recovery loop.
FCM's xScal widget drains this stream with a bounded warm-up. A ZFE widget uses the authenticated
`FCMCTL/1/RESYNC` control only as a delayed fallback after an empty or dropped initial poll, which
prevents a normal subscribe snapshot from being appended twice when the native queue is still full.

### Report

```json
{ "op": "report", "token": "relay_token_secret", "messageId": "msg_1", "reason": "spam", "details": "" }
```

Response:

```json
{ "success": true, "status": "reported" }
```

The server validates the linked relay token, message UUID, message visibility, and
report reason/details. It derives the target user from the persisted message, rejects
self-reports, allows at most five reports per linked account in a ten-minute window,
rejects a second report for the same message by the same account, and returns success
only after the report has been stored.

### Moderation action

```json
{ "op": "moderationAction", "token": "moderator_token_secret", "action": "deleteMessage", "messageId": "msg_1", "targetUserId": "", "reason": "spam" }
```

Response:

```json
{ "success": true, "status": "submitted" }
```

Supported actions: `deleteMessage`, `kickUser`, `muteUser`, `unmuteUser`, `banUser`, `unbanUser`, `setSlowMode`.

The **server is authoritative**. ZFE only **pre-checks** the permissions it received from auth
Only linked Discord-backed `moderator`, `admin`, and `owner` accounts may submit these actions.
The relay routes delete, kick, mute, unmute, ban, and unban through the shared moderation service, audit
log, and live-session enforcement. In-game bans use the supplied reason as text evidence because
the relay cannot upload evidence files. `setSlowMode` is currently rejected with `invalid_action`
and `canSetSlowMode` remains `false`.

---

## Channels and limits

The channel vocabulary is **configurable, not fixed.** If `[TextChat] AllowedChannels` is omitted,
ZFE allows the built-in defaults `local`, `global`, `server`, `trade`, `party`, `clan`, `whisper`.
A chat UI can ship a **different comma-separated list** in its active TextChat fragment, and users
can override it in `zfe.ini`. This is the mechanism for relay-specific channels — a backend with
`events`, `raids`, or `infests` ships those exact IDs.

**Channel ID rules:**

- May contain ASCII letters, digits, `_`, `-`, `.`, or `:`
- Must be **shorter than 64 bytes**
- `system` is **reserved** — clients cannot send to it even if it appears in config
- Whispers require `targetUserId`

ZFE enforces a local **512 UTF-16 code-unit** message body limit, but the relay **must enforce its
own channel policy, permissions, and limits too**.

---

## Identity and bans

- Do **not** trust `displayName` for identity. It can change and is only for display.
- Use the **server-issued token** to authenticate a user, then map that token to the server-owned
  `userId`.
- If a user is banned or a token is revoked, return `user_banned` or `auth_token_revoked` so ZFE
  does **not** silently create a new account around the moderation action.
- For stronger ban resistance later, add server-side signals such as account linking, invite codes,
  operator review, rate limits, or proof of work. Do **not** base moderation solely on character
  display name.

---

## Existing relay compatibility notes

This section is aimed at backends that **already** run a chat system (like FCM) and want to adapt
rather than build greenfield.

- **Custom channels.** ZFE does **not** require relays to use its default channel vocabulary. If the
  backend already has channels such as `events`, `raids`, or `infests`, ship those IDs in the active
  `AllowedChannels` fragment and have the SWF send those exact channel strings. **Omit** default
  channels that have no meaning in the relay.
- **Cursors.** Every visible event needs a monotonically increasing `id` cursor. If the backend has
  no global message sequence, **assign a relay cursor when the message is broadcast** and make both
  `poll` and `subscribe` return that **same** cursor value for the same event.
- **Identity / account linking.** Display names are not identity. An existing account system can keep
  ZFE users in a **limited** state until they complete account linking, then return stronger roles or
  permission booleans from `register` or `hello`. If normal sending must be blocked before linking,
  reject `send` with **`permission_denied`** — ZFE does **not** currently advertise a separate
  `canSend` permission.
- **Slow mode.** If the relay has no slow-mode feature, return `canSetSlowMode: false` and reject
  `setSlowMode` with **`permission_denied`** or **`invalid_action`**.
- **Message deletion.** ZFE currently has **no dedicated deleted-message event kind**. Relays can
  **hide deleted messages** from later `poll` and history responses. Live removal of an
  already-rendered message needs either a future ZFE event extension or a convention handled by your
  own SWF.
- **Muted users.** Prefer rejecting `send` with **`user_muted`** so the client can show an explicit
  failure. Accepting and silently dropping muted sends is allowed by a relay, but gives weaker
  feedback.

> **Operational reject codes.** Beyond the four stable auth codes above, this section introduces
> `permission_denied`, `invalid_action`, and `user_muted` as the recommended rejection codes for the
> cases named here. ZFE surfaces them to the SWF; only the four auth codes drive ZFE's own
> auto-register / back-off behavior.

---

## Local compatibility test

1. Run the relay on loopback: `ws://127.0.0.1:8788/`
2. Set:
   ```ini
   [TextChat]
   Endpoint=ws://127.0.0.1:8788/
   ```
3. Launch the game, open chat, and send a message.
4. Confirm the relay sees the order: `register` (or `hello`) → `subscribe` → `send` → `poll`.
5. From another terminal/client, send a message to the same relay and verify the game receives it
   through `chat.v1.pollEvents`.

For production, put the relay behind TLS and configure:

```ini
[TextChat]
Endpoint=wss://chat.example.com/relay
```

---

## What a relay does *not* need to implement

A relay does **not** need ZFE's local DPAPI token file, hotkey polling, SWF input routing, or BA2
packaging — those are client-side ZFE/SWF concerns. The relay can use memory, SQLite, Postgres,
Redis, or any other backend, as long as the WebSocket JSON contract stays compatible.

---

## See also

- [README.md](README.md) — index for this sub-topic, and how it differs from FCMHUD/1
- [fcm-integration.md](fcm-integration.md) — how the FCM relay would implement this contract


### History completion (widget v2.10.93)

Both the initial subscribe snapshot and `FCMCTL/1/RESYNC` replay finish with a native-known
`chat.message` event on `system`, `senderUserId: "system"`,
and body `FCMCTL/1/HISTORY-DONE`. This marker is emitted even for empty history and must not
be rendered by the widget. Native send acceptance/queueing is not replay completion.
The widget retries at most three times with at least ten seconds between attempts until
completion. World-bind replay also receives fresh delivery IDs, remains scoped to the bound
room, and does not emit the static-completion marker. A bounded per-subscriber barrier orders
live traffic alongside replay; overflow closes the subscriber instead of silently losing rows.

### Private messages (widget v2.10.155)

The HUD sends `/w <name> <message>` (aliases `/pm`, `/msg`, `/whisper`; a quoted name may contain
spaces) or `/re <message>` (`/reply`) as an ordinary `send` on `global`. The relay intercepts these
bodies on any channel before ingestion, after the link, mute, ban and kick checks, so the text never
reaches a public channel, Discord or a public feed. `/r` stays the Raids prefix. The recipient is
resolved by exact, case-insensitive match on the names FCM shows in chat (chat name, otherwise the
linked FO76 name or profile display name). `/re` targets the partner of the sender's most recent PM,
sent or received. The send uses the same governed private-message service as the overlay
(`pm:send`): linked users only, no self-PM, blocked pairs receive the generic `Message unavailable.`,
mutes, rate limits, automod and the 255-character limit apply. HUD and overlay PMs are one history.

A successful send answers with a bare `FCMHUD/1` carrier (no notice; the delivered `pm=out` row
confirms it) and the PM id as `messageId`. A refusal is private feedback on the `g=` key, for example
`No FCM player named X.`, `More than one FCM player is named X. Use the overlay to message them.`,
`No one to reply to yet.`, a service error or a usage line. Relays before 2026-12-11 also answered
success with `PM sent to <name>.` on `g=`. The relay rate limit returns `rate_limited`.

Delivery is a private event on the proven `system` channel:

```json
{
  "id": 4812,
  "kind": "chat.message",
  "channel": "system",
  "messageId": "pm_8f2c",
  "senderUserId": "system",
  "senderDisplayName": "FCM",
  "targetUserId": "FCMHUD/1;m=pm_8f2c;pm=in;pn=Vault%20Dweller",
  "body": "meet at the train station",
  "createdAt": "2026-12-02T18:00:00.000Z"
}
```

`pm` is the direction from the receiving player's side, `pn` the other participant's chat name and
`ph=1` marks a backfilled row. The other participant (the player named on the row) has their
current supporter cosmetics appended with the public-row keys: `n` name colour, `s=1` star, `c` star
colour, `gt`/`gc` guild tag and colour, `t` custom tag (no `u`), for example
`FCMHUD/1;m=pm_8f2c;pm=in;pn=Vault%20Dweller;n=%23ff8800;s=1;t=VIP`. Widgets before 2.10.159 ignore
them. Each event has a fresh relay cursor from `relaySeq` and the PM id as
its stable `messageId`. Events go only to the open native subscribers of the sender and recipient
whose widget reported `clientVersion` 2.10.155 or later (`MIN_HUD_PRIVATE_MESSAGES_VERSION`; the
durable token capability is checked at subscribe). Older widgets receive nothing: they would read any
unrecognized `system` body as a link notice. PMs sent from the overlay or website reach the HUD the
same way, on this instance directly and on other instances through the existing `pm:message`
broadcast. A subscribe snapshot and `FCMCTL/1/RESYNC` static replay include up to 20 recent PMs
(blocked pairs and deleted messages excluded) before HISTORY-DONE, each with its own cursor; the
widget deduplicates by PM id. The widget checks the PM carrier before every other system intercept,
so PM text can never act as a control or link notice.

### Guild chat (widget v2.10.156)

The HUD sends guild chat as `/c <message>` (an ordinary `send` on `global`), either typed
directly or produced by the widget from plain text typed on its GUILD tab. The relay's existing
command path routes `/c` to the same guild chat service as the overlay and website (membership,
mutes, automod and length limits apply) after the link, mute, ban and kick checks, so the text
never reaches a public channel, Discord or a public feed. The relay rate limit applies to `/c`
and returns `rate_limited`. A delivered message is answered with a bare `FCMHUD/1` (no notice; the
`gm=out` row confirms it) and the guild message id; a refusal, such as the not-in-a-guild error, is
private feedback on `g=`. Relays before 2026-12-11 also answered success with
`FCMHUD/1;g=Sent%20to%20your%20guild.`.

Guild rows are private events on the `system` channel, sent only to open native subscribers of
current guild members whose widget reported `clientVersion` 2.10.156 or later
(`MIN_HUD_GUILD_MESSAGES_VERSION`; the durable token capability is checked at subscribe and a
guild-capable widget is always PM-capable). A member who blocked the sender receives nothing:

```json
{
  "id": 4813,
  "kind": "chat.message",
  "channel": "system",
  "messageId": "6f0c2d1e-...",
  "senderUserId": "system",
  "senderDisplayName": "FCM",
  "targetUserId": "FCMHUD/1;m=6f0c2d1e-...;gm=in;gn=Vault%20Dweller",
  "body": "rally at the camp",
  "createdAt": "2026-12-09T18:00:00.000Z"
}
```

`gm` is `out` for the receiving player's own rows and `in` otherwise, `gn` is the sender's chat
name and `gh=1` marks a backfilled row. The sender's current supporter cosmetics follow with the
public-row keys `n`, `s`, `c` and `t` (no guild chip: the row is always the viewer's guild; no `u`).
Staff observer rows (`gm=obs`) append the same keys after `gt`, which there stays the guild label. Guild messages sent from the overlay or website reach the
HUD the same way, on this instance directly and on other instances through the `chat:broadcast`
guild envelope. Guild payloads carry no `relaySeq`, so they never enter the public HUD feed.

A subscribe snapshot and `FCMCTL/1/RESYNC` static replay first send one membership marker,
`FCMHUD/1;gs=1;gst=<tag>;gsn=<name>` for a member or `FCMHUD/1;gs=0` for a player in no guild,
with body `FCMCTL/1/GUILD-STATE`, then up to 12 recent guild rows (`gh=1`, blocked senders
excluded), all before HISTORY-DONE and each with its own cursor. The marker may end with
`;gp=<n>` (1-99): pending applications for an Officer or the Guild Master, or pending,
unexpired invites to live guilds for a player in no guild. The widget deduplicates by
message id. Until a marker arrives (for example from a relay without guild delivery) the widget
keeps the GUILD tab on chat only and leaves it out of next/previous tab order. The widget checks the
guild carrier right after the PM carrier, before every other system intercept.

Every guild event (`guildService.notifyUsers`: join, leave, kick, rank change, invite,
application, rename, MOTD, disband and so on) refreshes the marker of the affected players'
guild-capable subscribers: on this instance directly and on other instances through the
`chat:broadcast` `scope: "users"` envelope whose payload type starts with `guild:`. Other
user-scoped payloads never reach the HUD.

### Guild system (widget v2.10.156)

The rest of the overlay's guild system is `/guild <verb> ...`, sent like `/c` as an ordinary
`send` on `global`. The relay intercepts it before any channel logic, applies the per-user
rate limit (`rate_limited`), and runs it through the same `guildService` functions as the
overlay and website, so every permission, validation and cap is enforced there. Actions also
spend a per-account budget with the same limits as the REST routes (`guildActionRateLimit.ts`:
create 4, join/apply/withdraw/accept/decline/leave 8, every other change 15 per minute; views,
help, mute lists and confirm prompts spend nothing); a spent budget answers
`Too many guild actions. Wait a minute and try again.` Discord `/guild` shares these budgets. A
`GuildError` message becomes the private `g=` answer; any other failure answers
`That guild action failed. Try again.` A plain view request answers with a bare `FCMHUD/1`
(no feedback), except from a widget older than 2.10.156 (which cannot show views): it gets
`Guild views need HUD 2.10.156 or newer. Update the HUD mod.` The text never reaches a public channel, Discord or a public feed. Banned
accounts are refused with `Banned accounts cannot use guild commands.` on every surface
(`runHudGuildCommand`). A chat mute (`user_muted`) does not stop `/guild`: views and actions
follow the `guildService` rules, as the overlay's REST routes do. Feedback on `g=` is clipped to
180 UTF-16 units without splitting a surrogate pair (`encodeHudCarrierText`), so echoed emoji
cannot break the reply.

| Verb | Effect |
| ---- | ------ |
| `roster`, `members`, `settings`, `info`, `directory`, `list`, `find <text>`, `search <text>`, `view <name> [text]` | Push that view (directory search text is clipped to 40 characters). |
| `create <TAG> <name>` | Create a guild; the player becomes Guild Master. |
| `join <TAG>`, `apply <TAG> [message]`, `withdraw <TAG>`, `accept <TAG>`, `decline <TAG>` | Directory actions. A guild is found by tag first, then by exact name, case-insensitively; quote a name with spaces (`apply "Two Words" message`). |
| `leave`, `disband`, `claim` | Need a trailing `confirm`; without it the answer says how to confirm. |
| `invite <name>` | Invite an FCM player resolved like a PM recipient. |
| `kick <name>`, `transfer <name>` (both need `confirm`), `promote <name>`, `demote <name>` | Roster actions on a member found by roster name. |
| `approve <name>`, `deny <name>` | Review a pending application by applicant name. |
| `motd <text\|clear>`, `desc <text\|clear>`, `rename <name>`, `tag <TAG>`, `recruit open\|apply\|invite`, `cap <n>`, `color <colour>` | Settings through `updateGuild`. The emblem stays an overlay/website setting. |
| `mute <TAG>`, `unmute <TAG>`, `muted` | Staff only: hide or show one guild's observed rows in General, or list the muted guilds (Redis set `guild:observer-mutes:<userId>`, at most 200). `unmute` also finds a disbanded guild on the moderator's own list by its former tag or name (disbanding clears the lookup columns); `muted` and a full list drop disbanded guilds. Others get `Only moderators can mute guild chats.` |
| `help` or nothing | Usage. The widget shows its own guide locally and never sends these; its guide adds a MODERATORS section when the auth state grants a moderation permission. |

#### Observed guild rows (staff)

A subscriber whose linked account is `owner`, `admin` or `moderator` at subscribe time (and is
guild-capable) also receives the live rows of guilds it is not a member of. The role is checked
again when rows arrive (the answer is reused for 30 seconds per instance), so a demoted moderator
stops observing within that time without reconnecting; only a definite non-staff answer stops it,
and a failed lookup keeps observing. Members get their frame before these checks run. A newly
promoted moderator starts at the next subscribe:

```
FCMHUD/1;m=<message id>;gm=obs;gn=<sender name>;gt=<guild tag, or name when it has none>
```

The event shape is the same as a member row. The relay skips a moderator who blocked the sender
or muted the guild, and drops the row once the guild is disbanded. Observed rows are live only
(no history replay, no marker change). The widget stores them on the `guildobs` record channel,
shown in General only with the guild tag, never on the GUILD tab and never counted as unread.

After a successful action the relay pushes the affected views and a fresh marker. A view is
one to five private `system` events with an empty `targetUserId` and the body

```
FCMGUILDVIEW/1;{"v":"roster","s":"3f2a9c1d","i":0,"n":2,"r":[["h","MEMBERS 24/50 - 3 ONLINE"],["o","* Ada (you) - Guild Master"]]}
```

`v` is `roster`, `settings` or `directory`, `s` a snapshot id shared by its parts, `i`/`n` the
part index and count, and `r` the rows as `[kind, text]`. Kinds: `h` header, `t` text, `a`
accent, `o` online member, `d` dim (offline members and command hints), `w` warning. Each body
stays within 1400 characters, rows within 110 characters, and rows beyond five events become one
`N more lines - open the overlay for the full list.` row. The roster lists up to 60 members
(online first as the overlay's roster does) and, for an Officer or the Guild Master, pending
applications; the directory lists invites, the player's applications and up to 20 guilds by
activity or search with the action the player can take (JOIN, APPLY, INVITE ONLY, FULL, INVITED,
APPLIED or YOUR GUILD). Views go only to the requesting player's guild-capable subscribers: on
this instance directly and on other instances through the `relay:control` message
`{ kind: "hud-guild-view", linkedUserId, bodies, sourceInstanceId }`, whose bodies must all
start with `FCMGUILDVIEW/1;`. Views are never stored in history or replayed. The widget
assembles each view separately, so parts of two views that arrive interleaved both complete.

The relay re-sends the marker to every member after any guild event, even when its values are
unchanged (a kick, a rank change, a new MOTD). The widget then refreshes an open ROSTER,
SETTINGS or DIRECTORY view, at most every three seconds. Once a marker has arrived only markers
change membership: a guild row the relay sent just before a kick does not make the player a
member again.

The widget sends `/guild` only after a marker has arrived, because an older relay would treat it
as ordinary chat. It reassembles the parts by snapshot (a newer snapshot replaces an unfinished
one), ignores malformed parts, and renders the open view on the GUILD tab only; view events never
become chat rows.

