# Drop-in Server bridge: one room across HUD and overlay

**Published bundled release: FCMServerBridge 0.2.19**, included with Overlay 1.4.3
on 2026-10-23. **FCMServerBridge 0.2.20** (2026-11-20) replaced it inside the
published Overlay 1.4.4 download ZIPs on the owner's instruction, before native
acceptance. It adds the self-alias/evidence-sequence recovery changes (including
#631). Those export fields need the Overlay 1.4.4 reader; Overlay 1.4.3 rejects
them. See the
[release readiness assessment](../../deployment/hud-bridge-release-readiness-20261103.md)
for the compatibility proof, test status and publication gates.

**Unreleased source candidate: FCMServerBridge 0.2.21** (2026-12-07) addresses
repeated "Server bridge is not connected" drops while the player is still in a
world. See [in-world evidence continuation](#in-world-evidence-continuation-0221).
It is not built, natively accepted or pinned for release; 0.2.20 stays published.

### Historical 0.2.8-0.2.18 release and candidate evidence

FCMServerBridge 0.2.8 was published as a separate, optional
HUDModLoader child and was installed locally with xScal 0.2.17 for a bridge test.
The distributed DEV 0.2.10 candidate retains 0.2.9's unchanged-roster xScal write
coalescing and adds an optional [blue-name cosmetic receiver](blue-nameplates.md).
Source candidate **0.2.18** shares HUD 2.10.150's acquisition/continuation policy
for already admitted visible nameplates under fresh private presence. Source
acquisition still expires at 30 seconds; hidden, recycled, ineligible and withdrawn
associations retire, and expired evidence cannot reacquire them. Timestamps,
private TTLs and room/export authority remain unchanged. Required regression
gates pass, including the complete 93-case Ruffle suite; native acceptance remains
pending. It retains HUD 2.10.149's bounded correlated observations,
deferred redraw handling and transient paint recovery with persistent numeric
error/clear diagnostics. Paint cleanup uses GFx-compatible `indexOf`/`splice`;
private requests allow three-second renewal headroom without changing submission
deadlines or source age. At most four unexpired same-context replies can overlap;
a newer accepted reply fences older ones, and resets discard every request.
The 149 request experiment separates pruning, queueing and encoding into small
methods with fixed call/entered phases after the fresh 148 native request failure.
It establishes the cosmetic presence context before
binding the painter's first snapshot, and requires that the current world matches
the last successfully saved active export before requesting cosmetic presence.
Pending pruning now uses indexed `splice` operations, with fixed request phases,
after native 147 error 1014. Native compatibility remains unverified.
The previous local 0.2.12 rebuild passed pure/export/package checks and the complete
93-case provider harness, including startup and hop regressions. This automated
evidence does not accept native game behavior. The existing DEV 0.2.10 ZIP and
public 0.2.8 release remain unchanged. The preceding 0.2.17 local pure/package and complete
93-case provider rerun passed. Neither new
candidate is published or native-accepted. Its new artifact must pass the full native
room, travel, and lag checks before updating the release packaging hash lock.
That local installation is not native acceptance: the full ZFE/xScal mixed-client,
room/message/travel matrix remains pending. Do not coinstall it with the visible
FCMChatWidget. The 0.2.6 investigation below is historical candidate evidence.
0.2.6 is fully input-silent: it registers no SharedHUDTools instance, loader menu, hotkey,
editor, or `HUDMod::UserEvent` listener. Provider/export status remains available through the
scoped export and privacy-safe provider logs. Mixed ZFE/xScal installs fail closed.
The PROD candidate BA2 SHA-256 is
`6a2bdb18ee53fc5be3c69a7842d246dca665bdb55cabfacd2844a100bcff9495`; its package and complete
Ruffle provider matrix pass. This is automated evidence only, not native acceptance.
The earlier laptop 0.2.3 native ZFE export recovery was verified on 2026-09-17; that evidence
does not accept the rebuilt 0.2.6 artifact. Provider discovery is now strictly read-only:
the bridge never creates or repairs xScal's provider-owned `__SFCodeObj` callback surface.
0.2.4 selects a fresh local-player name from the same accepted roster source for exported
`ownName`, falling back to `AccountInfoData`. This changes grouping evidence only; overlay
authentication and account attribution remain authoritative. Full mixed-client
room/message/travel acceptance remains pending.
The 0.2.2 laptop screenshot showed `__SFCodeObj parse E1014` with a fresh roster.
0.2.3 uses the unchanged visible HUD's bounded `FcmJson` reader for both runtime-info
and write acknowledgements. `success:true`, the storage capability and `status:saved`
remain required at their respective boundaries; malformed/oversized replies fail closed.
No visible HUD, roster or authentication architecture changes are needed for this correction.
The laptop 0.2.1 attempt still reported provider pending and no confirmed storage route.
0.2.6 reports discovery, native-call, JSON-parse, capability, and lifecycle failures only through
the scoped export and privacy-safe provider logs. These contain fixed reasons and numeric error
IDs only; no raw payloads or extra native calls. Keep all
capability/readiness checks and the existing visible-HUD architecture unchanged.
The earlier desktop/xScal 0.2.0 export result does not accept the released 0.2.8 artifact.
See [checks, deployment and installed hashes](../../testing/bridge-drop-in-acceptance-2026-09-16.md).
Native acceptance must be recorded separately. Earlier native-network/link-code
results do not accept this storage path.

## Install and authentication

See the [overlay channel customization and bridge safety review](../subtab-customization-and-bridge-review.md)
for the current local review, residual roster trust limitation, and pending native
performance acceptance. Channel visibility/default controls affect only the overlay.

Install the bridge BA2 through normal HUDModLoader archive/registry configuration
(HUDModLoader 72 or newer is required and already lists `FCMServerBridge` in its default
registry, so the package ships no loader file; the archive list alone decides whether the
bridge or the visible widget loads),
then sign into the matching desktop overlay only. No bridge login, linking code,
pairing operation, helper process or extra service. Follow the package
[INSTALL template](../../../game-mods/FCMBridge/hudmodloader-bridge/INSTALL.template.txt).
Never coinstall the visible widget, legacy FCMBridge and background bridge.

ZFE requires `zfe-storage-v1`; xScal requires its runtime marker and callable
named `modStorage.load(name)` / `save(name, document)` on xScal 0.2.17 or newer,
with the registered `modStorage` contract retained only for older xScal builds.
Named storage allows the bridge and another HUDModLoader child such as Improved
HUD to keep independent JSON documents. The bridge writes only
`fcmserverbridge-dev` or `fcmserverbridge-prod` and never calls `register()` on
0.2.17+. The visible FCM HUD uses its separate `fcmchatwidget-layout-v1` named
document for appearance on xScal 0.2.17+. Storage adapters remain independent of
native chat. In candidates 0.2.10 and 0.2.12 a separate optional receiver uses native chat
only for private cosmetic presence, without changing desktop authentication,
room coordination, exports or Server sends. It is never coinstalled with the HUD.
For blue names on ZFE, install the package's FCMServerBridge TextChat fragment
and preserve matching global Endpoint overrides. For xScal, merge the package's
`[Chat] enabled=true` and `relayEndpoint` settings. Omitting/disabling native chat
keeps the export-only Server bridge working. Install exactly one provider.
0.2.1 also checks ZFE's legacy `BRG_OBJ.call` fallback, after the modern aliases,
on the scope/parents/movie root/global. It must positively advertise `zfe-storage-v1`;
missing, malformed, failed or throwing probes never enable writes. This restores
discovery compatibility with the existing HUD without reusing its chat/auth APIs.
The privacy-safe storage diagnostic identifies the confirmed alias; it is not evidence
of a successful write or backend room confirmation by itself.

The optional mod is explicit opt-in. The overlay never installs it, edits game files,
reads game memory, injects code or scans ports. It reads only bounded provider export
files for the locally detected game. Without an installed bridge, normal overlay
chat remains independent of extenders.

## Shared room contract

Peer departure preserves the survivor's canonical room and history while its
roster session remains live and unsplit. See [room continuity](../../realtime/server-room-continuity.md)
for generation, expiry and split boundaries.

Native HUD ROSTER controls and authenticated desktop `bridge:observe` enter one
room coordinator and the same `worldRosterService`. Provider and UI type are not
room namespaces. Account and roster-visible self names are normalized identically for
roster evidence; neither authenticates an account or changes message attribution.

Mutual roster sightings establish a shared canonical `r:` room. No authoritative
Fallout world ID is available. One-sided/missing sightings can leave players in
separate rooms until evidence converges. Never merge without evidence to hide this
limitation. The existing matching algorithm can re-root rooms as components merge;
pre-discovery solo-room history is not migrated.

Both transports use the same room history and `serverMessageService`: moderation,
account attribution, publication and canonical `server:<room>:<sequence>` IDs.
History/live/self-echo merge by ID, not message text. General is a view of canonical
Server rows, not another publication destination. Server messages do not enter
static General or Discord. When a previously visited room restores retained history,
the Server subtab keeps the complete replay. General includes only replay rows whose
original timestamps fall inside the static feed history currently loaded there, in
timestamp order, so an older room backlog does not replace the current General view.

## Local export contract

An opt-in [local native transport prototype](native-transport-prototype.md) tests a single
discovery write plus xScal roster transport. It is disabled in production and packaged overlays;
the published bridge continues to follow the file contract below.

| Provider | Exact primary export |
| --- | --- |
| ZFE | `Data/ZFE/Storage/FCMServerBridge/{dev|prod}-state.json` |
| xScal | `Data/modsdata/fcmserverbridge-{dev|prod}.json` |

ZFE's documented `Documents/My Games/Fallout 76/ZFE/Storage` and
`LocalAppData/ZFE/Storage` fallback roots are also supported (note the space in `Fallout 76`).
Dev/Prod is compiled into the SWF and validated by the desktop and backend.
See maintainer contracts: [ZFE scoped storage](https://www.nexusmods.com/fallout76/articles/254),
[xScal modStorage](https://www.nexusmods.com/fallout76/articles/262),
[xScal runtime marker](https://www.nexusmods.com/fallout76/articles/259).

Schema 1 exports:

- `environment`, `provider`, `build`, `sessionId`, `worldGeneration`.
- Monotonic `sequence` for writes, `observationSequence` for fresh roster evidence.
- `state`: active / holding / inactive; `observationAgeMs`.
- `ownName` from the fresh selected roster source when available, otherwise AccountInfo,
  plus at most 24 roster `names`; each is at most 64 characters.
- Unreleased recovery work adds optional `ownAliases` (at most four sanitized local self labels)
  and the fixed-enum `rosterSource`. New readers accept older schema-1 documents without these
  fields. Update the backend and desktop overlay before installing a bridge that emits them;
  older desktop readers reject additional fields. This change is not yet released or native-accepted.

Self-name, self-alias and selected-source changes advance `observationSequence` while retaining
the selected roster's actual age. Holding preserves the entire preceding observation, including
its self name and aliases; it cannot publish changed identity evidence with an old sequence.
Self aliases come only from current AccountInfoData and fresh, unblocked local-player rows.
They help reciprocal roster matching and never authenticate an account. A corroborated self-label
switch can preserve an unchanged backend observation session; generation/account boundaries remain
authoritative. See the [private-world automated test plan](../../testing/private-world-recovery.md).

Maximum UTF-8 document: 8 KiB. No tokens, linking codes, account authentication,
room selection or credentials. Storage namespaces are organization, not security;
treat the file as untrusted input.

Changed snapshots write at most once per second. In the 0.2.9 release candidate,
xScal keeps two-second in-memory roster observations but coalesces exports of an
unchanged roster to five-second intervals after two startup writes. Roster,
world, self-name, and active/holding/inactive changes still export promptly;
ZFE keeps its existing observation-write cadence. This candidate is not the
published 0.2.8 release and still needs native lag and room-continuity acceptance.
Heartbeats increase sequence, never observation freshness. Holding
pins the last active roster/age and cannot activate a new binding. Evidence still
expires thirty seconds after it was last confirmed; from 0.2.21 a settled in-world
sample can confirm it (next section). Startup loading cannot invent a world. Existing
split roster decoding, ready/live provenance, source precedence, fast-travel
overlap and old-world cache rejection remain.

### In-world evidence continuation (0.2.21)

Production relay logs for 4-7 December 2026 showed every active bridge account
(builds 0.2.8, 0.2.19 and 0.2.20) leaving the Server room repeatedly while still
in a world, at every roster size. About four in five of those leaves were
`observation_timeout` or `explicit_inactive`; the rest were `invalid_export`.

**Cause 1: quiet-world expiry.** The game publishes a roster list only when it
changes. Rereading an unchanged cache is deliberately not evidence, so thirty
seconds after the last publication the bridge exported `inactive` (or the desktop
deadline fired first) until the next change. A solo or stationary player alternated
between connected and not connected indefinitely.

From 0.2.21 the bridge continues the selected roster list from settled
two-second samples, and `observationAgeMs` counts from the last such
confirmation. All of these must hold:

- The sample read both the menu and that list cleanly since the previous
  sample, and the latest read of each succeeded. A provider that is missing,
  not ready, a test provider, damaged, throwing (including its retry backoff)
  or diverged from its last publication for thirty seconds (`expired push`) is
  not a sample, for the menu as well as for the list. Evidence then keeps only
  its remaining window, exactly as before 0.2.21.
- The list is the one the roster policy selected (`rosterSource`). Nearby,
  party, voice and unselected roster lists are never continued; they keep
  their own thirty-second age and cannot stand in for the selected list later.
- The game published or changed that list while this bridge instance was
  watching. A list it has only ever read from the cache is trusted for thirty
  seconds as before and is not continued. The same applies again after the
  roster reader restarts (data-manager or account change).
- The player is in the world and no loading screen is showing. A loading screen
  or main menu, whether polled or pushed, ends continuation for every list.
  Evidence then keeps only its remaining window, and an unchanged cache after
  the load cannot renew it; the game must publish or change a list again.
- Settled samples were at most ten seconds apart. A longer gap may have hidden
  a loading screen, so it ends continuation the same way.
- The roster is not waiting for recovery. A populated roster that becomes empty
  is still held for its thirty-second grace and then retired; it cannot turn
  into a solo world without a new publication.
- The evidence has not already expired, and the snapshot is not a blocked
  old-world cache.

Continuation advances at most every twelve seconds. Every continuation is a new
observation, and the backend answers a new observation with a full room
assignment (coordination lock, room computation, rebind and history replay), not
the cheap heartbeat path, so the interval is a backend cost setting. Twelve
seconds is below the rate of a bridge in a busy world (about seven seconds
between observations in production diagnostics) and leaves the next
continuation and its write eighteen seconds inside the window. The price is the
loading window: evidence can be up to about twelve seconds old when a loading
screen starts, so a load is covered for at least about eighteen seconds instead
of the full thirty. On xScal the five-second unchanged-roster write interval is
unchanged; on ZFE a continuation adds one write about every twelve seconds to
the five-second heartbeats. Heartbeats, file writes and cached rereads still
never renew evidence.

**Cause 2: holding an unwritten observation.** xScal write coalescing, the
one-second write budget or a failed save can leave the newest observation
unwritten when a loading screen or roster grace begins. The bridge then wrote
`holding` with an `observationSequence` the desktop had never read as active. The
desktop reader accepts holding only for an observation it already holds live, so
it reported `invalid_export`, which is a hard leave, and stayed not live until the
next real observation. From 0.2.21 the bridge first writes that pinned observation
once as `active`, with its true age and outside the coalescing interval, and
writes `holding` only after that save succeeded.

Neither change alters the schema, the desktop reader or the backend.

**Not fixed.** After a loading screen (fast travel, an interior, a raid instance)
the bridge needs one new publication from the game. If none arrives within the
remaining window the player still drops until one does. A first sighting that is
never republished also expires once, as before, even when that first sighting
was itself a publication. If the game's getter keeps returning a different
object from the one it last published, continuation stops thirty seconds after
that publication and the player drops as in 0.2.20; the loader menu then shows
`expired push` for that list or for the menu. A rebuilt HUD (raid stages, score
screens) still starts a new bridge session and a short hard leave.

**Verification.** `TestFcmBridgeState.hx` and `TestFcmBridgeExport.hx` cover each
rule above, and each rule was removed in turn to confirm a test fails. The
`quiet world` packaged-bridge Ruffle case runs the real packaged SWF for longer
than the evidence window on both providers, and the isolated host now rejects any
holding document that introduces an observation sequence. The `menu can no
longer be read` case publishes a roster, then makes the menu getter return an
unpublished main-menu object while the roster still reads cleanly; the packaged
SWF must go inactive instead of confirming the roster. Replaying one 200-second
session (two publications, one eight-second loading screen) through the real
`ExportCursor` kept the desktop connected for 60 seconds with the 0.2.20 sources
and 196 seconds with 0.2.21. Native two-client acceptance has not been run:
repeated fast travel, a true world hop on both providers, and a hop that rebuilds
the HUD movie remain required before release, because Ruffle cannot prove that a
world change always shows a loading screen to the bridge.

A separate `--diagnostic` bridge package is available for native performance
investigation. It preserves the export schema and write cadence but uses the
existing `build` label to carry bounded last/peak millisecond times for the
world-observation pass (`p`), JSON encoding (`e`), and provider save (`s`).
Peaks accumulate only for the current HUD movie session.
Encoding and saving appear one export later because the document is assembled
before the native save returns. The diagnostic build is not a release artifact;
do not infer that a high `s` value is the cause of game lag without a same-world
bridge-on/bridge-off comparison. The normal build retains its exact version
label and does not include timing code.

For an unexplained missing blue name, `package.py --target dev --nameplate-diagnostic`
builds a separate, unpublished native probe. It keeps schema 1, the exact export
path, observation authority and write cadence. The existing `build` string becomes
`0.2.19-np:<gate>:<error>:r<count>:a<count>:j<count>`: fixed gate/error labels and
lifetime private-presence request/accepted/rejected counts. It contains no names,
tokens, request IDs or payloads, and remains under 64 characters. A saved record
reports the previous receiver tick; reading or saving never renews evidence.

`surface` means the public nameplate host was not found. `native`, `provider`,
`chat`, and `async` identify rejected provider checks; `discover`/`create`/`receive`
identify entry before a potentially failing native operation. The receiver reports
`connect`, `auth`, `poll`, `request`, `send`, `waiting`, `transport`, `failure`, or
`active`. `world` means current export/roster authority is unavailable. Error is
`none`, `error`, or a bounded numeric VM code such as `E1014`; caught receiver
errors persist for diagnosis. `active` confirms the receiver loop, not successful
painting. This mode requires Dev and cannot be combined with the performance or
native-transport experiment. It must never be published as a release.

The 0.2.19 candidate separates the receiver's connect, auth, poll, event decoding
and request/send methods, following the working HUD lifecycle. Fixed `*-call`
phases distinguish helper invocation from entry; `events`/`event` describe only
local decoding. A failure escaping the receiver reports its last phase. Fresh
0.2.18 exports on both providers showed `receive:E1014` and zero requests;
this narrows the failure boundary but does not identify a missing class. The
candidate keeps the same provider checks, call order, retry/poll limits, lease
deadlines, exported-world fence and painter. Native acceptance is still required.

The [2026-10-23 bridge investigation](../../testing/blue-nameplates-2026-10-23-bridge.md)
records why a fresh native probe is required; passing simulation does not establish
that blue names work in the game.

The desktop reads asynchronously with bounded size/schema checks. A transient missing, partial or
invalid read during the provider's atomic file replacement retains only the last already-validated
sample until its existing thirty-second writer and evidence deadlines; it
does not advance either clock. Persistent corruption therefore still expires and leaves normally.
A preexisting
file cannot activate Server: require advancement after attachment, fresh evidence
and a current authenticated/game lifetime. Logout, account change, exit, hop,
missing advancement or expiry retire stale authority. Never copy native credentials
into the overlay or borrow another device's account-wide lease.
Reads run at most once per second without overlap. Discovery retries every ten seconds only
until it finds a non-empty bounded candidate set; those exact paths are pinned for the current
authenticated game/watcher lifetime. Game exit, authentication/socket replacement, or overlay
restart creates a new watcher and therefore performs fresh discovery. This avoids repeatedly
launching the Windows process-metadata query during play while retaining game-before-overlay
startup recovery. An independent watchdog revokes a writer that stops advancing for thirty
seconds, including while discovery or a read stalls. Only known Steam manifests/process
locations and exact provider paths are inspected; no recursive filesystem or network scanning.

## Authenticated transport

| Frame | Direction | Role |
| --- | --- | --- |
| `bridge:watch` with `mode: local-export` | desktop → backend | Select session-specific authority; no legacy fallback |
| `bridge:observe` | desktop → backend | Validated schema-1 observation; no chosen room |
| `bridge:leave` | desktop → backend | Clear this connection's observation |
| `bridge:state` | backend → desktop | Confirm ready/inactive; ready includes canonical channel/binding and snapshot correlation |
| `bridge:history`, `bridge:message` | backend → desktop | Same binding plus canonical records |
| `chat:send` | desktop → backend | Existing send; Server requires current `bridgeBindingId` |

The backend derives the actor from the authenticated session and checks current
socket ownership, environment, generation, sequence and freshness. Another device,
stale confirmation, browser/public observer or client-selected room cannot grant
access. Same-observation heartbeats cannot extend the original expiry. Serialized
history/live delivery revalidates membership; peer recomputation cannot renew an
absent observer. Existing native HUD controls and confirmations remain compatible.

The shared ChatOverlay displays Server only after backend confirmation. Party is
independent: transient/auth/network errors must not permanently hide its tab;
confirmed feature-disabled responses remain distinct.

## Verification and rollout

Required [change-to-install flow](../../testing/hud-automation-plan.md):

1. Haxe state/export/provider checks, source/package checks, complete Ruffle suite.
2. Backend native/local-export integration plus overlay/dashboard suites.
3. Compatible backend to hosted Dev first; no production deployment.
4. Isolated Windows/Linux Dev overlays and matching bridge, game closed, exact
   recoverable backups, installed BA2/SWF equality with tested manifest.
5. Manual two-client native acceptance; no game input automation.

Mandatory pairings (repeat with two distinct accounts):

| HUD client | Bridge + overlay |
| --- | --- |
| ZFE | ZFE |
| ZFE | xScal |
| xScal | ZFE |
| xScal | xScal |

Each must establish equal canonical IDs, bidirectional exactly-once delivery and
common retained history. Retain HUD↔HUD and bridge↔bridge coverage. Also test
different worlds, missing/one-sided sightings, delayed discovery, repeated fast
travel, true hop, expiry, stale confirmations, malformed/oversized/stale exports,
storage failures, both startup orders, auth changes and teardown.

Ruffle checks the actual packaged SWF in an isolated domain; it does not prove
native disk timing, GFx verification, game stability or world identity. Current
native target: Steam Windows and Linux/Proton. Game Pass remains unverified.
Record native write durations/heartbeat timing without exporting names or tokens.
Remove temporary test environments; keep requested Dev clients and backups.
