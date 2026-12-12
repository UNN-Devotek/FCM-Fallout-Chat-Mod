# Data Flow

## Chat Message — End to End

### Community channel message (General / Trading / Events / Raids)

```mermaid
sequenceDiagram
    participant C as Client (Electron overlay or dashboard)
    participant WS as WS Server (handlers.ts)
    participant RL as Redis rate-limit
    participant Q as Bull queue (messagePersist)
    participant DB as PostgreSQL (messages table)
    participant PUB as Redis pub/sub (chat:broadcast)
    participant OTHER as Other connected clients

    C->>WS: frame { type:"chat:send", payload:{ content, channelId } }
    WS->>WS: validate session token (x-auth-token header on upgrade)
    WS->>RL: checkWsRateLimit(userId) — 5 msg/sec sliding window
    alt rate limited
        WS-->>C: { type:"rate:status" } + error frame
    else OK
        WS->>WS: auth/mute/ban checks
        WS->>WS: automod (content filter)
        WS->>Q: messageQueue.add({ id, content, userId, channelId, … })
        Note over Q,DB: Bull worker: 3 attempts, exponential backoff; canonical sends await job completion
        Q->>DB: INSERT INTO messages … ON CONFLICT DO NOTHING
        WS->>PUB: redis.publish("chat:broadcast", broadcastPayload)
        PUB-->>WS: subscriber fires on every backend instance
        WS->>OTHER: ws.send(chat:message) to all open sockets on that channel
        WS-->>C: { type:"message:ack" } (only after persistence completes)
    end
```

Key files:
- WS handler: `backend/src/websocket/handlers.ts` — `chat:send` case (~line 944)
- Rate limit: `checkWsRateLimit()` in `handlers.ts:709`
- Persistence queue: `backend/src/queues/messagePersist.ts`
- Persist service: `backend/src/services/messageService.ts`
- Broadcast: `broadcast()` in `handlers.ts` publishes to Redis; `initPubSub()` subscribes each instance

### Optional in-game HUD message

FCMChatWidget uses the selected ZFE/xScal native chat API and the backend `/relay` adapter,
separately from the desktop `/ws` path above. The verified native token resolves the linked FCM
actor; normal governance applies before delivery. Static native sends ACK and fan out after the
Bull persistence queue accepts them (`waitForPersistence:false`), without waiting on a worker.
Queue failure falls back to direct persistence. SERVER uses ephemeral room-scoped Redis history
and fanout; a matching session confirmation gates both display and outgoing room-pinned sends.

General combines six allowed source feeds as a widget view. It does not create another backend
message or Discord broadcast. Replay identity, own-echo matching, and retry receipt identity have
separate guards. See [native integration](../overlay/zfe/native-chat-relay/fcm-integration.md) and
[retry safety](../overlay/zfe/hud-send-retries.md) for acknowledgement and crash-window limits.

### Multi-instance fan-out

Each backend instance subscribes to the Redis `chat:broadcast` pub/sub channel. When a message arrives on one instance, `redis.publish()` fans it out to all instances, which each deliver it to their locally-connected sockets. This makes horizontal scaling possible without sticky sessions.

---

## Auth Flows

### Overlay client (provider-linked install token)

```mermaid
sequenceDiagram
    participant O as Overlay (Electron)
    participant API as Backend REST
    participant Redis as Redis
    participant DB as PostgreSQL

    Note over O: First launch — generates UUID installToken, stored in overlay-state.json
    O->>API: POST /api/auth/register { installToken, username }
    API-->>O: 403 auth_required when no Discord/Steam provider is linked
    O->>API: GET /auth/steam/link?installToken=… (or Discord link)
    API-->>O: Provider callback verifies identity and binds installToken
    API->>DB: UPSERT users WHERE installToken=…
    API->>Redis: SET session:<token> userId EX 86400 (24 h)
    API-->>O: { data: { token } }
    Note over O: Stores token; sends as x-auth-token header on all subsequent requests and WS upgrade
    O->>API: GET /api/channels  (x-auth-token: <token>)
    API->>Redis: GET session:<token> → userId
    API-->>O: { data: [ channels ] }
    O->>API: WS upgrade (x-auth-token: <token>)
    API->>Redis: validates token → userId
    Note over O,API: Persistent WebSocket open
```

### Discord OAuth2 — admin dashboard login

```mermaid
sequenceDiagram
    participant U as Browser
    participant B as Backend
    participant Discord as Discord API
    participant Redis as Redis
    participant DB as PostgreSQL

    U->>B: GET /auth/discord
    B->>Redis: SET oauth_state:<uuid> intent EX 300
    B-->>U: redirect → Discord OAuth authorize URL
    U->>Discord: user authenticates
    Discord->>B: GET /auth/discord/callback?code=…&state=…
    B->>Redis: GET + DEL oauth_state:<state>  (CSRF check)
    B->>Discord: exchange code → access token
    B->>Discord: GET /users/@me  (identity)
    B->>Discord: GET /users/@me/guilds/<guildId>/member  (role check)
    B->>DB: UPSERT admin_users (if admin/mod role)
    B->>Redis: cache role → roleVerificationService.cacheRole()
    B->>B: req.session.discordUser = { id, role, … }
    B-->>U: redirect to /server-health (admin) or /chat (member)
```

### Discord account linking — overlay client

The overlay can link its anonymous install token to a Discord identity via an in-app browser pop-up. The flow is:

1. Overlay opens `GET /auth/discord/link?installToken=<token>` in a browser window.
2. Backend stores `oauth_link_state:<uuid> = installToken` in Redis (5 min TTL) and redirects to Discord OAuth.
3. Discord calls back to `/auth/discord/link/callback`.
4. Backend validates state, exchanges code, verifies guild membership, upserts the `users` row with `discordId` / `discordUsername` / `discordDisplayName`.
5. If another row already owns that `discordId` (account reclaim), `mergeUserInto()` re-points all FK tables and deletes the placeholder.
6. Backend stores `discord_link:<installToken>` in Redis (10 min); overlay polls `GET /api/auth/discord-status/:installToken` until it sees `linked:true`. For linked users, that request also performs the bounded live Supporter/Overseer's Circle role reconciliation used to repair missed entitlement events.

### Steam OpenID — overlay and HUD provider link

The overlay uses `GET /auth/steam/link?installToken=<token>` and the website `/link` uses
`GET /auth/steam`. Both redirect to Steam OpenID 2.0, store one-time state in Redis, and return
to `/auth/steam/callback`. The backend posts the complete OpenID assertion back to Steam's fixed
`https://steamcommunity.com/openid/login` endpoint, requires `is_valid:true`, checks the canonical
SteamID64 against both identity URLs, and then binds `users.steam_id`. The desktop client polls
`GET /api/auth/steam-status/:installToken`; a newly linked install re-registers to obtain the
normal session token. If the active install/browser account is already linked with Discord and the
verified Steam ID is held by an older Steam-only row, the callback merges that Steam-only row into
the Discord account before refreshing the install; this is the explicit Steam-reclaim path. It
does not auto-merge two accounts that both have non-Steam providers. The same Steam browser session
can then redeem a HUD device code at `/link`.

---

## Discord Bridge

The Discord bridge is **bidirectional** but scoped to a single configured text channel (`DISCORD_CHANNEL_ID`). Guild chat is **not** bridged.

```
Game client
    │  chat:send (community channel)
    ▼
WS handler (handlers.ts)
    │  relayToDiscord(channelId, username, content)
    ▼
discordService.ts → outboundQueue (drains at 4 msg/sec)
    │
    ▼
Discord text channel

Discord text channel
    │  messageCreate event (discord.js Client)
    ▼
discordService.ts — echo-loop guard (ZWS watermark), automod check, resolveInboundUserMentions()
    │  broadcast({ type:"chat:message", payload:{ source:"discord", … } })
    ▼
All connected overlay clients (community channel feed)
```

Key implementation details (`backend/src/services/discordService.ts`):
- Outbound queue drains at 250 ms intervals (4 msg/sec) to respect Discord rate limits.
- A zero-width space (`​`) watermark is appended to all game→Discord messages; the inbound handler rejects messages containing this watermark to prevent echo loops.
- Mention tokens (`@everyone`, `<@id>`, `<@&roleId>`) are stripped from outbound game messages via `stripMentions()`.
- Inbound Discord mentions (`<@id>`) are resolved to FO76 usernames or Discord display names via a batched DB lookup before the message is relayed to overlays.

---

## Presence Heartbeat

Overlay clients send `presence:update` every 60 seconds while in-world. The backend reaper nulls the stored endpoint if no heartbeat arrives within the window. See memory note `project_inworld_heartbeat.md`.

---

## Related docs

- [README.md](./README.md) — system overview
- [system-overview.md](./system-overview.md) — component table, rate limits, layer order
- [glossary.md](./glossary.md) — domain terms
- [../realtime/](../realtime/) — WebSocket protocol reference (TODO)
- [../discord/](../discord/) — Discord bot features in detail (TODO)

### Optional background bridge → desktop Server chat

A separate invisible HUDModLoader child sends bounded native roster controls through `/relay`.
An independent account/device lease authorizes private `bridge:*` frames over the existing
authenticated desktop socket. General and Server share the same canonical room records; server
sends use the shared ephemeral moderation/publication service, without static-channel or Discord
rebroadcast. The desktop only consumes backend data and never reads native credentials or game
state itself. See [background bridge](../overlay/zfe/background-server-bridge.md) for the local
0.1.0 candidate and pending deployment/runtime acceptance.
