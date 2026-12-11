# FCMChatWidget

FCMChatWidget is the optional HUDModLoader chat widget for Fallout 76. It uses ZFE or xScal's
native chat bridge and FCM's `/relay`. It is independent of the desktop overlay.

**Current 2.10.157 test candidate:** guild chat, the guild system, GUILD and PM main tabs,
and the xScal open-key release fix.
The top row is now FALLOUT 76 | GUILD | PM; the channel tabs (General, Trading, ...) show only
under FALLOUT 76. GUILD has CHAT / ROSTER / SETTINGS / DIRECTORY sub-tabs: guild chat (plain
text typed there, or `/c <message>` anywhere, goes to the guild), the roster with online
members and applications, the guild's settings and MOTD, and the directory with invites and
join/apply. `/guild <verb>` runs every guild action. Requires the matching backend (relay gate
2.10.156). On the xScal native input route, chat starts after the open key settles on
release so Fallout has time to process the full key press. Native testing remains pending. See
[Guild chat](#guild-chat) and [Guild system](#guild-system).

**2.10.159 test candidate:** guild and PM rows show the supporter star, name colour and tag
(PM rows also the guild tag) like public rows, and a successful guild send or PM no longer adds
a "sent" notice. See [Private messages](#private-messages) and [Guild chat](#guild-chat).

**2.10.158 test candidate:** PM-tab text is sent as a reply to the latest PM (`/re`), and PMs in
both directions show on every tab. See [Private messages](#private-messages).

**2.10.155 test candidate:** private messages. `/w <name> <message>` (also `/pm`,
`/msg`, `/whisper`) and `/re <message>` (`/reply`) send through the same governed PM
service as the overlay, so HUD and overlay PMs are one history. Received and sent PMs
appear in a new **PM** tab (last in the strip, unread count until opened); received PMs
are mirrored into General. Requires the matching backend (relay gate 2.10.155). See
[Private messages](#private-messages). Native testing remains pending.

**2.10.153 test candidate:** recovers automatically when the relay link goes
quiet, and lets xScal retry a dropped send once a relay receipt proves retries are
deduplicated (see `BUILD.md`). Native testing remains pending.

**2.10.152 test candidate:** adds a local native xScal caret when its
provider supplies UTF-16 `caretIndex`, while preserving native input ownership.
The existing ZFE/shared input path is unchanged. Native testing remains pending.
It also includes current Dev's adaptive
cooldown/retry handling and the 2.10.150 stationary-name continuation work.
All required local gates pass, including 93/93 Ruffle cases. The rebuilt DEV
archive is installed on desktop and MSI with verified backups and settings/login
cache files preserved. See the
[synchronization and installation record](../../../docs/testing/hud-dev-sync-2026-10-22.md).
Native stability remains pending.

**2.10.150 stationary-retention candidate:** all required local gates pass,
including 93/93 Ruffle cases. It is installed on both machines with verified
archives, backups, settings and MSI login; native stability remains unaccepted.
The preceding 149 accepts private replies on both providers without paint errors,
but still intermittently drops blue. 150 retains an already admitted exact visible
field/plate/entity/name while current eligibility and fresh private presence agree.
At 30 seconds it closes source acquisition without renewing the timestamp.
Hidden, recycled, renamed, ineligible or withdrawn fields retire, and expired
evidence cannot reacquire them. Context/generation, private submission deadlines
and backend authority are unchanged. Fixed source state and matching counts
diagnose other losses. See the
[complete policy](../../../docs/overlay/zfe/blue-nameplates.md).

**Previous 2.10.149 diagnostic candidate:** blue names target fresh private FCM peers in the
same confirmed Server room. Generic markers still require ready/non-test data.
A separate cosmetic source requires an actual post-bind host-domain push with
matching event/provider/cache envelopes and payloads, explicit unready/test
flags, validated unique uint/name scalar rows, current visible native ID/name
and safety eligibility, current private presence context/reset generation and a
push-only correlated source age below 30 seconds. The strict generic first-bind
snapshot can establish an initial bounded time; getters, frames and probes cannot
renew it. Numeric ID `0` is valid; the unassigned uint sentinel is excluded. Owned
envelope identity may be retained, with no row/payload/event retention. Stationary
push gaps can expire blue names. It changes no room/auth/lease/provider state.
The painter runs after vanilla redraw at RENDER priority `-10000`, checks the
full name-field visibility chain, avoids `SetIsDirty` during RENDER and removes
both hooks on teardown. Terminal HUD auth/link failures immediately retire private
presence and colors. The invalid private CharacterInfoData probe is removed.
Set `blueNameplates=false` in `Data/FCMChat.ini` to disable this optional feature.

The candidate renews confirmed HUD rosters every ten seconds, before the backend's
unchanged 30-second cosmetic evidence deadline. A frame/RENDER fault restores
vanilla colors and preserves still-valid source evidence for the next callback
to revalidate. It does not renew source age or revive expired leases or contexts.
Persistent numeric error counters, fixed hook/phase/clear reasons and bounded
source age are logged without identities or error text. Fresh 2.10.145 native logs
confirm repeated restore-phase error 1006 and gaps in private leases. The 2.10.146
painter uses `indexOf`/`splice` instead of the newer Flash `Array.remove` helper.
Private requests have a three-second minimum interval so timer jitter cannot skip
a five-second HUD renewal. Submission-based private TTLs and push-only source age
remain unchanged. All required local gates pass, including 93/93 Ruffle cases;
2.10.146 was installed on both machines with archive, backup and preserved-file
hashes verified. Its follow-up timing review finds that submitting a renewal can
reject a still-valid prior reply before polling it. The 2.10.147 candidate retains
at most four unexpired requests; only a newer accepted reply fences older replies.
Every reply keeps its own original TTL, and context/auth resets clear all requests.
All required 2.10.147 local gates pass, including 93/93 Ruffle cases, and it is
installed on both machines with settings and MSI login preserved. Both providers
pass twelve consecutive deferred redraws. Fresh 147 native acceptance now fails
on both clients with repeated 1014 and zero requests before painter binding.
The 148 compatibility candidate uses indexed in-place pending pruning, removing
the new local Array coercions found in compiled comparison, and adds fixed
request/timer phases. All required 148 local gates pass, including 93/93 Ruffle
cases (8.4 minutes), and its DEV ZIP verifies. The fresh native run fails with
zero requests and error 1014. See the
[2026-10-12 recovery investigation](../../../docs/testing/blue-nameplates-2026-10-12-recovery.md).

2.10.148 is installed on desktop/xScal and MSI/ZFE with both game processes
confirmed closed at replacement. Installed archives, prior-147 backups and all
provider/config/profile files verify; keybinds and MSI login are preserved. Fresh
148 native acceptance fails with zero requests and error 1014 on both clients.
The 149 experiment separates clock/session argument reads and the request's
pruning, queueing and encoding methods, with fixed call/entered phases and
bounded error/class diagnostics. Both focused provider tests pass, preserving
lease/room/source timestamps. All required final local gates pass, including
93/93 Ruffle cases, and 149 is installed on both machines with verified hashes,
backups, settings and MSI login. Native acceptance remains required. No named
missing class or native resolution is claimed.

Previous 2.10.144 verification and packaging passed: 31 pure suites, nine source/package
checks, empty compiler diagnostics and 93/93 Ruffle cases. Desktop/xScal and
laptop/ZFE previously used **2.10.144**, with exact archive and preserved-setting hashes
verified. Native acceptance remains pending. Historical 2.10.142 logs show eligible
visible-plate matches and identical sampled payloads, but reject the unready/test flags.
Bridge source **0.2.18** shares the painter and establishes cosmetic context
before its first binding/generic snapshot and fences cosmetic requests to the
current successfully saved export world. Its required local regression rerun passes. The distributed
DEV **0.2.10** ZIP is unchanged. No public release is claimed. See
[configuration and presence](../../../docs/overlay/zfe/blue-nameplates.md) and
[the evidence review](../../../docs/testing/blue-nameplates-2026-10-07-review.md).

The 2.10.144 follow-up review reproduced and fixed immediate link-notice
retirement and recovery after a failed subscription to the exact same manager.
Both providers also pass sealed UInt upper-range matching and explicit rejection
of conversation suffixes. Healthy bindings preserve source age; old pending
replies stay rejected after relinking. Native acceptance remains pending.

**2.10.136 test candidate:** xScal 0.2.17+ saves F11 appearance through its named
`modStorage` document, independent of the relay layout permission omitted by
xScal 0.2.20. `Data/FCMChat.ini` remains authoritative for keybinds; restart
Fallout 76 after editing it. Insert no longer opens chat through a stale named
action after `openKey` changes. The xScal DLSS/FSR Framegen Plugin also uses
Insert, so `openKey=PERIOD` separates the menus. ZFE storage is unchanged.
Native save/restore and input acceptance remain pending.

**2.10.134 release candidate:** `/event help` lists all 33 seeded event
shortcuts and names in private HUD feed rows, including Gearing Up (`/gu`).
`/help` points to `/event help` and `/mod help` without listing event names or
staff actions.
Type a shortcut such as `/sbq`
from General to announce in Events and its mapped Discord channel. Native
slash-stripped input (`event help`, `sbq`) works too. The backend applies the
same enabled-command list, General restriction, cooldown, and announcement
template as the overlay. Each line of `/help`, `/event help`, and
`/giveaway` help is a selectable feed row; with the editor open, Up/Down
scrolls through every line. The private result remains on the submitting HUD.
The release owner confirmed laptop typing, `/help`, an event shortcut, and a
giveaway command, including their expected feed and Discord results.

**2.10.130 test candidate:** `/help` adds a local command guide to the HUD feed.
It lists channel switches, hide, relink, emoji, giveaway, and staff moderation
commands. The native keyboard path's slash-stripped `help` also works. The
guide is visible only on the submitting HUD and scrolls with chat.
Giveaway entry confirmation and the creator's
"You can't enter your own giveaway" rejection appear as local `[Vault-Tec]`
rows in the HUD feed. They are visible only on the submitting HUD and scroll
with ordinary messages; no private reply is sent to the channel or Discord.
The automatic winner announcement remains a channel bot message visible to
everyone in that channel. Bare `giveaway` or `giveaway help` still adds local
instructions. The xScal/ZFE Ruffle scenario covers both private replies and
the winner row; fresh in-game confirmation is pending.

**2.10.129 candidate:** Giveaway announcements and winners appear in the selected
community channel. The HUD editor accepts `giveaway start/list/last/join/leave/stop`
with or without the leading slash. ZFE's terminal command receipt clears the
outbox. This version showed command feedback in the prompt below the feed.

**2.10.125 release candidate on Dev and Prod:** the source adds the author-supplied
xScal 0.2.18 native text session (`Input.BeginInput`, `PollInput`, `EndInput`) with
bounded full-text snapshots and SharedHUDTools fallback for older xScal builds.
The exact 2.10.125 BA2 was locally installed for testing; public release is pending.
An earlier 2.10.124 Escape test caused an immediate apparent game/UI freeze.
Two 2.10.125 Escape cancels completed with session release and later HUD input,
and the user reported responsive gameplay. The diagnostic build is not a proven
fix; it records bounded cancel cleanup and post-cancel UI/input liveness without
logging draft text. The cause of the 2.10.124 symptom is unknown.
The attached xScal test DLL
is not bundled with the HUD. See [build status](BUILD.md) and the worktree
`XSCAL-SESSION-INPUT-READINESS.md` for exact limits and remaining native checks.

**Previous local test candidate: 2.10.121 (native-unverified).** Received chat bodies are decoded
once from JSON before control handling, self-echo matching, and display. A sent message containing
quotes can therefore replace its pending row with the authoritative echo instead of leaving a
second copy that sorts below later messages. Pure Haxe checks and a compiled xScal/ZFE Ruffle
scenario cover the regression; fresh in-game confirmation is still needed. The candidate is
installed on the local Steam/Proton desktop for testing, with the background Server Bridge
removed from the active loader and archive lists. See [build and install evidence](BUILD.md) and
the [native check](../../../docs/testing/hud-recovery.md).

ZFE uses SharedHUDTools `TextEdit` for the host ControlMap text lock and `hotkeys.v1` for
supported configured actions when advertised. A missing host editor refuses entry rather than
using ZFE's `input.v1` or legacy native buffer without that lock.
xScal polls every supported configured physical binding through `Input.*`. The
author's 0.2.18 test build provides a native text session for controller-active
typing; older builds retain best-effort SharedHUDTools entry. On 2026-09-24,
the public [Nexus files page](https://www.nexusmods.com/fallout76/mods/4183?tab=files)
listed 0.2.18. The public DLL has not been byte-compared with the locally tested one.
It retains 2.10.116's behavior and keeps
accepted Server rows as an in-memory transcript across room changes, travel, expiry and MainMenu
for the current widget/game session. New messages and sends remain restricted to the currently
confirmed room. Restarting the game/widget starts a fresh transcript, and the existing configured
message cap still bounds memory. It also retains transition-only authenticated room diagnostics. The widget sends only fixed event/provider/source
labels, a bounded roster count and its build version; it never sends names, roster contents,
messages, IDs or tokens as diagnostic data. Consecutive duplicates are suppressed and each widget
instance is capped at 32 events. It also reserves Enter exclusively for editor submission, moves
the selected-link default to F8, and preserves/restores the last stable SharedHUDTools draft when
the host field transiently reports empty. The backend stores the matching privacy-safe roster/room decision
chain for 24 hours so incidents can be diagnosed without collecting client log files.

It retains 2.10.112's behavior: when retained Server history arrives
after the static feeds, the widget now uses each message's original relay timestamp to place the
overlapping rows chronologically in General. Replay older than General's loaded history horizon is
kept out of General, while the Server subtab retains the complete replay. Live Server rows remain
part of General. The candidate retains 2.10.111's bounded roster-visible `@self:` evidence;
authenticated identity and message attribution remain token-owned. Fresh native acceptance is
still required.

The candidate also performs a one-shot, shape-only inventory of every supported
BSUI roster surface after world startup. It logs provider/row field names and the
names of allowlisted identity-like fields, never their values, player names, roster
contents, tokens or messages. This is diagnostic evidence for determining whether
the live game exposes a stable account/team identifier; no such identifier is
assumed or transmitted until native evidence establishes its semantics.

2.10.117 uses ZFE's owner-scoped `input.v1` capture when both text-input and release-barrier
capabilities are present, keeping keyboard entry independent of a connected controller. Older ZFE
uses the existing SharedHUDTools compatibility path. xScal adds configured physical-key polling but
retains best-effort SharedHUDTools text entry. Simultaneous ZFE and xScal installations fail closed.
The historical 2.10.117 test-build gate results and hashes are recorded in
`CONTROLLER-TEST-MANIFEST.md`. That build was not published. Fresh native input acceptance is
still required before promotion of the current candidate.

**Current production release: 2.10.110 (2026-09-16).** Once an authoritative
self-echo or acknowledgement supplies the local sender's cosmetics, retained rows for the same
authenticated sender IDs are repainted with the current star, color and tag. Same-name rows from
another account remain untouched. This builds on 2.10.109's queue-retirement correction.
The final build passed the complete local HUD gate, hosted CI, and fresh native checks on the
desktop and MSI laptop. The final 2.10.110 ZFE 0.15.0 runs restored saved authentication and
history; Server-room binding appeared automatically on the desktop after the roster and relay
confirmation, without a message send. xScal native acceptance belongs to the 2.10.109 recovery
precursor, whose queue logic is unchanged in 2.10.110; compiled xScal coverage ran on the final
artifact. The website and Nexus packages contain the same tested BA2.

**Root-cause chain retained for maintainers.** Desktop ZFE startup, Server sends and one travel cycle
first passed on 2.10.107.
2.10.105 proved that the replacement decoder fails before method entry even on synthetic data.
2.10.106 restores the earlier widget traversal and map/team helper while retaining copied
observation timestamps, bounded reads, rejection of damaged lists, and newer session/history
safeguards. Native 2.10.106 now reads populated rosters without the previous decoder error,
but its startup auth check can precede ZFE's asynchronous handshake. 2.10.107 rechecks pending
auth on the normal event poll so Server joining no longer depends on first sending a message.
The existing auth and relay-confirmation gates remain mandatory. Fresh desktop ZFE logs confirm
automatic auth and Server binding without first sending a message, two Server-send echoes without
duplicate rows, and room continuity through one loading/fast-travel cycle. Later 2.10.109 tests
covered both xScal machines beyond the former queue-retirement failure boundary, and final
2.10.110 checks covered saved-auth restoration on both providers. This dated evidence does not
weaken the still-required room confirmation, roster freshness, hop, MainMenu, or lease gates.
The rejected unified decoder remains diagnostic-only. The invisible bridge remains
on its separate 0.1.6 decoder. See [build status](BUILD.md).

**Previous candidate: 2.10.102 (2026-09-15).** Same-server fast travel preserves the Server tab,
history, and session when the effective roster is unchanged or overlapping. Full map/player
snapshots take precedence over auxiliary nearby/team lists. A transient empty primary waits
up to 60 seconds without extending the existing relay confirmation lease. Main-menu exits,
disjoint nonempty rosters, and expired observations/confirmations still clear stale room state.
An empty map now permits a populated player/public-team fallback that overlaps the prior roster;
disjoint cached fallback names and nearby-only lists cannot override that empty primary.
Native 2.10.102 with xScal 0.2.16/hosted Dev passed history, General/Server send echoes and room
continuity through two loading transitions. The map stayed populated, so the exact empty-map
fallback was not established by that run. That build was subsequently retained **inactive** for the
separate FCMServerBridge test; the desktop is now testing the visible widget again. See the
[acceptance record](../../../docs/testing/hud-xscal-acceptance-2026-09-15.md).

ZFE sends and Server-room controls correlate the
provider's immediate `queued` request ID with the later `chat.send.accepted` or
`chat.send.failed` event. The receipt decoder now uses the bundled bounded `FcmJson` reader;
Fallout's GFx host does not expose the native Flash JSON global that made the same decoder appear
healthy in Ruffle. A source gate prevents that dependency from returning. The delayed six-row
renderer and row reuse remain unchanged.

Up/Down selects a visible message row while chat owns
the editor. The selected row has a configurable outline and translucent fill; users can change
`Selected message` under F11 → Customize → Colors, or set `selectedRowColor` in `FCMChat.ini`.
`activateLinkKey` (F8 by default) opens that row's
first HTTP(S) link through ZFE's capability-gated browser-v1 service. Full URLs remain literal
and selectable. ZFE validates HTTPS, owns consent and opens the system browser; absent capability
or current xScal retains readable links. No Flash `getURL`, relay or desktop fallback is used.
See [browser links and site allowances](../../../docs/overlay/zfe/browser-links.md) for the
configuration fragment, lifecycle, test coverage and native acceptance requirements.

For stability, automatic Server-room roster/leave controls use a capability gate. Current ZFE
builds advertise `zfe-chat-async-control-v1` and bind through that non-blocking path; older ZFE
builds remain fail-closed because their synchronous call can stall Fallout's UI thread for the
native timeout. xScal binds through its asynchronous `chatInterface` path.
From 2.10.94, ordinary ZFE sends are also accepted only when runtime info advertises
`zfe-chat-async-send-v1`; older synchronous builds show an update-required message instead of
allowing a stalled network call to block Fallout's Scaleform thread.

The feed builds delayed row batches in a hidden
snapshot and swaps them into view only after positioning is complete, preventing the overlapping
intermediate frame seen as a white flash. Windows 10 xScal measurements showed that the former
32-row work slices still occupied 32-65 ms of a frame, so rebuilds now process six rows per timer
turn while the last complete snapshot remains visible. The xScal/SharedHUDTools input path also records
privacy-safe editor metadata (length, caret, selection, focus, and maximum length) while an edit is
open. The single BA2 uses the visible SharedHUDTools editor with both providers and enables its
public TextField selection/caret behavior. It retains the active draft only in memory: if Enter
removes the host field but HUDModLoader fails to deliver its submit callback, a short watchdog
submits that draft once and releases the editor state; other sustained focus loss cancels and
re-arms Insert. Draft content is never logged. Provider detection keeps
ZFE native input as a fallback and prevents xScal from receiving ZFE-only calls. Source validation is complete;
fresh 2.10.85 in-game validation on both providers is still required. The preceding 2.10.84
production-target BA2 was validated locally with xScal for visible multi-character editing and
frame-budgeted message refresh; 2.10.85 is installed with xScal for final Delete-key acceptance.
This is not a claim of publication or hosted CI success.
See [BUILD.md](BUILD.md) for reproducible checks and installation, and the
[HUD documentation index](../../../docs/overlay/zfe/README.md) for owning guides.

## Feed and sends

General combines General, accepted Server rows from every room visited during the current
widget/game session, Trading, Events, Infests, and Raids. Each message retains its original
channel tag and canonical identity. Other tabs filter the same bounded history. Sending from
General targets `global`; no messages are copied or rebroadcast. Unknown, private, and system
channels are excluded. Leaving a room clears membership authority and room-scoped replay
identity, but retains already accepted Server rows as display-only session history; a new room's
authorized history appends to that transcript. A new widget/game session starts empty.

Replay rejection runs before pending-send matching. Retained canonical rows remain a duplicate
guard after cache eviction. A known ACK ID cannot match a different event through a same-body
fallback. Missing-ID compatibility matching is bounded and unique-only; ambiguous repeated sends
are not guessed together. Read-back mode preserves scroll position and counts new visible rows.

A pending own row is painted before a deferred native send call. Authoritative ACK/event data
reconciles that row once, including server-provided cosmetics. With negotiated retry support,
transient failures keep a bounded queued row; terminal failures remove it. The same local request
ID is reused for retries, with SERVER room pinning. See
[retry safety](../../../docs/overlay/zfe/hud-send-retries.md).

Initial history contains up to 15 messages per static channel and 50 from each freshly confirmed
SERVER room; the existing configured message cap bounds the retained session transcript. The
widget drains the up-to-125-event snapshot over multiple native polls. Empty/lost queues trigger
bounded authenticated recovery; SERVER history waits for a fresh room bind.
Account identity comes from the public HUD account handle, not a local character label or the
`Wanderer` placeholder. Limited identities see a pinned link code and cannot send.

## Provider and input contracts

`../FcmNativeApi.hx` discovers already-exposed objects, preferring a validated xScal
`chatInterface` when both providers are present. ZFE requires a positive chat capability response.
xScal requires chat methods and checks its optional runtime response when present. ZFE gets JSON
strings; xScal gets ActionScript objects or no arguments according to the selected method. Its
generic callback is separate from chat transport.

SharedHUDTools owns the main text editor and balances its game-control lock. A legacy ZFE input
fallback is retained; the widget does not dispatch ControlMap lock events itself. The public ZFE
`input.v1.*` text-session and `hotkeys.v1.*` APIs are different contracts and are not implemented
by renaming FCM's compatibility calls. See the [provider guide](../../../docs/overlay/zfe/modder-guide.md).

The shipped key map is `openKey=INSERT`, `channelNextKey=NextPage`, `channelPrevKey=PrevPage`,
`scrollUpKey=Up`, `scrollDownKey=Down`, `scrollBottomKey=`, `activateLinkKey=F8`, and
`hideKey=DELETE`. Insert opens chat; Enter sends a non-empty draft and, when it is the configured
link key, opens a selected link from an empty draft. Escape cancels. A custom link key acts only
while the OpenChat-owned editor is active and a link row is selected; it is inert during gameplay.
A missing host callback cannot leave Insert permanently latched. Provider-level physical keys are
registered from the active profile only: reloading/reapplying a profile unregisters the previous
set before installing the replacement set. Both providers include the configured open key in the
physical registration set. ZFE also updates its dedicated native watcher when that watcher accepts
the token; arbitrary mapped keys such as F12 continue through `Input.*` when it does not.
Page Up/Down switch channels while idle or editing. Up/Down moves the highlighted row selection
only while chat owns the visible editor and keeps it in view. The blank newest value leaves
Home/End as game controls.
Delete hides while idle, while `/hide` and the F11 menu also hide the feed. `KEYBINDS.txt` covers aliases,
rebinding, physical polling, and ZFE config precedence.
The default `hideKey=DELETE` hides only while input is idle. While either
provider owns an editor, Delete remains a text-edit key and cannot close or hide the widget.
xScal's numeric `Input.*` operations require Boolean results; ZFE's compatibility decoder also
handles its legacy envelopes. Registration does not promise gameplay suppression.

Slash shortcuts include `/g`, `/t`, `/e`, `/i`, `/r`, and `/s`; `/w` and `/re` send private
messages (see [Private messages](#private-messages)); `/help` adds a
private command guide to the feed, `/hide` hides it, and `/relink` requests the provider's supported credential reset. Reset failure
must not claim a new identity. `/emoji` searches/sends bundled emoji. Staff-only `/mod` commands
resolve visible targets to immutable IDs and repeat permission checks on the backend. See
[staff commands](BUILD.md#staff-moderation-commands).

## Private messages

2.10.155 adds private messages (PMs). `/w <name> <message>` (aliases `/pm`, `/msg`,
`/whisper`; quote a name with spaces) and `/re <message>` (`/reply`, last partner sent or
received) are sent on the General transport and intercepted by the relay, which resolves the
name exactly (case-insensitive) against the names FCM shows in chat and sends through the
governed PM service: linked users only, no self-PM, blocks, mutes, rate limits, automod and the
255-character limit all apply. A PM never enters a public channel, Discord or any public feed;
the outcome arrives privately on the `g=` feedback carrier and shows on the visible tab. Because
the native editor can eat the slash, bare `w`/`whisper` (with a name and text) and `re`/`reply`
(with text) are accepted too; bare `pm`/`msg` stay ordinary chat. `/r` remains Raids.

Delivery is a private `system` event with the FCMHUD/1 carrier keys `pm=in|out`, `pn=<peer>` and
`ph=1` (history), followed since 2.10.159 by the shown player's cosmetics in the public-row keys
(`n`, `s`, `c`, `gt`, `gc`, `t`), sent only to PM-capable widgets (2.10.155+) of the two participants; up to 20
recent PMs are backfilled before HISTORY-DONE. The PM carrier is checked before every other
system intercept, so PM text can never act as a control or link notice. PM rows are stored once
on the local `pm` view (slug index 6, last tab) and rendered as `[PM] Name: text` (received) or
`[PM] To Name: text` (sent), whole row in the whisper colour `#E38AFF` (since 2.10.159 a
supporter's name keeps their name colour, with their star and tags before it). Since 2.10.158 PM rows
in both directions also show on every other tab (`FcmCommand.recordVisible`); before, only
received PMs were mirrored, into General. The tab label shows a local unread count of live
received PMs, e.g. `PM (2)`, cleared when the PM tab is shown; backfilled history never counts.
Since 2.10.158 plain text on the PM tab, or `/p <text>` from any tab, is sent as
`/re <text>` (`FcmPrivateMessage.replyCommand`), a reply to the latest conversation; before, it
stayed local. Pure logic lives in `FcmPrivateMessage.hx` and `FcmCommand.hx`
(`test-private-message.hxml`, `test-command.hxml`); Ruffle covers it with the `pm` and
`pm-legacy` scenarios. Wire contract: [protocol spec](../../../docs/overlay/zfe/native-chat-relay/protocol-spec.md).
Since 2.10.156, PM is a main tab rather than a channel tab (see below).

## Guild chat

2.10.156 matches the overlay's tab layout. The top row has three main tabs, **FALLOUT 76 |
GUILD | PM**, with an outline around the active one. The channel tabs (General, Trading,
Events, Infestations, Raids, Server) appear on the second row only under FALLOUT 76; under
GUILD that row shows the guild as `[TAG] Name` (or `NOT IN A GUILD`), and under PM it shows
the `/w` and `/re` syntax. Bare `g`/`t`/`e`/`i`/`r`/`s` select a FALLOUT 76 channel, bare `c`
opens GUILD and bare `p` opens PM. Next/previous tab order is the FALLOUT 76 channels, then
GUILD, then PM.

`/c <message>` sends to the player's guild from any tab, and plain text typed on the GUILD tab
is sent as `/c <text>`. Both go through the relay's command path to the same guild chat service
as the overlay and website, so membership, mutes, automod, length and rate limits apply and the
text never reaches a public channel. The outcome arrives privately on `g=`. Channel-only
commands typed on GUILD are refused locally with a hint to switch to a FALLOUT 76 channel.

Delivery is a private `system` event with the FCMHUD/1 carrier keys `gm=in|out`, `gn=<sender>`
and `gh=1` (history), sent only to guild-capable widgets (2.10.156+) of current members who have
not blocked the sender. Subscribe and resync first send a membership marker
(`gs=1;gst=<tag>;gsn=<name>` or `gs=0`, body `FCMCTL/1/GUILD-STATE`) and then up to 12 recent
guild rows before HISTORY-DONE; for these widgets the PM backfill is 12 and the Server window
25, keeping the snapshot within xScal's queue. Guild rows are stored on the local `guild` view
(slug index 7) in the guild colour `#5FD3A5`, mirrored into General as `[Guild]`, and counted as
unread until the GUILD tab is shown (backfill never counts). With no guild, opening GUILD shows the
directory and a `/c` or plain-text send is refused locally with a notice. Before any marker arrives
(older relay) GUILD stays reachable by `c` and the main row as chat only but is skipped by
next/previous. Pure logic lives in `FcmGuildChat.hx` and `FcmCommand.hx` (`test-guild-chat.hxml`,
`test-command.hxml`); Ruffle covers it with the `guild` and `guild-legacy` scenarios. Wire contract:
[protocol spec](../../../docs/overlay/zfe/native-chat-relay/protocol-spec.md#guild-chat-widget-v210156).

## Guild system

The GUILD tab's second row is the overlay's guild sub-tab bar. A member sees
`[TAG]   CHAT   ROSTER   SETTINGS   DIRECTORY`; a player in no guild sees
`NOT IN A GUILD   DIRECTORY`. The relay's marker key `gp` adds a badge: pending applications on
ROSTER for an Officer or the Guild Master, pending invites on DIRECTORY for a player in no guild.
Bare `c` opens CHAT for a member and DIRECTORY otherwise (and returns there from any other
GUILD view). Next/previous walks the FALLOUT 76 channels, then GUILD's views in order, then PM;
previous from PM lands on DIRECTORY.

ROSTER, SETTINGS and DIRECTORY are rendered by the relay from the same `guildService` data as the
overlay and arrive as private `FCMGUILDVIEW/1;` events (up to five parts per view, each view reassembled
separately by snapshot). The roster shows members with online state and rank and, for leaders, applications;
settings shows the description, rank, recruitment, member cap, colour and MOTD; the directory
shows invites, the player's applications and up to 20 guilds by activity with the action the
player can take. Each view ends with the commands the player's rank may use. Opening a view asks
the relay for it; the last copy stays on screen until the fresh one arrives, and every marker
(the relay re-sends it after any guild event, changed or not) refreshes an open view at most every
three seconds; a marker inside that window schedules one refresh at its end. An older snapshot of
a view never replaces a newer one. After the first marker only markers change membership. Up/Down scroll the open view
a line at a time. View events never become chat rows.

`/guild <verb> ...` (or `.guild`) runs any guild action from any tab: `roster`, `settings`,
`directory`, `find <text>`; `join`, `apply <TAG> [message]`, `withdraw`, `accept`, `decline`,
`create <TAG> <name>`; `invite`, `kick`, `promote`, `demote`, `transfer`, `approve`, `deny`
`<name>`; `motd`, `desc`, `rename`, `tag`, `recruit`, `cap`, `color`; `leave`, `disband`, `claim`.
Leaving, disbanding, claiming, kicking and transferring need a trailing `confirm`. The relay
answers privately; with a view open the answer shows above it, otherwise as a `[Vault-Tec]` row.
`/guild` or `/guild help` shows the command guide locally, in lines of at most 40 characters;
moderators also see a MODERATORS section. The emblem stays an overlay/website
setting. The widget never sends `/guild` before the relay's marker has arrived, because an older
relay would publish it as chat; it shows a notice instead. Pure logic lives in `FcmGuildChat.hx`
and `FcmGuildViewAssembler.hx` (`test-guild-chat.hxml`); Ruffle covers it with the
`guild-system` scenario. Wire contract:
[protocol spec](../../../docs/overlay/zfe/native-chat-relay/protocol-spec.md#guild-system-widget-v210156).

**Moderators.** A staff HUD outside a guild receives that guild's live messages as observed rows
(`gm=obs`, label `gt`). They are stored on the `guildobs` slug and shown only in General as
`[TAG] sender`; they never count as unread or change membership. `/guild mute <TAG>`,
`/guild unmute <TAG>` and `/guild muted` manage the moderator's server-side mute list, which stops
those rows. The `guild-system` scenario covers observed rows and mute.

## Rendering and customization

Each row has a full-width native multiline plain-text field with `TextFormat` ranges for channel,
name, body, and staff reference. A supporter star and bundled emoji sprites share the row's
coordinate basis. Placement measures layout bounds and reserved slots after wrapping; it does
not require global transforms when the fields and decorations already share a parent.

The styled baseline survives optional emoji failures. Known Unicode/custom emoji use bundled
static vector sprites; unsupported custom emoji fall back to readable names. No remote emoji
images or GIF playback are loaded. Delayed row slices check their generation and catch their own
failures; fallback invalidates pending work. Flash/JavaScript tests do not establish GFx behavior.

Burst traffic (poll batches, optimistic echo, ACK reconciliation) coalesces into one deferred
render per tick; tab switches, resizes, and config changes still render immediately. Rows are
matched by key: rows the ring buffer trimmed from the head are skipped, every following row up to
the first changed one is reused, and only changed or new rows are constructed (2.10.154; earlier
builds rebuilt the whole feed whenever any committed row changed or the head was trimmed).
The visible prefix stays attached to the committed layer throughout delayed construction and is
reparented only at the synchronous commit edge, so cancellation cannot blank the old snapshot.
Reuse keys include every rendered message/cosmetic/delivery field plus moderation and theme state.
Rows take a single build pass (plain bodies skip the emoji planner via a fast prefilter),
`TextFormat` objects and font measurements are cached per font size, staging layers and the
slice size adapts within 4-12 rows to hold the per-tick UI budget. Only one slice timer can be
live, and its listener is removed on completion, cancellation, failure, or teardown. Pure planning
helpers live in `FcmFeedPlan.hx`/`FcmRenderCoalescer.hx` with
`test-feed-plan.hxml` coverage.

xScal polls its local event queue every `xscalPollMs` (default 1000 ms); ZFE keeps `pollMs`
(5000 ms) because each ZFE poll is a new wss handshake. Once a minute the log records a `perf`
line from `FcmPerfWindow.hx`: polls and their time, render turns, rows built versus reused, the
longest frame gap, and frame gaps of 50 ms or more (gaps over 2 s count as pauses).

F11 → FCM → Customize changes position, independent panel dimensions, feed/input text size, input
height, backgrounds, text colors, opacity, and auto-hide. Input width/alignment follow the panel.
Server-resolved user colors override the default local sender color. Timestamps are not shown;
channel colors/tags, badges, emoji, and available/default channels are not appearance controls.
See [CUSTOMIZATION.txt](CUSTOMIZATION.txt) for active/retired INI keys and saved-setting precedence.

Type a bare channel letter (`g`, `t`, `e`, `i`, `r`, `s`, or `p` for PM) and press Enter to select
that tab without sending a message. Prefix a message with `/t`, `/i`, or another
channel command to send there while keeping the selected tab. For example,
`/t looking for plans` sends to Trading while you remain on General. Prefixes without
a message neither navigate nor send. Dot forms and full-name aliases are accepted.
Plain messages target the selected tab. No setting is required. Server selection and
sends require a confirmed current room; unavailable Server sends never fall through.
See [KEYBINDS.txt](KEYBINDS.txt) for the channel mapping and examples.

ZFE stores F11 settings in vendor-scoped storage. xScal 0.2.17+ saves appearance
locally in its named `fcmchatwidget-layout-v1` document. Older xScal builds use
the permission-gated relay layout fallback. The separate optional Server Bridge
uses a different named document and remains independent of visible HUD storage.

## Browser HUD simulator

HUD 2.10.121 removed the failed xScal direct-TextField experiment and restored
SharedHUDTools as the xScal text editor. The isolated 2.10.125 branch uses the
new 0.2.18 native text-session callbacks when available, retaining SharedHUDTools
for older xScal builds. ZFE routing is unchanged. The candidate remains
unpublished while its final packages and dependency evidence are reviewed.

`simulator/` provides the non-game M0 smoke runner. It renders the exact normalized production SWF
with pinned, self-hosted Ruffle and verifies browser key delivery with Playwright:

```bash
cd simulator
npm ci --ignore-scripts
npx playwright install chromium
npm test
```

Playwright owns the loopback Vite process and closes it after the run; the test also removes the
Ruffle player in `afterEach`. Generated SWFs, copied runtime files, screenshots, video, and reports
are ignored. The default mode is the production artifact. A second browser test replays a sanitized
contract captured from the Nexus xScal 0.2.16 DLL (hash and supported runtime included), without
loading or redistributing that DLL. `?mode=harness` is an experimental
rendered contract-host spike based on the released xScal behavior, not fork additions, and is not
acceptance evidence because Ruffle 0.6.0
currently does not expose the compiled AVM2 callbacks. See
[the automation plan](../../../docs/testing/hud-automation-plan.md)
for the fidelity boundary and real-game tier.

The ZFE simulator contract identifies as 0.15.0 and retains the asynchronous chat capability gate
required to prevent synchronous network work from blocking Fallout's Scaleform thread.

To collect a sanitized contract trace from a game session you launched yourself, use
[`native-capture/Capture-HudSession.ps1`](native-capture/README.md). The collector fingerprints the
active artifacts and tails only fresh xScal/ZFE diagnostics; it never owns or stops Fallout.

## Files

| File(s) | Purpose |
| --- | --- |
| `FCMChatWidget.hx` | Widget lifecycle, input, native relay integration, rendering |
| `FcmCommand.hx`, `FcmHistory.hx`, `FcmEcho.hx`, `FcmOutbox.hx` | Channel/command, replay, echo, retry guards |
| `FcmConfig.hx`, `FcmHudLayout.hx` | INI settings and optional per-device persistence |
| `FcmRenderGeneration.hx`, `FcmFeedText.hx`, `FcmEmoji*.hx` | Delayed rendering, styled text, bundled emoji |
| `FcmFeedPlan.hx`, `FcmRenderCoalescer.hx`, `TestFcmFeedPlan.hx` | Pure render planning (coalescing, prefix reuse, slice budget) + tests |
| `FcmPerfWindow.hx`, `TestFcmPerfWindow.hx` | Once-a-minute timing summary (polls, render turns, frame gaps) + tests |
| `FCMChat.ini`, `FCMChatWidget.ini` | Package configuration templates (no loader file; HUDModLoader 72+ registers the widget) |
| `build.hxml`, `normalize_swf.py`, `emoji/` | Haxe build, FWS normalization, bundled sprite data/licenses |
| `package.py`, `test_package.py`, `test-*.hxml` | Target/provider/distribution packaging and checks |
| `FCMChatWidget.swf`, `FCMChatWidget.ba2` | Generated local artifacts; verify decoded payload equality |
