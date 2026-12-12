# FCM integration with ZFE `chat.v1` and xScal `chatInterface`

This document describes the current FCM adapter for ZFE's `chat.v1` API and xScal's
equivalent `chatInterface` surface under `__SFECodeObj` or `__SFCodeObj`. Current xScal
builds may also expose a generic call-only `__SFCodeObj.call` callback object for other
callbacks; it is not the chat surface.
It is used by the optional
`FCMChatWidget.ba2` HUDModLoader widget; it does not change
the EULA-safe desktop overlay.

The relay sections originated with the local 2.10.78 candidate. Input selection below is aligned
with local 2.10.125 source as of 2026-09-25. Source/build status is not a live deployment claim.
[The provider guide](../modder-guide.md) owns the author links and
public-versus-compatibility input distinctions.

## Boundaries

- The widget uses the selected extender's sanctioned native chat API, normalized by FcmNativeApi: `chat.v1.connect`,
  `chat.v1.pollEvents`, `chat.v1.sendMessage`, `chat.v1.subscribe`,
  `chat.v1.report`, and `chat.v1.getAuthState`.
- It reads only data already published to the game HUD by `BSUIDataManager`.
  It does not read game memory, inject code, modify game files at runtime, or
  scan networks/ports.
- The backend route is `wss://<host>/relay`. `/zfe-relay` is not a relay route.
- `FCMChatWidget.ba2` is an explicit, user-installed mod. The Electron overlay
  remains the default non-mod track.

## Automatic provider selection

The same SWF supports either script extender. The widget rejects a mixed-provider install
before starting chat. Within the adapter, discovery checks a validated xScal `chatInterface`
first when its explicit marker is present. When that marker is
absent, it selects a validated ZFE dispatcher. The xScal gate requires `connect`,
`pollEvents`, and `sendMessage`, whether exposed under `__SFECodeObj` or `__SFCodeObj`;
when optional `getRuntimeInfo` exists, its response must also validate. A call-only `__SFCodeObj` is accepted as ZFE only after a
positive capability probe, and xScal's
`GetXSRuntimeInfo` marker is checked first so xScal never receives a ZFE chat probe. No DLL is
loaded or inspected by the SWF. The adapter maps FCM's canonical `chat.v1.*` verbs to xScal's
unprefixed methods, including `getAuthState`, `reportMessage`, `moderationAction`, and
`clearChatAuth`.

xScal does not provide ZFE's owner-scoped input commands; it uses its native text session when
available and SharedHUDTools otherwise. ZFE uses SharedHUDTools as its visible editor because
the host owns the balanced ControlMap lock. ZFE `input.v1` and legacy native editing are not
automatic fallbacks after the local owned-session trial allowed gameplay actions. The child widget
never dispatches `ControlMap` events itself. The relay payloads,
channel slugs, server-room controls, auth gate, and cursor polling remain shared.
See the [text-input contracts](../text-input-contracts.md) for ZFE's host editor, xScal's
native session, physical-key APIs, and their distinct fallback and cleanup rules.

The provider lifecycle is not identical: xScal's `connect` is asynchronous and may return
`{"success":true,"status":"connecting"}` while its worker performs hello/register. FCM records
that as an accepted-but-pending transport, does not immediately reconnect, and refreshes
`getAuthState` during the normal poll loop. `authenticated` enables chat; `connecting`/`pending`
are retained as intermediate states; only explicit terminal states (`rejected`, `disconnected`,
token failure, or equivalent) tear down the session. This prevents a three-second reconnect loop.
The optional generic xScal `__SFCodeObj.call` is used separately for diagnostics and numeric
`Input.*` key calls. All chat verbs go exclusively to `chatInterface`, receiving ActionScript
objects or no arguments according to the method, not ZFE JSON strings.

Fresh subscribe-time history is the initial-history source for both providers. The relay sends up
to 15 recent rows for each static channel and up to 50 rows for the current world room, followed by
one terminal `FCMCTL/1/HISTORY-DONE` system frame. The widget requests 16 events per poll and drains
the ordered bounded snapshot over multiple polls. xScal's widget runs a bounded 250 ms warm-up for up to 20 polls after an accepted
connect so asynchronous subscriber history is drained promptly. Both providers use the same
1.5-second authenticated `FCMCTL/1/RESYNC` fallback until the terminal marker arrives or when the
native queue reports loss. SERVER, link notices, and partial static history do not complete the
snapshot. An accepted recovery restarts the bounded drain and forces the next
roster/world bind so deferred SERVER history is released even for an unchanged roster.


## Connection and authentication

The backend upgrade router dispatches `/relay` to `relayHandler`. A ZFE client
registers or resumes with an opaque relay token; `verifyToken` establishes the
relay `userId`, linked-account state, and display data. Every operation derives
its actor from this verified token, never from a client-supplied ID.

`getAuthState` and the pinned link-required notice jointly control linked/limited UI state.
Some native responses report transport authentication without a linked FCM account; that does
not clear the widget’s sticky link gate or the relay’s send permission check. The token can be linked after a web device-code flow;
the normal relay event flow then refreshes the widget state.

Provider startup is asynchronous. `status:"connecting"`, a missing stable local identity, or a
history event is not authenticated readiness. From HUD 2.10.107, every ordinary event-poll cycle
rechecks ZFE while auth is pending or identity is missing, matching the existing continuous xScal
refresh. Once ZFE returns a settled linked identity, the widget stops redundant reads. This is the
critical startup recovery path: roster/history may already be buffered, but Server remains hidden
until auth becomes ready, the roster control is sent, and the relay emits matching
`FCMCTL/1/SERVER-READY`. Sending a General message must not be required to refresh auth.

HUD reload recovery also covers limited identities. An exact `server` send of
`FCMCTL/1/RESYNC`, authenticated with a valid relay token, reissues the private link notice
to that identity's surviving subscriber(s). It does not enable sending or room controls and
does not replay stale Server history. Recovery is limited to six requests per ten-second
identity bucket and fails closed with `link_unavailable` if code generation/delivery fails.
An existing unexpired, unused code is reused without extending its lifetime; otherwise one
code is generated on the requesting backend and forwarded over private `relay:control`
(`link-required`) to other backend instances; recipients allocate fresh delivery cursors but
never mint another code. Neither the code nor the token is logged. Normal authenticated
history recovery resumes after linking. This correction requires a backend deployment;
replacing the widget archive alone does not apply it.

### Mandatory auth gate — limited until a provider-linked FCM account

The relay permits a bare install to register only as a limited identity so it can
display a one-time device code. It cannot send messages until the code is redeemed
at `/link` by an FCM account with a linked Discord, Nexus, or server-verified Steam
identity. Steam-only accounts receive basic chat; staff actions remain Discord-role
gated. The desktop overlay has a separate direct Discord/Steam provider-link flow.

### Explicit relink/reset

Widget v2.10.30 accepts the standalone `/relink` command and the matching FCM HUDModLoader menu
action. Relinking requests the provider-owned reset: top-level ZFE `clearChatAuth` with `{}`, or
xScal’s no-argument `chatInterface.clearChatAuth()` when supported. It never writes credentials
through FCM’s settings storage. On a validated success, the widget reconnects with
`autoRegister:true`, causing the relay to issue a new limited-session link code.

`clearChatAuth` is an FCM/ZFE extension and is not a `chat.v1` relay operation. It must delete the
ZFE-owned local token atomically and return either bare `true` or a success envelope containing
`cleared:true`; it must not return the token to the SWF. If an older ZFE rejects the command, the
widget leaves the existing token untouched and shows the manual recovery path: exit Fallout 76,
delete `Data/ZFE/chat-auth.bin`, and restart. This fail-closed fallback prevents a false “relinked”
state and is required until the current ZFE build exposes the command.

The widget resolves `displayName` from HUD-published `BSUIDataManager` data.
`AccountInfoData.name` (or the older nested `account.name` shape) is authoritative because it is
the public Fallout/Bethesda account handle. `PlayerListData` and `CharacterInfoData` contain local
character labels and cannot satisfy the handshake gate. HUD data can arrive late, so by default the widget
waits and retries until the account handle is available before its first relay handshake. It never
connects with the `Wanderer` placeholder or a character-name substitute, and never issues a second
native `chat.v1.connect` from a late HUD update. Empty reads never replace a known name, punctuation
is preserved, and the actual name is not written to diagnostics.

An explicit nonempty `Data/FCMChat.ini` `displayName` override can fill the gap when HUD account
data remains blank. Real HUD account data has priority; the normal default still waits. This is
not a character-name fallback, and a late UI update does not re-enter native connect. The existing
connection keeps its relay identity until the next normal reconnect.

Successful relay-token verification uses a short-lived in-process cache keyed by a one-way token
digest, while repeated invalid-token Argon2 checks are throttled. The cache is invalidated on
token link, revoke, or display-name update. This reduces reconnect load without exposing the raw
token in logs or cache keys.

## Delivery acknowledgement

Static native relay sends use `waitForPersistence:false`: after governance, they ACK and fan out
once the durable Bull queue accepts the message, without holding the native RPC for a worker.
Ordinary web producers retain their database-persistence fence. Queue failure uses direct
persistence fallback. SERVER history/fanout is room-scoped in Redis. ACK is not confirmation of
Discord delivery, and receipt completion is not atomic with every side effect. See
[retry safety](../hud-send-retries.md).

### Automatic HUD event mute

The installed HUD sends automatic announcements to `events` with an empty `targetUserId` and a
body starting with `Public Event: `. For those sends the relay checks the linked account's
`hudAutoEventsMuted` flag and the server-wide `hud_auto_events_muted_globally` setting. Either
mute causes a `hud_auto_events_muted` response before the post is queued, broadcast, or forwarded
to Discord. Manual HUD event commands and sends carrying an `FCMOUT/1` receipt use their usual
paths. On older HUD setups where manual sends have no receipt, manually typing that same prefix
in Events also matches the mute.

## Operations

| Operation | Purpose |
| --- | --- |
| `chat.v1.getRuntimeInfo` | Capability check (`zfe-chat-online-v1`) before use |
| `chat.v1.connect` | Register/resume and get initial state |
| `chat.v1.pollEvents` | Cursor-based event polling |
| `chat.v1.subscribe` | Register a live subscriber and enqueue bounded static/current-world history after its initial cursor |
| `chat.v1.sendMessage` | Send a static-channel message or an authenticated reserved server control |
| `chat.v1.getAuthState` | Refresh linked/limited state |
| `clearChatAuth` (top-level ZFE extension) | Delete ZFE's local relay token for explicit relink |
| `chat.v1.report` | Submit a report for a persisted chat message |
| `chat.v1.moderationAction` | Submit a staff-gated delete, kick, mute, unmute, ban, or unban |

`chat.v1.report` requires a linked relay identity, a valid persisted message UUID,
and a non-empty reason. The backend derives the reported user from the message,
rejects self-reports and deleted messages, persists the report in `reports`, writes
an audit record, and sends moderation notifications only after persistence succeeds. Each linked
account is limited to five reports per ten minutes, and repeated reports for the same message are
rejected idempotently.

`chat.v1.moderationAction` requires a linked account whose verified Discord role is `moderator`,
`admin`, or `owner`. Delete, kick, mute, unmute, ban, and unban reuse
`moderationActionsService`, including its protection checks, audit entries, and live notifications.
That means HUD-originated mute, ban, and unban actions receive the same Discord timeout/lockdown/
role-restoration behavior as dashboard actions. In-game bans attach the bounded reason as text evidence.
`setSlowMode` is intentionally unavailable
until FCM has a per-channel slow-mode primitive; auth state reports `canSetSlowMode: false`.

The optional HUD widget exposes the actions only to a staff identity. It accepts an exact visible
player name (quote multi-word names) or the short `[#XXXXXXXX]` reference beside visible messages,
for example `/mod Alice mute 15 spam`. The widget resolves either input locally to the relay event's
immutable message and account IDs; it never sends the display name as a moderation target. Duplicate
visible names are rejected and require the reference. See the widget [build and verification guide](../../../../game-mods/FCMBridge/hudmodloader-chat/BUILD.md#in-game-acceptance-checklist).

Static FCM channels use the slugs `global`, `trade`, `events`, `infests`, and
`raids`. The backend maps them to the owned channel IDs, applies normal auth,
moderation and rate-limit rules, persists messages, and assigns a monotonic relay
cursor. The `server` slug is reserved for ephemeral in-game rooms and is not a
normal database channel.

### Scheduled-event lifecycle updates

Scheduled-event projections use the existing compact Events-channel row. The
initial projection is a normal `chat.message`; a lifecycle or Interested-count
change for an already-persisted event is delivered to connected native clients
as `kind: "chat.edit"` with a fresh relay cursor and the original `messageId`.
`FCMChatWidget` replaces that `[EVENT] FCM` row in place, matching the durable
message ID and using the visible event code as a secondary key when present.
History reads the latest persisted content, so reconnects do not require a
second event panel or a new HUD wire format. These rows are informational only:
attendance remains native Discord Interested state and the HUD has no RSVP
command.

## HUD identity cosmetic extension

Widget v2.10.16 understands three optional, additive FCM fields on `chat.message`
events, including subscribe-time history:

```json
{
  "tag": "X",
  "supporterStar": true,
  "starColor": "#58FDFD"
}
```

The relay emits these fields on every chat event. Raw relay consumers retain the additive JSON
members, but ZFE's native bridge strips unknown members before Scaleform sees them. To cross that
boundary, v2.10.16 advertises support and receives the stable message ID plus the same validated projection in an
`FCMHUD/1;...` envelope carried by the existing known `targetUserId` field. For ordinary channel
messages that field is an empty transport slot, not a real recipient. The relay emits the
envelope only to v2.10.16+; older widgets receive no envelope. The relay records `clientVersion`
beside a short-lived one-way token digest in Redis so separate connect and subscribe sockets use
the same capability decision. `tag` and `starColor` are already validated by the cosmetics
service, and `supporterStar` is derived only from an active Supporter or Overseer entitlement.
The widget uses one full-width plain-text field for the channel tag, author, and body.
Explicit `setTextFormat` character ranges isolate channel/name/body colors. Continuations
return under the channel tag and reflow with the current HUD width. An inline non-breaking-space
slot reserves room for the vector supporter star immediately before the author. First-author
`getCharBoundaries()` and vector bounds center it in row coordinates (glyph advance bounds,
not ink extents). Missing or inconsistent slot bounds hide the optional star safely.

The HUD now accepts a validated six-digit `nameColor` from server-resolved cosmetics. It travels
through live/history/ACK projections and the native-known carrier as `n=%23RRGGBB`; old widgets
ignore that new key. The widget applies it only to author names; message text, punctuation, and
custom tags retain the standard text color. Missing or invalid name colors default to the
configured sender color. Animated effects remain outside this HUD extension.

Guild tags (see [guilds](../../../product/guilds.md)) travel the same way. The projection adds
`guildTag` (2-5 characters, `A-Z0-9`) and `guildColor` (`#RRGGBB`, the guild's free colour
preset) to live, history and ACK frames, and the native-known carrier adds `gt=<tag>` and
`gc=%23RRGGBB` before `t=`. The guild keys are two letters because the single-letter `g=` key is
already the private command-feedback line in send ACKs (giveaway, event and `/c` notices); a
guild tag on `g=` would show as a private notice on every send in deployed widgets. Old widgets
match keys exactly and ignore `gt`/`gc`. Both keys are omitted when the author has no guild tag,
so a guild-less carrier is byte-identical to the previous format. The relay validates the tag and
colour when projecting and again when encoding; the widget validates them a third time.

The widget draws `[GUILD] ` before the supporter `[tag] `, then the star slot and the name. The
chip uses the guild colour as a solid `setTextFormat` colour on its character range only: no
StyleSheet, HTML, filters or glow, which crash GFx. A missing or invalid colour falls back to the
standard text colour. The supporter tag keeps the standard text colour. The guild is
display-only: it is not part of the message ID, echo matching, `markSeenEvent` dedupe, the
canonical Server room, or any bridge state. A send ACK that carries the guild also teaches the
widget the user's own guild, so later optimistic self-rows show the chip before the ACK arrives
(through the same `rememberOwnCosmetics` path as the supporter tag); an ACK with no guild clears
it. The invisible FCMServerBridge renders no chat rows and does not compile the feed code, so it
needs no change.

A self-authored in-game message creates one
canonical local send transaction before the synchronous native send RPC runs, so a slow TLS/socket
call cannot block the first visible feedback. The successful ACK carries the server-resolved
cosmetics and stable message ID, so the widget decorates the exact row immediately. A live event
may win the race and complete that same row before the ACK; it is never appended as a second row.
On old Dev bridges that strip both the transport carrier and usable identity alias, the widget
uses only one unambiguous historical own-cosmetics snapshot for the optimistic row and then permits
one ACK-accepted, 15-second display-name/channel/body fallback. Ambiguous or stale events stay
separate rather than being guessed. Runtime logs report only provider/field-presence and count
diagnostics (`ownEchoId`, `ownEchoFallback`, `ownEchoAmbiguous`, and record counts), never raw IDs
or message text.

Successful static and server `chat.v1.sendMessage` responses also include the same
HUD-safe `tag`, `supporterStar`, and `starColor` fields when present. For v2.10.16+
widgets, the message ID and those fields are also mirrored in an `FCMHUD/1;...` envelope carried by the
known `targetUserId` member. The carrier preserves the stable message ID through the native RPC
boundary, so the widget can reconcile the local row using the asynchronous subscriber echo; the
authoritative event then replaces it exactly once with the supporter cosmetics. The backend direct-
fans out finalized static-channel events to same-process native subscribers before publishing to
Redis for other instances; a shared instance guard prevents the direct event and Redis fallback
from producing two HUD events. The provider RPC itself is queued one timer tick after the local
render because both ZFE and xScal expose a synchronous call surface; this avoids making a socket
timeout look like a missing local message. The matching backend deployment is required for the
same-process latency path.

From HUD 2.10.110, an authoritative ACK or self-echo also refreshes retained messages from the
authenticated local account. The widget matches only stable sender IDs against the relay and
linked-account aliases learned from auth; it never promotes rows by display name alone. This lets
older local history gain a newly resolved supporter star, tag, and colors while leaving another
account's same-name messages unchanged. The projection is presentation-only and does not rewrite
message identity, channel, body, timestamp, or room membership.
The shared finalizer passes the server-resolved supporter tier to the outbound Discord
relay, which renders the immutable `★` beside the author; Discord cannot reproduce the
web/HUD star colour in ordinary message text.

Message-row rebuilds use an atomic display snapshot. Delayed slices create and position rows in a
hidden staging container while the last valid feed remains visible. Only the current render
generation may commit the completed container; channel/link/account changes, panel rebuilds,
failures, and unloads invalidate and discard it. This prevents partially positioned rows from
overlapping at the feed origin during refresh.

The slice size is six rows per timer turn. A Windows 10 xScal 0.1.15 trace from widget 2.10.79
measured the previous 32-row turns at 32-65 ms and full 76-187-row rebuilds at a 166 ms median,
with outliers above three seconds. Native relay polls never crossed the logged 50 ms threshold in
that trace. Six rows targets an observed sub-eight-millisecond Scaleform work budget per turn;
the total rebuild remains asynchronous behind the last committed snapshot.

The SharedHUDTools path is used for ZFE and as the fallback on older xScal builds. It is not the
native xScal session's editor. Diagnostic builds may sample
the focused TextField's length, selection, caret, type, and `maxChars` under the `inputdiag` log
category. They must not log the draft or force a caret/selection change. This metadata distinguishes
selection replacement, field recreation, focus loss, and visual clipping in the host editor.
The active draft is retained only in memory while the field exists. An observational key-down
listener arms Enter recovery; if the field loses focus and the normal callback does not arrive
within 225 ms, the widget invalidates that editor generation, balances `EndTextEdit`, and submits
the captured draft once. Escape, Tab, and unexplained focus loss cancel the stale session instead.
Logs expose draft length and recovery outcome, never message content.
Current ZFE selects the SharedHUDTools host editor; the retained owner-scoped decoder is
diagnostic only. xScal selects its native session or SharedHUDTools. Provider discovery
prevents xScal from receiving ZFE-only
calls. Both paths remain in the same provider-neutral widget BA2.

The keybinding contract is provider-specific even though the BA2 is shared. `Data/FCMChat.ini`
`openKey` is authoritative for FCM. After provider discovery, FCM synchronizes that key to
ZFE's chat watcher when the watcher accepts it; the optional global
`Data/configuration/zfe.ini` overrides the packaged fragment at ZFE startup. xScal has no
`OpenChatKey`: it registers
`FCMChat.ini` `openKey` through numeric `Input.RegisterKey` and polls `Input.IsKeyPressed` on the
separate generic callback surface. Channel and scroll actions come from `FCMChat.ini` for both.
The default matrix is Insert, NextPage/PrevPage, Up/Down, bottom unbound, and Delete for idle hide.
The `hideKey=DELETE` action is suspended while either editor is active.
Delete remains available to the editor for character removal; the binding resumes after the edit
ends. The lower-level `hide()` guard enforces the same rule for every hide entry point.

Before a valid HUD message is decorated, the relay asks Discord for the linked user's
current member roles at most once per minute per deployment, coordinated by a Redis
`SET NX EX` slot (with a local fallback if Redis is temporarily unavailable). The
Discord ID comes from the linked FCM account resolved by the relay token; the HUD cannot
provide or forge it. A successful role read updates the shared supporter entitlement and
clears the tier/cosmetics read caches even when the effective tier is unchanged, so a
stale pre-reenable `none` value cannot hide a current role. A replica that loses the Redis
refresh-slot race also clears the shared read caches before decorating its HUD message, so it
cannot continue serving the stale projection while another replica performs the role check.
Gateway events, the immediate
startup reconcile, and the 15-minute bulk reconcile remain in place for changes that do
not coincide with a HUD send; login, link-status polling, and overlay/dashboard reads use
the same bounded check. Discord timeouts, rate limits, and other transient failures
preserve the last known entitlement; only a successful no-role read or definitive member
removal can lapse it.

## Verified HUD regressions and input handoff

The v2.10.43 HUD regression fixes, the v2.10.46 input ownership fix, the v2.10.51
HUDModUserEvent accessor fix, and the v2.10.54 physical-key fallback are now part of the current
package contract:

- a send creates one optimistic row before the synchronous provider call and reconciles the
  authoritative ACK/live event into that row, so one send produces one feed row;
- the supporter marker is owned by the same row `Sprite` as the channel and message fields,
  in a measured inline slot immediately before the author, aligned with the author’s first line;
- the tag and marker are available on the optimistic self-row as soon as the ACK/live projection is
  available, without waiting for a later regular poll;
- Insert gates feed scrolling, the configured `scrollUpKey`/`scrollDownKey` actions scroll only
  during the open input session, the optional `scrollBottomKey` returns to the newest row, and
  Page Up/Page Down switch channels without discarding the draft. The shipped scroll-to-bottom
  setting is blank; F11 remains the provider-independent newest-row action.
- the roster/world observer refreshes the current cached `BSUIDataManager` provider values on each
  world poll because `Subscribe()` adds a `CHANGE` listener but does not replay the cached value;
  this ensures a newly joined world can create the `SERVER` tab and trigger history replay even when
  no second provider event is emitted;
- each provider contributes a replaceable snapshot instead of an ever-growing name cache.
  From 2.10.101, fresh `MapMenuData` takes precedence, then `PlayerListData`, with the auxiliary
  union used only when neither is available. A changed nearby/team list cannot override an
  unchanged full roster. A disjoint nonempty effective roster clears ephemeral server rows,
  sends `FCMCTL/1/LEAVE`, and submits a fresh roster on the next poll;
- a successful fresh roster/world bind invokes the existing relay server-history backfill. Static
  channel history remains durable; `server` history remains the bounded recent Redis history
  described below, not permanent Postgres history.

Widget v2.10.54 also closes the input owner before Fallout opens another modal input surface. The
HUDModLoader event path delivers the in-game Ctrl+Tab shortcut as the named `OpenSocial` action
(with `OpenFriendList`, quick-action aliases, and `Escape`/`Cancel` handled by the same rule). The
widget's `FCMChatWidget.hx` classifies that action before normal navigation: the no-lock native
fallback is cleared/deactivated; the SharedHUDTools primary path calls the public `EndTextEdit()`
cancellation API. The local input state is closed before `HUDMenu.ProcessUserEvent` continues into
the game's social-menu handler. Only SharedHUDTools owns the engine's `ControlMap::StartEditText`
gate; the child widget does not synthesize a matching event pair. For FCM-owned named actions,
the patch invokes the widget after vanilla initializes its local consumed flag and writes the
widget's Boolean result back to that flag before `HUDModUserEvent` dispatch. This prevents
TeamChat/Page actions from entering a second editor or switching twice; external modal actions
return false after FCM closes its editor so Fallout can open the social/friends surface.

The v2.10.45 input regression was different: its native-first path dynamically dispatched
`ControlMap::StartEditText` from the child SWF. The in-game HUDModLoader error surface reported
repeated `FCMChatWidget: [UncaughtErrorEvent ... Error #1014]` lines immediately after the lock was
acquired, leaving player controls unavailable. v2.10.46 removes that child dispatch and restores
the known host-domain ownership model. Raw Scaleform `KeyboardEvent` listeners are not a reliable
HUD-layer input contract; the named `OpenSocial` event is the supported modal boundary. For
navigation, v2.10.54 additionally uses compatibility `Input.RegisterKey`,
`Input.IsKeyPressed`, and `Input.UnregisterKey` compatibility calls when Page keys are collapsed
to `Unmapped`. The poll starts at provider discovery, independent of relay auth; the dispatcher is
the generic callback when one exists, otherwise (under ZFE) `__ZFE` itself; registration keeps
dispatch success separate from ZFE legacy void/null returns; xScal v2.10.56 handling requires
a native Boolean true as specified in article 268; a ZFE `"success":true` envelope is only a
key-down when it carries an explicit `pressed`/`down`/`value` flag; and this path does not acquire
the text-input lock. `TestFcmNativeApi.hx` / `test-native-api.hxml` cover the dispatcher fallback
and the pressed-state decoding. The pure policy is covered
by `TestFcmCommand.hx` / `test-command.hxml` (including the native getter regression cases), and
`test_package.py` plus `test_anchors.py` assert
that the widget selects the host ControlMap editor for ZFE and the native session for xScal,
and contains no child `ControlMap` dispatch.

### ZFE physical-key contract (verified in-game in v2.10.54)

When HUDModLoader reduces Page Up/Page Down to `Unmapped`, the working ZFE route is:

```text
Input.RegisterKey(0x21)  # Page Up / VK_PRIOR / 33
Input.RegisterKey(0x22)  # Page Down / VK_NEXT / 34
Input.IsKeyPressed(vk)
Input.UnregisterKey(vk)
```

The key code is passed as the native integer argument to the dispatcher; it is not wrapped in
the JSON string used by `chat.v1.*`. FCM first tests a separately discovered generic callback.
For ZFE, if that callback is absent or explicitly rejects the operation, FCM uses
`__ZFE.call` itself because ZFE's SFE-compatibility dispatcher serves `Input.*` alongside the
chat-input helpers on observed builds. `zfe-input-v1` instead describes public `input.v1.*`
text sessions and does not prove this compatibility API. A void/`null` response from ZFE registration is
accepted as a successful mutation; explicit false/error/unsupported responses are rejected and
allow the next candidate to be tried. The accepted dispatcher is locked for the rest of the
session so registration and polling cannot split across objects.

ZFE's pressed-state response must contain an explicit boolean-like `pressed`, `down`, or `value`
field. A bare `{"success":true}` response means the call completed, not that the key is down.
Physical navigation is initialized at provider discovery rather than after relay authentication,
so Page Up/Page Down remain local channel commands while the relay is connecting or rejected.
The widget tracks physical edges and normalized named-action latches, and unregisters keys at
shutdown. Different aliases can have different latch keys; simultaneous named/physical delivery
needs per-loader testing before claiming one action per physical press. The live v2.10.54 smoke test confirmed
that this route switches channels under ZFE.

## Ephemeral `server` rooms

The widget periodically observes nearby names from approved HUD data sources and
sends a printable roster control on `channel: 'server'`:

```text
FCMCTL/1/ROSTER:@self:<local-roster-name>|<peer-name>|<peer-name>...
```

The optional additive `@self:` fields (maximum four) carry bounded names exposed for the local
player by the same HUD roster sources peers inspect. They are grouping evidence only: the relay
token remains the authenticated actor and owns sender attribution. Old relays safely treat these
fields as unmatched peer names, so the v1 framing supports a HUD-first rolling update. Account
and roster-visible names may differ without preventing a match once both clients report mutual
sightings.

It can also send these controls:

```text
FCMCTL/1/WORLD:<worldId>
FCMCTL/1/LEAVE
FCMCTL/1/RESYNC
```

The relay continues to accept legacy NUL-framed controls from older widget
builds, but the modern FCMChatWidget never emits those NUL-framed controls. The retained legacy
FCMBridge source still contains its older HMAC/NUL control path; do not confuse the artifacts.

Controls are intercepted before ordinary channel validation and are never stored
or broadcast as chat. The backend associates them with the authenticated relay
token, rejects oversized or malformed bodies, and applies a short Redis-backed
per-user control limit. There is deliberately no client HMAC: any secret placed
inside the distributable SWF is forgeable and cannot authenticate the sender.
Each accepted control returns a non-empty, synthetic UUID in `messageId`. ZFE's
`chat.v1.sendMessage` contract requires a message ID for every successful send;
the UUID acknowledges the operation only and does not represent a persisted chat
message.

Fresh subscription sends the complete bounded initial history directly to the long-lived native
subscriber: up to 15 recent rows for each static channel and up to 50 rows from the current server
room, for 125 events total. The native poll limit is 64, so the widgets drain the snapshot over
multiple polls. `RESYNC` is a delayed, authenticated recovery control for either native provider
when a recreated widget finds a retained subscriber with an empty queue. It replays bounded static
history, while server-room history remains pending until the next accepted roster/world bind.
Replay identity is scoped to each feed: clearing SERVER rows clears their event/message IDs while
static deduplication survives a world change. Reconnecting resets native event IDs (which may
restart) while retaining durable static message IDs. Session boundaries compare the effective
world roster with the last submitted roster, not each auxiliary provider with its own prior list.

Local candidate HUD 2.10.78 combines all six canonical feeds in the General view without changing relay routing.
Each row retains its original channel for replay identity, echo reconciliation, labels, and
moderation targeting. Replay rejection precedes pending-send matching, and conflicting nonempty
ACK/event IDs cannot fall back to sender/body matching. Individual tabs remain filtered views;
General sends still use `global`. Server room validation and row clearing apply to both views.


`worldRosterService` stores short-lived rosters, including bounded self-name aliases, and builds
connected components from mutually observed names. The stable room key feeds the existing Redis
history, cross-instance rebind, and subscriber fan-out machinery. A room is
ephemeral: it has no `channels` row and expires naturally. Normal `server`
messages are delivered only to subscribers bound to the same current room.

The roster scan uses Redis `SCAN`, not `KEYS`, caps active roster processing, and
normalizes input lengths before it participates in room calculation.

Roster-derived rooms require mutual sightings: A must report one of B's identity names and B must
report one of A's. Self-name aliases do not satisfy the peer side of that test by themselves. This
prevents one stale or malicious roster from placing an unrelated player into a shared server room. Live
subscriber fan-out is backpressure-aware; a socket with more than 1 MiB buffered is closed with
WebSocket status 1013 and removed from the subscriber set. Duplicate or concurrent `subscribe`
frames on one connection receive `already_subscribed`.

Each relay identity holds at most one live subscription. A new `subscribe` for the same identity
closes the older socket with status 4000 (`Superseded by a newer subscription`) and terminates it
after one second if the client never completes the close handshake. The server pings each
subscription every `RELAY_PING_INTERVAL_MS` (default 4000 ms). A socket that has answered at least
one ping and then misses `RELAY_MISSED_PONGS` consecutive pings (default 8, `0` disables) is
terminated. A client whose WebSocket stack never answers pings is never judged by this rule. Both
rules free the per-IP relay slot (five per IP) held by a connection the client has abandoned.
Before them, abandoned subscriptions that the proxy chain had not yet closed filled all five slots
and refused every send, room renewal and resubscribe from that player: production logs from
2026-11-14 to 2026-11-16 show 143 such lockouts across 138 players, 57 lasting 5 to 30 minutes.
Each closed subscription logs its lifetime and whether it ever answered a ping.

Both rules need either a new socket from the client or a client that answers pings. A player
whose five slots are all held by dead sockets that never answered a ping would still be refused,
so the upgrade guard also evicts: when an IP is at its cap, a new connection takes the slot of
that IP's longest-silent socket, provided it has had no inbound frame or pong for
`RELAY_EVICT_IDLE_MS` (default 30000 ms, `0` disables). That socket is destroyed and the
eviction is logged at info level (`[relayUpgrade] evicted silent connection to admit a new
one`). Sockets with recent traffic are never evicted, so a burst of new connections is still
refused with 429 while all five slots are active. On 2026-11-17 production still logged 9,461
cap refusals in 72 hours from about 21 IPs, some refused every five seconds for hours.

The modern widget does not equate native RPC acceptance with room membership. ROSTER/WORLD
requests carry a current `FCMSESSION/1;<requestId>`; the widget waits for an authenticated system
`FCMCTL/1/SERVER-READY:<requestId>|<roomKey>` matching that request. Up to 64 early SERVER rows
are deferred, then checked against `server:<confirmedRoomKey>:` message IDs. Outgoing SERVER
messages pin that room (`FCMROOM/1;...`, or the negotiated retry envelope). Old-room rows/sends
are rejected. Empty solo rooms can be confirmed, but a solo room is not proof that the game
world contains no other players. Pending binds retry at a bounded cadence; confirmations expire.
See [server session binding](server-session-binding.md) for the actual request/confirmation and
history contract. Controls remain suppressed while unlinked or unauthenticated.

Widget v2.10.54 also pulls the current values of `PlayerListData`, `TeamMarkers`,
`PartyMenuList`, and `VoiceChatAreaData` after subscribing. This is intentional: the upstream
`BSUIDataManager.Subscribe()` implementation only attaches the callback and does not invoke it for
the provider value already in the cache. Provider snapshots are replaced on every refresh, so a
previous world's auxiliary names cannot mask a fresh disjoint map/player roster. Same or
overlapping effective rosters preserve Server history, selection, and the session nonce. A newly
empty primary after a nonempty submission gets a bounded 60-second recovery window; repeated
empty updates do not restart it, and the independent 60-second relay confirmation lease is not
extended. The earlier lease expiry can therefore still clear unconfirmed state. Initial solo
binding is not delayed. Explicit MainMenu exits remain immediate. A disjoint nonempty roster,
or an empty roster after recovery expires, performs leave-before-rebind and clears only local
`server` rows. The next accepted roster
bind causes the relay to backfill that current room's recent history, which restores the `SERVER`
sub-tab and its available history after a world change without leaking the previous room.

## Widget resilience rules

The widget performs low-rate cursor polling. Three consecutive poll failures
mark the relay as disconnected, stop the poll timer, and schedule a reconnect;
a successful response resets the failure counter. Its event splitter is
string-aware, so braces or escaped quotes inside a JSON message body cannot split
subsequent events incorrectly.

The channel row is rendered once as static text. Rebuilding it on room changes
must call `renderSubTabs()` only; HUDButton overlays at the same coordinates are
forbidden because they duplicate and overlap the visible labels.

## Configuration — `FCM_PUBLIC_BASE_URL`

The in-game **link-required** system notice tells the player where to go to link their account:

```
LINK REQUIRED - visit <host>/link, sign in, and enter code: XXXX-XXXX (expires 10m)
```

That host is **not hardcoded**. It comes from `FCM_PUBLIC_BASE_URL` via `deriveLinkUrl()` in
`backend/src/services/relay/relayHandler.ts`, which strips the scheme and any trailing slash and
appends `/link` — so the notice shows a bare host, matching the in-game format.

| Var | Default | Purpose |
| --- | --- | --- |
| `FCM_PUBLIC_BASE_URL` | `https://falloutchatmod.com` | Canonical public base URL for this deployment. Controls the host shown in the device-link notice. **No trailing slash.** |

**Set it to `https://dev.falloutchatmod.com` on the hosted dev stack** (already wired in
`deploy/dev/docker-compose.yml`). Without it a dev-stack player is told to visit the *production*
site, where their dev link code does not exist — the code is issued against the dev backend.

Existing production deploys need no change: the default is the production site.

Covered by `deriveLinkUrl` unit tests in `backend/tests/relayHandler.test.js`.

## Production gate

`RELAY_PRODUCTION_ENABLED=false` is the default. In `NODE_ENV=production`, the
relay rejects connections until that setting is explicitly `true`. This makes a
reviewed backend deploy and an authenticated production handshake a prerequisite
to exposing the production endpoint; building a BA2 does not enable production.
When enabled, the relay caps frames at 8 KiB, allows at most five concurrent
connections per client IP, requires a first frame within 10 seconds, and limits
anonymous registrations to three per IP per minute.

The production deployment must set `RELAY_PRODUCTION_ENABLED=true` in the
production backend environment before distributing a production-configured HUD
package. This is an operational rollout setting, not a build-time default. Verify
the deployed backend health/logs and complete an authenticated production
`/relay` handshake before announcing the package; if the flag is absent or the
handshake fails, the HUD must remain undistributed.
Request/response sockets are closed after 250 ms of inactivity once their response
has been queued; this grace window preserves sequential frame reuse while ensuring
ZFE's separate `poll`, `send`, and world-control calls do not accumulate against
the connection cap. `subscribe` is the only operation that keeps a socket open.
Discord-originated feed messages receive the same relay cursor as HUD/WS messages,
so they are delivered live and included in subscribe-time history. On startup, the
backend idempotently assigns cursors to older chat rows that predate this contract
before accepting relay traffic.

## Verification

Run the widget/config anchor checks, its focused JavaScript parser tests, and the
backend relay tests listed in
[the widget build guide](../../../../game-mods/FCMBridge/hudmodloader-chat/BUILD.md).
Before a release, validate in game that the tab row is single-rendered after a
world transition, a message with JSON-looking text does not break later events,
and the reconnect state recovers after a temporary relay outage.


## Device HUD geometry (v2.10.61)

Linked, non-banned/non-muted relay clients may send on channel `server`:
`FCMCTL/1/LAYOUT/GET;requestId` or `FCMCTL/1/LAYOUT/SET;requestId;json`.
The JSON requires integer `x`, `y`, `width`, `height` within the HUD's 1920x1080
coordinate system (minimum 200x120). The pending sizing-controls change also accepts
optional integer `fontSize` (8–47), `inputHeight` (28–120), and `inputFontSize`
(0 for inherited sizing, or 8–47), `autoHideSec` (0–600), and boolean
`autoHideEnabled`. The enabled flag is independent of the remembered delay.
The optional appearance fields `bgColor`, `tabRowColor`, `inputBgColor`,
`borderColor`, `textColor`, `inputTextColor`, `senderColor`, `tabActiveColor`,
`tabInactiveColor`, and `promptColor` are integer RGB values (0–16777215);
`bgAlpha` is a finite number from 0–1. Unknown fields remain rejected, including
input width/alignment, channel-tag overrides, badges and emoji controls. Old geometry-only
records remain valid and leave the HUD's configured font/input settings unchanged.
For older xScal builds using relay layout fallback, deploy this backend extension
before distributing the updated HUD: older backends reject the extra settings
fields, so those relay saves would not persist. Relay payloads are capped at 1024 characters and
share the authenticated control rate limit. Invalid layout controls fail before
chat ingestion. The actor comes exclusively from the verified token.

Geometry lives on the active `hud_pairing_tokens.hud_layout` JSONB field, so it
survives world changes and game restarts and remains separate for each device.
Horizontal layout coordinates accept integers from `-960` through `2880 - width`,
allowing manual placement outside the centered 1920×1080 authored HUD frame.
Width remains 200–1920, height 120–1080, and y remains 0 through `1080 - height`.
Both widget and relay validators must support this envelope before negative or
extended-right layouts can be saved/restored through the older xScal relay fallback.
This changes validation,
not the wire shape or device ownership rules; it does not detect monitor dimensions.

Replies use private system events `FCMLAYOUT/1;requestId;json` (`null` when absent),
forwarded only to subscribers for that relay identity, including across replicas.
They are never saved as messages or bridged to Discord. ZFE's local settings store
is unchanged. Apply the idempotent migration before deploying the backend that advertises layout support.

The HUD sends relay layout controls only when `getAuthState.permissions.canSaveHudLayout` is true. Older relays omit this capability, so wrapping remains available while remote geometry persistence stays disabled. The extender must preserve this permission in its auth response. xScal 0.2.20 synthesizes an auth response without that permission; widget 2.10.136 instead saves F11 appearance locally with xScal's named `modStorage` API when available. Older xScal builds retain this permission-gated relay fallback. ZFE's local storage path is unchanged.

### HUD emoji status (2.10.74, 2026-09-08)

The current build restores styled native sprite rendering. The ZFE test was confirmed
working after correcting the global endpoint from Dev to Prod; its previous account
had no chosen name color. Check both ZFE configuration locations when switching targets.

`/emoji <name>` resolves locally into ordinary Unicode or custom Discord markup and
uses the existing authenticated outbox. Bare/unknown commands show local help. Custom
names override Unicode unless `unicode:` or `discord:` is specified. Raw message content
is preserved on the relay wire; rendering changes do not modify overlay behavior.

The current assets are native SWF sprites. The prior BitmapData/TextFieldEx
probe and bitmap cache were removed. Offline previews and compiled tests are not evidence
that images work in Fallout; readable fallback names are not guaranteed on all failure paths.
See [the HUD emoji test record](../../../testing/hud-emoji-status.md).
