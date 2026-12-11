# Automated HUD-mod test harness plan

## Bridge in-world continuation - source 0.2.21 (2026-12-07)

Bridge source 0.2.21 continues roster evidence while the player stays in a world
and publishes an unwritten observation before holding it. The rules and their
evidence are in the
[bridge guide](../overlay/zfe/background-server-bridge.md#in-world-evidence-continuation-0221).

Pure coverage runs in the required `gamemod-anchors` job. `TestFcmBridgeState.hx`
samples every two seconds, as the live bridge does, and covers a first sighting,
two quiet minutes after a publication, a loading screen, a sampling gap, an emptied
roster, a published solo world and a reader restart. It also covers the read
rules: a list or menu that was not read, failed, or stopped being ready in a
sample is not continued and expires at the deadline of its last clean sample;
a nearby list cannot keep a world alive; and an unselected roster list keeps its
own age. `TestFcmBridgeExport.hx` covers two quiet minutes on both providers,
including the twelve-second observation rate and the write count, a long load,
an observation that coalescing left unwritten, and a failed save. Removing each rule in
turn makes one of these tests fail. `local-bridge-files.test.js` records the desktop
reader contract the export fix relies on.

The `stays active through a quiet world` case in `packaged-bridge.spec.ts` loads the
real packaged SWF on both providers and waits 34 seconds of real production timer
ticks after one publication. It requires no leave, an advancing observation sequence
and an age inside the window, waits for the next continuation (age under six
seconds), then requires a valid holding document at a loading screen. On
xScal it also resumes with an unchanged cache and requires the leave that follows.
The `stops continuing when the menu can no longer be read` case publishes a roster
and then makes the menu getter return a main-menu object that was never published,
while the roster keeps reading cleanly. The bridge trusts the published menu for
thirty seconds and then has no menu reading; the case requires the packaged SWF
to go inactive, on both providers. The isolated host now fails every
packaged-bridge case if a holding document introduces an observation sequence,
which is the condition the desktop reader reports as `invalid_export`.

Local results on 2026-12-07 for the final source: bridge state 94 checks and
export 302 checks pass, `test_package.py` passes, the Flash bridge build reports
no diagnostics, and the complete Ruffle suite passes 118/118 in 15.3 minutes.
The unread-menu case fails, as it must, when the menu rule is removed from the
packaged SWF. Hosted CI and native acceptance are not claimed here.

Ruffle cannot prove the assumption the continuation depends on: that a change of
world always shows a loading screen or main menu to a bridge that is sampling every
two seconds, including when the game rebuilds the HUD movie. It also cannot show how
often the game republishes its roster lists. Both need the native acceptance listed
in the bridge guide: repeated fast travel, a true hop on ZFE and xScal, and a quiet
private world left idle for several minutes.

## Simulator startup synchronization - 2026-11-03

The native xScal session and background fast-travel smoke cases wait for the
existing `#status[data-state=ready]` signal before their behavior assertions.
The player loads asynchronously after page navigation; counting that work against
an immediate five-second bridge-construction check could reject a working movie.
The existing 20-second ready wait, behavior deadlines and 30-second per-test limit
are retained; no retries or skips were added.

A controlled six-second SWF-response delay reproduced the old construction
failure and passed with readiness synchronization, including the original travel,
generation, diagnostics and teardown assertions. The temporary delay was removed.
Full final-source regression results are recorded in the
[release assessment](../deployment/hud-bridge-release-readiness-20261103.md).

## Local input caret candidate

The 2.10.152 native xScal candidate consumes optional UTF-16 `caretIndex` metadata
without changing input ownership. `TestFcmXscalInput.hx` runs in the required Haxe
job and also compiles to JavaScript to check UTF-16 surrogate boundaries. The native
case in `input-caret.spec.ts` drives the real widget using provider snapshots;
it checks cursor-only changes at the same revision, blinking without GFx editor
focus, long-draft horizontal scrolling, Unicode, missing/invalid metadata, exact
message text, cancellation, stale-generation rejection, an injected drawing
failure that must retain native input, and unload. The fixture preserves Unicode
as ASCII JSON and inspects UTF-16 units, avoiding Haxe's Flash JSON printer's
surrogate-half encoding loss. It does not
simulate the native Windows keyboard filter: actual arrow/repeat behavior still
requires the supplied provider and fresh in-game acceptance.

`TestFcmInputCaret.hx` checks the half-second blink, reset on editing/movement,
empty input, selection, focus and closure. The required `gamemod-anchors` job runs it.
`simulator/tests/input-caret.spec.ts` uses real Ruffle text entry on both providers'
HUDModLoader editor paths: Left/Right, insertion and Backspace, exact submitted body,
cancellation without send, reopening, stale callback rejection and unload without a retained marker. Its local
fixture starts with empty chat history and blocks non-loopback requests.

The simulator's JavaScript driver passes ExternalInterface arguments individually,
including genuinely zero-argument snapshot calls. Mock host modes permit that local
driver; production artifact mode retains disabled networking and script access.
URL opening remains denied. These settings belong only to the simulator.

Run the complete harness and existing package/source checks before distribution.
Native acceptance must check an empty input and a draft, repeated Left/Right editing,
long/wrapped/localized input, moved/resized panels, focus loss, Enter/Escape, reopening,
gameplay arrows outside input and HUD unload. Confirm the caret is visible only in
the active input and no marker appears in sent text or retained history. Accurate
native xScal caret rendering requires provider position metadata; snapshot-driven
and shared-editor fixtures do not certify the DLL's keyboard or GFx behavior.
See [input contracts](../overlay/zfe/text-input-contracts.md).

## Dev integration — HUD 2.10.151 / bridge source 0.2.18

The integrated candidate keeps current Dev's real cooldown scenario and the
stationary-name continuation coverage below. Run all 31 pure suites, nine
source/package checks, compiler diagnostics and the complete 93-case Ruffle
suite before packaging/installing. Those gates now pass, as do full backend,
overlay and dashboard gates. The verified DEV archive is installed on both
machines. Results and installation status are recorded in the
[synchronization report](hud-dev-sync-2026-10-22.md). Native acceptance and hosted
CI are pending.

## Blue overhead names — sources HUD 2.10.150 / bridge 0.2.18

Fresh 149 native runs progress private requests/replies on both providers with no
1014 or paint errors, but intermittent colors remain. Some losses follow native
push gaps; the user confirms movement restores still-visible names. 150 separates
source acquisition expiry from an already admitted visible association's continuation
under exact current identity/eligibility and fresh private presence.

The actual production painter and private parser scenario must keep blue across
two modeled stationary minutes of bounded private renewals without another push
or source timestamp change. It must reject new/reacquired associations after
source expiry, restore on hiding, recycling, renaming, hostile/wanted disposition,
row removal, invalid flags, duplicate IDs, private withdrawal/deadline and same-context
reset, and preserve teardown and native redraw checks. Pure tests cover current
private-identity corroboration and ambiguity. Counts/fixed source states remain
private. Logical clocks accelerate only the fixture; they do not establish GFx
acceptance. Full required gates and fresh two-client stationary acceptance remain required.

Final 150 / 0.2.18 source passes 31 pure suites, nine source/package checks,
empty widget/scenario compiler diagnostics and 93/93 Ruffle cases (8.8 minutes).
Full backend, overlay and dashboard gates pass; all 150 source hashes verify and
owned Redis/harness services are removed. The verified DEV archive is installed
on both machines with backups and settings/login preserved. Native acceptance
and hosted CI remain pending.

## Previous diagnostic sources HUD 2.10.149 / bridge 0.2.17

Fresh 148 native acceptance still fails with zero requests and error 1014.
The 149 experiment separates clock/session reads and the request's pruning,
queueing and encoding methods. Fixed call/entered phases distinguish remaining
boundaries; world catches report bounded error IDs and allowlisted class names
without exception messages or stacks. Both provider scenarios inject faults
through the actual widget and its world-catch formatter, requiring unchanged
private lease, native room, marker age and observation counts. The pure pending
window/timing tests remain in place. Injected errors do not emulate native GFx
verification. Both focused providers pass again on final source (20.0 seconds),
followed by 31 pure suites, nine source/package checks, empty compiler diagnostics
and 93/93 Ruffle cases (8.0 minutes). Full backend/overlay/dashboard gates pass;
all 150 frozen source hashes verify and the harness listener is removed. 149 is
installed on both machines; native acceptance remains pending.

Native 147 fails with repeated 1014 before requests on both providers despite
passing the full harness. Compiled comparison shows new request-method Array
coercions; JSON printer bytecode is unchanged from native-working 145. Candidate
148 uses indexed pending pruning and adds fixed request/timer phases. Pure tests
retain the timer-order, original deadline, replay/withdrawal/reset and four-request
bounds, add full-window expiry after a stall and verify fixed phase privacy.
This is a native compatibility hypothesis; Ruffle cannot prove GFx verification.

The 148 / 0.2.16 rerun passes all 31 pure suites, nine source/package checks,
empty compiler diagnostics, 93/93 Ruffle cases (8.4 minutes), and full
backend/overlay/dashboard gates. The owned Redis and harness listener are removed;
all 149 frozen source hashes verify. The DEV ZIP is packaged; native acceptance
requires fresh two-client game evidence after installation with both games closed.

The 2.10.147 pure suite exercises independent five-second request and reply timers
in both orders and four phases over 60 modeled seconds, plus overlapping replies,
per-request submission expiry, newer positive/empty precedence, replay, reset and
a four-request memory bound. The 2.10.146 parser fails the prior-reply assertion
in both compiled provider scenarios. The corrected scenario passes through the
actual widget's private-event parser and registered frame/RENDER callbacks, and
must preserve source age while accepting a still-valid older reply, restore on
a newer withdrawal and reject older overrides. Twelve deferred native redraws
alternate vanilla colors and must finish blue before expiry/unload checks.
All required local verification passes, including 93/93 Ruffle cases (7.7 minutes).
HUD 2.10.147 is installed with verified archives, backups and preserved settings
on both providers; native acceptance remains pending.

The 2.10.146 native-nameplate scenario makes the fixture-owned paint array's
dynamic Haxe `remove` helper throw numeric error 1006, modeling the unavailable
Flash 19 `removeAt` path without altering global prototypes or sealed Ruffle
builtins. The old painter fails for both lease expiry and a recycled name on both
providers. The compatible painter must restore expiry, repaint the recycled
label and avoid the helper entirely without incrementing frame errors. The pure
lease suite models alternating early/late five-second ticks, overlapping bounded
leases, rapid-call throttling, old-reply fencing and a stall with no catch-up
burst. All required local gates pass, including 93/93 Ruffle cases (7.6 minutes),
and 2.10.146 is installed on both machines with verified archives, backups and
preserved settings. Native availability still
requires a fresh two-client run; genuine 30-second marker push gaps still expire.

The 2.10.145 recovery regression dispatches the actual registered ENTER_FRAME
and RENDER callbacks with a one-shot fixture lease-read error. Both providers
must restore vanilla colors on failure, preserve original source age/context/
generation/envelope, and repaint on a successful callback without another native
push. Expired sources, private leases and reset generations cannot be revived.
Persistent numeric error counters, fixed hook/phase/clear reasons and bounded
source age are checked for privacy and saturation. The pure command suite tests
the ten-second confirmed-roster boundary and timer/reply headroom before the
backend's unchanged 30-second cosmetic evidence deadline. Previous 2.10.144
fails the recovery assertions on both providers. The focused new cases pass on
both providers, and all 31 pure suites, nine source/package checks, empty compiler
diagnostics, full backend/overlay/dashboard gates and 93/93 Ruffle cases pass.
The preceding 2.10.145 archives were installed with verified backups and settings;
fresh logs now confirm repeated cleanup error 1006 and private-lease gaps.
Native acceptance is pending; see the
[2026-10-12 investigation](blue-nameplates-2026-10-12-recovery.md).

The provider-paired `nameplates` HUD scenario uses the production private-event
parser and shared painter. It checks ordinary player exclusion, color restoration,
vanilla redraw, hostile/wanted exclusion, recycled labels, expiry, world loss,
INI opt-out and disposal. `packaged-nameplates` loads each actual packaged bridge
in an isolated application domain with accessor-backed game/provider fixtures;
it verifies limited native transport, exact export session/generation, redraw,
hostility, world hops, lease expiry and unload. Existing automatic teardown remains
required. The pure `test-nameplates.hxml` suite and backend Jest pairing/private
delivery tests run in the existing required CI gates.

The HUD scenario also exercises the actual request gates and submit path, valid
private-reply counters, a privacy-safe renderer-status log, log throttling and
silence after shutdown. Pure Haxe tests verify diagnostic privacy, request/reply
counts, expiry reporting and lifetime counters across resets.
The painter now receives marker fixtures through its actual subscription, using
sealed accessor-backed provider/event envelopes. Tests cover valid pushes,
unready/test/throwing envelopes, fresh pushes while the getter retains an older
snapshot, numeric subscription/read errors without private error text, owned
listener removal and the additional fixed/count-only source diagnostics.

Candidate 2.10.141 adds host-domain discovery tests to the existing pure lease
suite. The Ruffle nameplate scenario defines a harness-only accessor-backed BSUI
class in the actual host ApplicationDomain and supplies a different unready/test
child manager. It verifies host-source subscription, no repeated rebind, normal
painting and continued rejection of unready/test/missing/throwing host envelopes.
The harness class is excluded from production. Pure tests cover absent/throwing
domains, incomplete callables, same-manager detection and zero provider reads
during discovery. These tests establish selection behavior, not a native manager
mismatch. Fresh 2.10.141 logs select the same supplied manager on both providers
and retain the zero-marker failure.

Installed diagnostic 2.10.142 compares public event/provider/getter
payload ownership, without retaining native objects or logging names. The
CharacterInfoData ownership fixture incorrectly exposes a public HUD field:
the active HUDMenu declares it private. That comparison has no native ownership
acceptance value; 2.10.143 removes it and corrects the fixture.
Pure tests cover same/divergent/missing payloads,
bounded lists, numeric failures, zero watch creation/mutation and privacy.
Compiled Ruffle tests use the native Vector nameplate collection and sealed provider/event accessors, verify public method
argument shape, diagnose populated placeholder envelopes while still rejecting
painting, preserve stale-getter/fresh-push separation, and bound cached reads to
two per ten-second sample. Production painting and world/lease gates are unchanged.
Fresh 2.10.142 native logs confirm matching visible plates and populated marker
payloads on both providers, but unready/test envelopes still prevent painting.

**2.10.143 correlated-source regression coverage:** retain the strict
`dataReady=true` / `isTest=false` generic source and test the separate cosmetic
native-HUD-correlated source through its real subscription and paint lifecycle.
Add or extend pure Haxe tests and compiled scenarios for:

- Genuine post-bind events from the host-domain manager; matching event/provider/
  canonical cache envelope and payload identity; explicit `false`/`true` anomaly
  flags. Fallback sources, snapshots, missing/throwing flags, divergent objects
  and diagnostic probes cannot authorize this source.
- Complete bounded scalar copies with unique finite numeric uint IDs (excluding
  the unassigned `4294967295` sentinel; numeric `0` remains valid) and
  nonempty normalized names. Reject duplicate IDs and malformed rows rather than
  partially accepting a snapshot. Preserve current normalization and privacy;
  only owned envelope identity may be retained, with no row/payload/event
  references retained as marker records.
- Current visible native entity/name matches through sealed provider/event
  accessors, native Vector collections and the full TextField/ancestor visibility
  chain, including `NamePlateNameGroup_mc`. Recheck nonlocal, nonhostile and
  not-wanted eligibility each paint; reject recycled and stale labels.
- Host rebinds, stale callbacks, unload, current private presence context and
  reset generation, including leaving and returning to the same context. Test
  push-only correlated source expiry at 29,999 and 30,000 ms independently of
  the private presence lease. A strict generic first-bind snapshot may establish
  initial bounded time; later getters, snapshots, probes and frames never renew
  source age or lease. Terminal HUD auth/link failures retire colors immediately.
- Packaged bridge 0.2.11 stable first-snapshot behavior: establish cosmetic
  context before binding/taking the ready/non-test generic snapshot, then obtain
  valid private presence without requiring another marker push. Verify initial
  painting and bounded expiry, with no repeated getter renewal.
- Native-style deferred redraw: a default-priority stage RENDER listener resets
  the real TextField's native name/color after ENTER_FRAME; the production
  priority `-10000` painter applies blue in the same render cycle afterward.
  Verify native hostile/wanted colors, expiry/restoration, no `SetIsDirty` during
  drawing, no ghost labels and removal of both stage hooks during teardown.

Exercise the actual deferred-render lifecycle for **both xScal and ZFE**, rather
than manually calling paint after a color change. Run all pure/source/package
checks and the complete Playwright Ruffle suite in the existing CI coverage before
packaging or local installation. The distributed DEV bridge **0.2.10** ZIP remains
unchanged, but bridge source **0.2.11** uses the shared painter and corrected
first-bind ordering and successful-export-world fence. Pure export tests cover
failed/deferred saves; actual packaged provider tests cover startup, reset and
hops without authorizing an unpublished world. The local 2.10.143 gate completed:
31 pure suites, nine source/package checks, empty diagnostics and **93/93** Ruffle
cases (7.7 minutes). Both exact HUD archives are installed with verified backups
and preserved settings. This new evidence is separate from the historical
2.10.142 record and does not establish native acceptance. Existing required CI
jobs discover these tests; no new hosted CI run was triggered.

The 2.10.144 follow-up review reproduced and fixed immediate link-notice
retirement and recovery after a failed subscription to the exact same manager.
Both providers also pass sealed UInt upper-range matching and explicit rejection
of conversation suffixes. Healthy bindings preserve source age; old pending
replies stay rejected after relinking. Native acceptance remains pending.
The full 144 rerun passes 93/93 cases. The artifact smoke now validates the SWF
fetched by Ruffle against production bytes and the compiled source version, so
current metadata cannot hide a stale archive. The initial full run passed 91 cases
but rejected two hardcoded preceding-version assertions; expected versions now
come from the respective Haxe source constants, with strict semver/escaped build
matching. Exact artifact equality, timing bounds and teardown assertions remain.
The pure/source/compiler and backend/overlay/dashboard gates pass. Existing CI
coverage discovers these regressions; hosted CI was not triggered.

Native GFx frame ordering, provider permission forwarding, real canonical-room
discovery, performance and stationary source availability remain pending in the
[bounded in-game acceptance matrix](blue-nameplates-2026-10-06.md).
Existing native captures include stationary push-count gaps longer than
30 seconds. Measure them with the new source while both characters stand still.
A gap of 30 seconds must expire the cosmetic source; blue-name disappearance is a known
availability risk to evaluate, never a reason to renew freshness from polling.
The [2026-10-07 review](blue-nameplates-2026-10-07-review.md) grades the evidence
and documents the source contract. Native acceptance and publication are pending.

## Channel navigation and sends — candidate 2.10.137

The provider-paired `channel-send-tab` scenario exercises `/t` and `/i` message
routing while General stays selected, followed by a plain General message. Bare
`t`, `g`, and ready-session `s` navigate without sending. Empty slash/dot prefixes
do not select or send; unavailable Server sends do not fall through. Later navigation
cannot alter queued destinations. Provider sends are exactly once and canonical
echoes reconcile in their original channels; the ZFE fixture supplies the separate
durable private receipt. The scenario excludes hosted snapshots and retains standard
automatic teardown. Pure Haxe command tests, overlay fixture regressions, and website
HUD-guide tests run in existing CI jobs; the complete Ruffle suite covers both providers.

The provider-paired `automod-block` scenario sends a message the relay's automod rejects
(`message_blocked`) through the synchronous xScal send response, the private outbox receipt,
and the ZFE asynchronous completion. After the next render it requires that the optimistic row,
its outbox entry and any feed row are gone, that the reason is visible in the prompt, and that
newer chat still renders. The mock relay's `blockedPhrase` hook drives the synchronous path.

The provider-paired `silent-relay` scenario covers a provider that stays "authenticated" while its
relay link is dead (2026-11-16 xScal field log). First, a confirmed Server room lapses after
three unanswered renewals, and the widget must reconnect and close the Server tab. The existing
`typing-renewal` and `fast-travel` scenarios still require a single missed confirmation to
recover through the next renewal without a reconnect. On xScal it then
switches the mock to `silentRelay` and `authCanRetry=false`: sends get only a local ACK with no
message ID, and roster controls get no confirmation. A real send must stay unflagged inside the
15 s echo window. It must then be labelled `[unconfirmed]` while the prompt shows the reconnect
notice, and the transport must reconnect. On both providers, six unanswered room requests with no
confirmation must reconnect. A retry-capable queued send with three unanswered attempts must also
reconnect and stay queued. Finally, an accepted send whose echo arrived must never be flagged. Ruffle's clock starts at zero, so the scenario waits until 15 s have elapsed instead of
backdating the send. Whether a real xScal/ZFE reconnect restores a dead native socket remains
in-game acceptance.

The provider-paired `guild-tag` scenario feeds relay events through `parseAndRenderEvents` on
xScal and ZFE. A record with `gt=ABC;gc=%2300C8FF;t=VIP` must render `[ABC] ` before `[VIP] `
and the name, with the chip in `0x00C8FF` and the supporter tag in the theme text colour, and no
StyleSheet or filters on the row. A record without `gt=` must match the legacy
`FcmFeedText.compose` output byte for byte. A `g=ABC` feedback carrier and an invalid `gt=`
value must not render a chip. An ACK carrying a guild must make the next optimistic self-row show
it, and an ACK without one must clear it. Pure `TestFcmConfig`/`TestFcmFeedText` cover the carrier
validation and the text ranges. Real GFx font metrics for the chip and the colour as drawn in
game remain in-game acceptance.

The provider-paired `feed-reuse` scenario (2.10.154) checks the poll interval (xScal
`xscalPollMs` 1000 ms, ZFE `pollMs`) and that unchanged feed rows are kept as the same display
objects at their laid-out positions. An optimistic own send must keep every earlier row, its
authoritative echo must rebuild only that row, and a ring-buffer trim (`maxMessages` reached) must
drop the head row and build only the new row. Ruffle cannot measure the game's frame times; the
widget's once-a-minute `perf` log line and an in-game MangoHud capture cover that.

The provider-paired `pm` scenario (2.10.155) drives private messages through the production
submit and event paths against `MockXscal.pmMode`, which mirrors the relay: `/w` and `/re` answer
on `g=` and deliver `pm=out` events, `Nobody76` is an unknown name, and PM events are gated on the
`clientVersion` the widget reports at connect. It checks a received PM in the PM tab and shown on
General and Trading, the unread label (live received PMs only, never history, cleared by viewing
the tab), deduplication of a replayed PM id, a PM body that looks like a link notice staying a PM
row, `/w` and slash-stripped `re` to the last partner with `[PM] To Name` rows that also show on
General and Events, unknown-name feedback with no row, no echo or public send of any command,
plain PM-tab text and `/p <text>` sent as `/re` to the latest partner (2.10.158) with the PM tab
still selected, a supporter's PM row carrying star, name colour, tag and guild tag with the tags
rendered, no "PM sent" notice after a successful send (2.10.159), and Page Up/Down wrap plus bare `p`/`g` selection with the new last tab.
`pm-legacy` raises the simulated relay gate above this build: no PM event arrives, the unread label
stays `PM`, the link gate is untouched and `/w` still gets private feedback. A real pre-2.10.155
SWF cannot run in the harness; the relay-side gate (no PM events below 2.10.155) is covered by the
backend `relayHandler.test.js` HUD private message tests. GFx rendering of the whisper colour and
real native input of `/w` remain in-game acceptance.

The provider-paired `guild` scenario (2.10.156) drives guild chat and the main tab row against
`MockXscal.guildMode`, which mirrors the relay: `/c` answers with a bare `FCMHUD/1` (no notice,
since 2.10.159) and delivers a `gm=out` row carrying the player's supporter cosmetics, and the membership marker and guild rows are gated on the reported
`clientVersion`. It checks the FALLOUT 76 | GUILD | PM main row with the outline shape and a
channel row without GUILD or PM; GUILD staying out of next/previous until a marker arrives; the
`gs=0` path (bare `c` opens GUILD on DIRECTORY with `NOT IN A GUILD   DIRECTORY`, the directory is
requested privately, and neither plain text nor `/c` is sent); the member marker's sub-tab row; history and live guild rows with the live
one counted unread, mirrored into General and deduplicated on replay; `/c` from General with no
echo, no public send and the player's own row not counted; viewing GUILD clearing unread and
showing only guild rows; plain GUILD text sent as `/c`; channel-only commands refused on GUILD;
and the order FALLOUT 76 channels, GUILD's CHAT / ROSTER / SETTINGS / DIRECTORY, PM for Page
Up/Down in both directions. `guild-legacy` raises the simulated gate: no marker or row arrives,
GUILD stays reachable with the `GUILD CHAT` header, plain text still sends `/c` with private
feedback, and `/guild roster` stays local with a notice (never a public send). The relay-side
gate, block filtering, cross-instance delivery, rate limit and snapshot budget are covered by the
backend `relayHandler.test.js` HUD guild chat tests and `hudGuildMessages.test.js`. GFx rendering
of the main-tab outline remains in-game acceptance.

The provider-paired `guild-system` scenario (2.10.156) drives the guild system against
`MockXscal`'s simulated `/guild` handler, which answers privately on `g=`, pushes
`FCMGUILDVIEW/1;` views (the roster in two parts) and a marker with `gp`. It checks the member
sub-tabs with the `ROSTER (2)` badge; `/guild roster` opening ROSTER with a private request, the
two-part view reassembled, no chat record created and the feed replaced; Up/Down scrolling the
view and surviving a re-render; `/guild approve` feedback above the view with the badge dropping
to 1 and no guild chat row; Page Down to SETTINGS and an MOTD change; DIRECTORY with
`YOUR GUILD` and a search request; `/guild leave` needing `confirm`, then the `gs=0;gp=1` marker
switching to `NOT IN A GUILD   DIRECTORY (1)` with invites and JOIN; `/guild roster` refused
locally without a guild; `/guild join` restoring the member tabs; local `/guild help`; `c`
returning to chat; and a malformed view event ignored while later rows still arrive, with no
public send or echo throughout. The guild rules themselves (permissions, confirm prompts, name
resolution, settings mapping, view contents and chunking) are covered by the backend
`hudGuildCommands.test.js`, and relay delivery (private views, cross-instance views and marker
refresh, `rate_limited`) by `relayHandler.test.js`. GFx rendering of view colours remains in-game
acceptance.

Native acceptance remains required on ZFE and xScal: select General, send `/t message`,
`/i message`, and `/e message`, then confirm each destination receives one message
while General stays selected. Send plain text and confirm General receives it. Enter
`t` and `s` alone to navigate (Server must be ready), then verify bare `g` returns to
General. A prefix without a body neither navigates nor sends. Real host text entry and
provider native transport remain GFx/game-only acceptance checks. There is no preference
to save; layout storage and the relay schema are unchanged.

2026-09-24 ZFE controller-mode keyboard candidate: after a native keyboard-mode pass, physical
Insert did not open chat with the controller active. The widget now keeps a numeric `Input.*`
registration for ZFE's open key alongside `hotkeys.v1`, then focuses HUDTools' visible text
field when its controller field has focus. The host still owns the ControlMap lock. The new
Ruffle scenario covers an Insert edge delivered only through `Input.*` and a delayed host focus
change; both xScal text-session routes passed. All 75 Ruffle cases and local source/SWF/BA2/
package gates passed. The installed BA2 SHA-256 is
`f89e089030c5cf0ecfda1b9b526e9ffbe211b138f313a896de1bc540f9ee6fbb`;
native controller-mode typing and game-input suppression require a fresh in-game run.

Latest drop-in bridge evidence: [rollout, fallback and diagnostic candidates](bridge-drop-in-acceptance-2026-09-16.md).

2026-09-22 quoted-message regression: the visible HUD decodes JSON string escapes in received
chat bodies before control handling, optimistic self-echo reconciliation, storage, and rendering.
This prevents a quoted local message from surviving beside its authoritative echo and sorting
below later messages. Pure Haxe coverage includes quotes, backslashes, escaped slashes, tabs, and
Unicode escapes. The compiled xScal/ZFE scenario requires one decoded, non-pending row. All 67
Ruffle cases, 23 pure Haxe suites, SWF/emoji/package checks, and BA2 extract/byte-equality checks
pass. The tested BA2 is now installed on the local Steam/Proton desktop with the visible widget
registered and the background bridge removed. Its installed SHA-256 matches the tested artifact:
`1b9393d1a210d27fa182a56db2c8dcf37ba2d9882bcbfc0139098efbf6892492`.
The prior files are backed up under the game directory's
`.extender-backups/before-quoted-widget-TOhLzv3c/`. Fresh native quote/echo acceptance remains
pending; see the [checklist](hud-recovery.md#quoted-message-native-regression).

2026-09-21 controller-input test candidate: HUD 2.10.117 uses capability-gated ZFE owner-scoped
text input and configured hotkeys. xScal retains configured `Input.*` polling and best-effort
SharedHUDTools text entry. This candidate remains isolated and native-unverified.

2026-09-20 input-correction candidate: HUD 2.10.116 reserves Enter for editor submission, defaults
selected-link activation to F8, and preserves the stable SharedHUDTools draft across unexplained
empty host observations. The complete 60-case Ruffle suite and local HUD gates pass; fresh native
ZFE/xScal input acceptance remains pending.

2026-09-19 session-transcript candidate: HUD 2.10.115 retains accepted Server rows across room
changes, expiry and MainMenu for the current widget/game session while continuing to fence new
delivery and sends to the current confirmed room. The Ruffle roster scenario covers hop, expiry
and MainMenu retention. All 60 Ruffle cases and the complete local artifact gate pass; fresh
native acceptance is pending.

2026-09-19 backend room-evidence candidate: HUD 2.10.114 retains 2.10.113 and adds fixed-schema,
authenticated, transition-only room diagnostics. The backend stores a bounded 24-hour pseudonymous
roster/room decision chain behind an admin-key endpoint. All Haxe/source/native-adapter/package/
artifact gates and all 60 Ruffle cases pass, as do the overlay (1,274) and dashboard (471) unit
suites and builds. The affected backend suites pass; the full backend run reaches 1,604 passes
and 9 skips, with the same five unrelated `.env.local` expectation failures. Native acceptance
remains pending. SWF SHA-256: `6b34cac23fd173fc37c39261884850fa94eac6ead725c6fcb5bc059e751cf5a8`;
BA2 SHA-256: `a8516e8b746bc734e546e699d8232eb2cd986ed4d127338eaf6783b58f571f6f`.
The byte-identical BA2 and 2.10.114 marker are installed on the desktop after a game-closed check;
extracted installed SWF equality and unchanged configuration hashes pass. Rollback is
`.extender-backups/before-fcm-hud-2.10.114-room-diagnostics-Xlk2KS/`. The Prod unified website
tester ZIP in Downloads has SHA-256
`b905f3fffc7c7c82032dfbfe7e62b795cdb0a0fc212b0952fe4d751d3508a17c`; the Nexus-safe variant is
`6f5bff993ba769d9ff2121285c83243c8653f4b00b3004053492af5f184d95db`.

2026-09-19 stable-room diagnostics candidate: HUD 2.10.113 retains 2.10.112 and adds a
values-free identity-field inventory for the supported BSUI roster surfaces. All Haxe suites,
compiler diagnostics, native API/auth, source/anchor/SWF/BA2/package/emoji gates and all 60
Ruffle cases pass. Overlay (1,274) and dashboard (471) unit suites and builds also pass. It is not
installed or natively accepted. The room-stability correction itself is backend-owned and remains
compatible with older HUD clients. The rebuilt SWF SHA-256 is
`a1c34f807e9aeaf55c06aa72fa3c5965bfd2b0ee4d2992670880ed397b3c2225`; BA2 SHA-256 is
`7f9ac06e617d05571330d7e790199aa9d201dc21ae88e186d46cace07dd8af5b`.

2026-09-19 Server-history chronology candidate: HUD 2.10.112 preserves the relay `createdAt`
and authorized replay marker on canonical records. A pure Haxe regression covers General's
static-history horizon and deterministic ordering. The compiled `server-history-chronology`
scenario runs through both native-provider adapters and proves that General hides an older replay
row, slots an overlapping replay row between static messages, retains live Server chat, and that
the Server subtab shows the complete replay chronologically. This does not certify native GFx
rendering; an in-game reconnect to a previously visited room remains required.
All 60 Ruffle cases passed in 4.2 minutes, along with all 22 widget Haxe suites, compiler
diagnostics, native API/auth, source/anchor/package/SWF/BA2/emoji gates and 196 overlay HUD-logic
tests. SWF SHA-256: `0f39b1b9ab0e90e86e4a8b608fbc135ae0c5b2cc081901ef1a427c878f742abc`.
BA2 SHA-256: `9e952bdf3a461be3acad16a87d9f1434095998d9b6a098dcf0ec100fdf0fb0b8`.
The Prod-target unified tester package is
`/home/devotek/Downloads/FCM-HUD-2.10.112-PROD-Server-History-Chronology-Test-2026-09-19.zip`
(SHA-256 `e4b3694ba944c94ec3b428abec5c51ee468a3d746a2c867c35394ff165245676`). With Fallout 76
closed, its BA2 and version marker were installed locally; the active settings and loader file are
byte-identical to their pre-install copies. Rollback is under
`.extender-backups/before-server-history-chronology-VF9wPF/` in the game root. This candidate is
not published and still requires the native reconnect check.

2026-09-19 roster-visible identity candidate: HUD 2.10.111 adds bounded additive `@self:`
evidence to the existing v1 roster control; background bridge 0.2.4 selects the fresh local name
from its accepted roster source for export. Authentication, sender attribution, mutual sightings,
freshness and generation checks are unchanged. A pre-fix backend test reproduced separation when
account labels differed; the focused backend integration now covers the corrected convergence and
one-sided rejection. The first complete Ruffle run exposed a damaged Public Teams row being
accepted as empty during local-name extraction; the reader was corrected to reject the entire
snapshot, both provider scenarios passed in isolation, and the complete 58-case suite then passed.
All 22 Haxe suites, compiler diagnostics, native API/auth, source/anchor/package/SWF/BA2/emoji,
bridge state/export/package, backend TypeScript build, 200 focused backend integrations, 470
backend TypeScript units, 1,273 overlay units/build and 469 dashboard units/build passed. The
full backend Jest run reached 1,591 passes and 9 skips but remains red on five unrelated local-env
expectations because this checkout's `.env.local` deliberately enables supporter/dev secrets;
all affected room/bridge suites pass. SWF SHA-256:
`042b025c1f99c794c86605f513d8b6028f4523a16f2ac8cdc7639af20af2557c`; BA2 SHA-256:
`caf02743ff07d36489aa2c351f28eaf137f44c4fb856ad209f6a6ea017a2d61e`.
With Fallout 76 closed, that BA2 and the 2.10.111 version marker were installed locally; loader
registration and settings were not changed. Rollback:
`.extender-backups/before-server-room-self-alias-FRjINqxK/`. The Prod-target tester package is
`/home/devotek/Downloads/FCM-HUD-2.10.111-PROD-Server-Room-Fix-2026-09-19.zip`, SHA-256
`d577f999425e5247984c4f4a4dcdb4c3e1743d06d18d4a6fe20194747643d23d`. No backend deployment or
public release was performed; end-to-end Prod room convergence requires the compatible backend.

## Required change-to-install flow

The compiled `visibility` scenario runs on both xScal and ZFE in the complete required Ruffle
suite. It exercises `/hide`, F11 Hide chat, the configured hide key, Escape, incoming-message
retention, explicit reopening, Container → Inspect → ExamineConfirm → Message → Inspect → Container → All,
blocked editor acquisition, and distinct inactivity wake behavior. A pre-fix run failed on both
providers at "manual hide survives menu exit". Pure config tests require all three inspection/
prompt defaults and preserve explicit custom lists. This is widget-policy evidence, not proof of native game
mode emission. Manual acceptance must inspect weapons/armor, enter/exit crafting and scrap
confirmations, receive a message while manually hidden, press Escape, then explicitly reopen.
Repeat with ZFE and xScal; do not automate game input.

2026-09-19 examine-confirmation candidate: all 58 Ruffle cases passed, including the
`ExamineConfirmMode` visibility/input-blocking transition on both xScal and ZFE. All 22 widget
Haxe suites, compiler diagnostics, native API/auth, package/source-anchor/BA2/SWF and emoji checks
also passed. SWF SHA-256: `0f44d202f0032e179674002a223cf151505edf4597159521900d7ea5eef27d6c`.
BA2 SHA-256: `a394724c7263e41dbe1f2d441575f6d9ec9e43b8625321fb42a6ae9a1c82e507`.
This remains native-unverified until the rebuilt BA2 and an active INI containing
`ExamineConfirmMode` hide the widget during a real weapon-scrap confirmation.
With Fallout 76 closed, the tested BA2 was installed at
`/mnt/ExtraStorage/SteamLibrary/steamapps/common/Fallout76/Data/FCMChatWidget.ba2`, and only
`ExamineConfirmMode` was appended to the active INI's existing `hideInHUDModes` value. The
installed BA2 and its decoded SWF match the hashes above; `hudmodloader.ini` remains the single
`FCMChatWidget` entry and the version stamp remains 2.10.110. Rollback copies are under
`.extender-backups/before-examine-confirm-XCXIXJgv/` in that game root.
The unified website-format Prod tester package is
`FCM-HUD-2.10.110-PROD-ExamineConfirm-Test-2026-09-19.zip` (SHA-256
`9334bbaee188433444ea0d17d163652338ccaee4e2d10ea591b3eab0174d5367`). Its BA2 and decoded
SWF match the tested artifacts, its target stamps contain no Dev/localhost markers, and it has
not been published as a release.

2026-09-18 local candidate: all 58 Ruffle cases, 22 widget Haxe suites, native API/auth
and bridge state/export/package checks, compiler diagnostics, source/BA2/SWF/package/emoji
checks and 196 overlay HUD-logic tests passed. Harness port 41739 was released. With the
desktop game closed, installed the tested archive and appended only InspectMode/MessageMode
to its existing INI. xScal, Prod endpoints, authentication and loader registration were unchanged.
Backup: game `.extender-backups/before-sticky-hide-wMDt0J/` (includes restore instructions).
SWF SHA-256: `4cb9fa8e70de1893291e225cc0b24b1098754c84860700ef97cf7474b88f5267`.
BA2 SHA-256: `cd2bc94db82d98937411844cd7b339218d8da03b48c8319718b43234279d183c`.
Retains version 2.10.110 as a private test candidate; native acceptance, hosted CI and release
remain pending. No backend change or production deployment is part of this visibility fix.

Every visible HUD widget or background FCMServerBridge change follows this sequence; shared
roster/native-adapter changes exercise both consumers. Do not skip directly from source edits to
a game install:

1. Add or update pure Haxe tests for parsing, matching, state gates, and provider-neutral logic.
2. Compile with Haxe diagnostics and build the production SWF.
3. Normalize and structurally validate the FWS v32 artifact, including emoji linkage.
4. Run all `test-*.hxml`, package/anchor/BA2 tests, and the full `simulator/npm test` Playwright
   suite. Cover both xScal and ZFE whenever changed behavior crosses providers.
   Preparing the isolated bridge test builds a temporary package and extracts its exact child;
   this is a test input, not an installable/distributable candidate until all gates pass.
5. Verify teardown: the owned Vite server, page, player, and browser close after the run; failure
   artifacts are retained without leaving a listener on port 41739.
6. Rebuild the one-entry BA2 with the validated SWF, extract it, and require byte equality.
7. Generate the requested target package, inspect its endpoint/config stamps, and preserve unrelated
   game configuration during an authorized local install.
8. Record remaining bounded in-game checks. Ruffle cannot certify Bethesda GFx font metrics,
   HUDMenu handled-return ordering, provider DLL behavior, or Fallout control suppression.

Any failing step blocks packaging and installation. New harness-testable HUD behavior must add
Playwright coverage in the same change and run in the required `hud-ruffle` CI gate.

For the background bridge, also run `haxe test-state.hxml`, `haxe test-export.hxml`, bridge compiler diagnostics and
`python3 test_package.py` in `hudmodloader-bridge/`. Build a **fresh** target ZIP with its
`package.py`; compare the installed BA2 and decoded SWF to that ZIP's `BUILD.json`, not an older
same-version package. Run backend `overlayServerBridge`, `serverMessageService`, `bridgeConnection`
and `gameBridge` Jest suites, dashboard `bridgeFeed` Vitest tests, and overlay unit tests before
the desktop/bridge handoff. The existing backend/dashboard and `gamemod-anchors`/`hud-ruffle`
jobs cover these gates. A local pass is not a hosted CI pass.

For a manual Dev test, use the [isolated packaged Dev overlay workflow](../deployment/local-dev.md#packaged-dev-overlay-for-bridge-acceptance),
disable the visible widget before enabling the invisible bridge, and sign into the overlay only.
Use two distinct accounts for mixed-client room acceptance. Keep the user-requested desktop overlay running for acceptance; tear down the
automated harness and any diagnostic-only sockets/processes. Never stop or automate the game.

## Isolated packaged bridge gate

Bridge 0.2.0 retains 0.1.7's native-accepted split reader, not the unified method
rejected by GFx. Its source gate requires `FcmRoster.readNames` for map/public teams and separate
auxiliary traversal, and prohibits native payload retention in the reader cache. Pure tests
prove wrapper replacement cannot renew unchanged observations; explicit fresh pushes still can.
Both compiled `bridge-fast-travel` scenarios exercise all six sources and reject throwing names
without replacing/renewing prior snapshots before emitting the required `BRIDGE-ERRORS PASS`.
Keep this gate plus the isolated packaged tests; neither emulates native method verification.

`npm test --prefix game-mods/FCMBridge/hudmodloader-chat/simulator` also runs
`tests/packaged-bridge.spec.ts`. Preparation builds a temporary DEV ZIP using the real bridge
packager, extracts its BA2 child, and compares SHA-256 to `BUILD.json`. The generated child and
manifest remain ignored test artifacts; owned temporary packaging directories are removed in
`finally`, including on build failure.

`isolated/PackagedBridgeHost.hx` compiles without production class paths or shared mocks. It
loads that exact child into `new ApplicationDomain(null)` and asserts that the host has no FCM
class definitions before or after loading. Accessor-backed providers/events cross the movie
boundary, rather than being compiled alongside the consumer. Only public provider calls,
production timer ticks, scoped storage writes and subscription ownership are observed; there
are no `@:access` calls into the packaged bridge.

Both storage adapters must pass bounded initial export, unready-provider rejection/recovery,
loading/resume without generation churn, disjoint generation change, inactive MainMenu export
and unload. No native chat/auth call is allowed. Unload releases subscriptions/timers and stops
writes; rate-limited final inactive writes rely on desktop exit/expiry cleanup. The combined harness remains necessary for
exact boundary/expiry, malformed data, push/getter divergence, exception-backoff and other
state-focused scenarios. Pure `test-roster-reader.hxml` runs in `gamemod-anchors`; all packaged
cases run automatically in the existing required `hud-ruffle` gate.

The 0.2.1 regression requires an isolated `BRG_OBJ`-only host with no modern ZFE
aliases. It must export, preserve a loading/resume generation and stop on unload.
A second case withholds `zfe-storage-v1`: writes must remain zero until a fresh
capability probe confirms support. Pure tests also reject malformed/failed/throwing
responses and preserve xScal/modern-ZFE priority. Native fallback storage support
remains a separate acceptance check; mocks cannot establish that support.

0.2.2 adds isolated native-call-exception and malformed-runtime-reply scenarios.
Observe the child's public read-only diagnostic method, require distinct fixed labels,
zero writes before capability recovery, no private exception/reply text, and teardown.
Do not link production helpers into the host or use diagnostics to bypass capability
gates. Native method-entry verification remains outside Ruffle's certification scope.

0.2.3 additionally rejects oversized runtime replies before capability acceptance and tests
recovery, formatted/escaped capabilities, and bounded write-ack decoding. Package and isolated
artifact checks require `FcmJson` and reject `JsonParser` linkage, guarding the generic-parser
dependency seen at the native 0.2.2 parse failure. Ruffle does not reproduce native E1014.

Native-failure control (2026-09-16): the installed 0.1.5 bridge, which fails in Fallout with
E1014, also passed the isolated packaged lifecycle tests under both mocks. The expanded suite
closes a package/domain coverage gap but **does not reproduce or certify a fix for that native
exception**. See the [dated evidence](hud-xscal-acceptance-2026-09-15.md#final-local-verification-and-native-failure-control).

The browser driver needs `allowNetworking: all` for ExternalInterface; URL opening stays denied
and Playwright blocks non-loopback HTTP requests. See [Ruffle's networking contract](https://ruffle.rs/js-docs/master/enums/Config.NetworkingAccessMode.html).
This mode does not load hosted snapshots or call live relay services. It validates the package
and mock transport contract, **not** native ZFE/xScal scheduling, GFx class availability, a hosted
lease or actual desktop delivery. Complete those using the separate backend/renderer tests and
bounded manual two-client native acceptance. No game input automation is used.

## Shared HUD/bridge compatibility gate (0.2.0+)

One room-assignment coordinator serves native HUD ROSTER and authenticated local-export
observations. Test HUD/ZFE ↔ bridge/ZFE, HUD/ZFE ↔ bridge/xScal, HUD/xScal ↔ bridge/ZFE,
HUD/xScal ↔ bridge/xScal, plus HUD↔HUD and bridge↔bridge. Require equal canonical rooms,
bidirectional exactly-once publication and shared retained history after mutual discovery.
Use real assignment/history/publication services in integration tests, not mocked room IDs.

Cover isolated worlds, one-sided/missing sightings, delayed convergence, repeated fast travel,
world hops, expiry and stale confirmations. File-reader tests must cover oversized/malformed/
stale exports, nonadvancing heartbeat, old files at startup, provider storage failures, both
startup orders, auth replacement, game exit and teardown. Same-observation heartbeat cannot
extend the original observation deadline. CI's backend Jest, overlay/dashboard Vitest,
gamemod-anchors and hud-ruffle jobs own these gates.

Backend support goes to hosted Dev before isolated desktop builds. Install only while game
closed with exact backups/artifact checks. Manual Steam Windows and Linux/Proton acceptance
must measure native storage timing and repeat the mixed matrix; Game Pass is unverified.
Simulator success cannot certify native stability. No production changes or game input automation.

## Existing simulator coverage

Status: M0, the Nexus xScal 0.2.16 browser contract fixture, and the ZFE 0.15.0 provider contract
are implemented, updated 2026-09-15;
rendered widget-to-provider integration remains pending.
This does not claim native Fallout 76, ZFE, xScal, or GFx
acceptance. It defines a layered simulator plus an optional real-game smoke runner.

The implemented M0 runner lives in
`game-mods/FCMBridge/hudmodloader-chat/simulator/`. It self-hosts pinned Ruffle 0.6.0, copies and
hashes the exact normalized production SWF, renders it in Chromium, records browser key delivery,
captures evidence, and lets Playwright own and tear down its strict loopback server. The current
artifact test completes in roughly two seconds locally. An isolated Haxe contract-host prototype
is retained behind `?mode=harness`. The in-movie mock xScal object is discovered by the production
widget and can drive its connect/poll/render path. Its `allowNetworking: internal` setting blocks
ExternalInterface browser interaction by design; the earlier attribution to an emulator
compatibility limitation was not established. The isolated packaged-bridge host below explicitly
enables that driver with nonlocal requests blocked by its tests; this does not upgrade the older
widget key-delivery tests into native input acceptance. Harness diagnostics are retained in a bounded in-memory field;
they must never use Haxe `trace()`, because Ruffle paints trace output over the HUD stage.
The browser laboratory scales its complete 16:9 stage to the available workspace width; it must
not crop the right edge when the evidence sidebar is visible or when the viewport narrows.

For an explicit hosted-DEV history check, run `npm run sync:hosted-dev` in the simulator before
starting it. The sync process reads the DEV persona key from `DEV_PERSONA_LOGIN_SECRET` or the
existing `service=fcm-overlay, environment=dev` OS-keyring entry, creates a short-lived synthetic
DEV session, honors the hosted golden-build version gate, and requests up to 300 rows for each
ordinary channel. It writes only a gitignored `public/hosted-dev-snapshot.json` containing the
isolated environment's fake chat rows; the key and session token are never written or sent to the
browser/SWF. Harness mode loads this same-origin snapshot into the mock xScal queue. This is a
point-in-time history fixture, not a persistent live connection, and it never targets production.
The sync retains the latest 50 rows independently per channel, merges those channel batches by
`created_at`, normalizes backend channel names to HUD slugs, and returns at most 16 records per
`pollEvents` call. This preserves coverage of every populated channel without feeding an unbounded
300-row General batch through repeated immediate render generations. The current DEV seed produces
75 retained rows, matching the scale of the fresh 75-record native xScal capture. Both simulator
and distributable HUD retain the normal 200-row default.
Manual compose uses real keyboard delivery into the SWF because Ruffle does not expose the
harness's AVM2 callbacks to the browser. The right-panel Open chat/Up/Down/Page/Delete controls
focus the player and emit the corresponding browser key edges; a physical Insert key works after
the stage is focused. The harness translates supported keys into both the bubbling
`HUDMod::UserEvent` shape and numeric `Input.*` state, exercising the two input surfaces used by
ZFE and xScal without claiming suppression of gameplay controls. `SharedHUDTools` owns the visible
editor, Enter submits, and Escape cancels. The mock provider queues an authoritative self-echo
with the returned message ID. This never sends input to the desktop, Fallout process, or hosted
DEV backend.

`npm run dev:hosted` is the explicit write-enabled variant. Its Vite middleware holds the
short-lived synthetic DEV session server-side, accepts only loopback-origin requests, validates
the allowlisted HUD channel and 1..500-character body, opens a DEV WebSocket with the active
golden-build header, sends `chat:send`, waits for `message:ack`, and closes the socket. The SWF sees
only the same-origin send endpoint; credentials and session tokens never enter browser content.
The ordinary `npm run dev` remains local-mock-only and cannot write remotely. The evidence panel
shows `Hosted DEV: LIVE` only after the bridge authenticates successfully.

The generated simulator copy of `FCMChat.ini` disables inactivity auto-hide so a healthy idle
widget stays observable during long browser runs. The source/package config retains the normal
60-second in-game auto-hide behavior; the simulator-only override is never packaged into a BA2.
The right-panel keybind profile editor similarly changes only an in-memory simulator profile.
Applying it regenerates the served INI and reloads the same widget. Its buttons emit both the
configured named HUD action and matching Windows virtual-key edge, allowing the same profile to be
replayed through xScal and ZFE; duplicate and unsupported active bindings are rejected before reload.
The harness also exposes deterministic container/all HUD-mode transitions for tests. Current CI
checks the compiled provider routes, key delivery, file-versus-persisted precedence, and both
production HUD-mode guards. Ruffle 0.6.0 does not expose this AVM2 movie's inbound callbacks, so a
browser test must not claim that an internal editor-state assertion is real-game acceptance.
For the burst renderer, pure planning tests and simulator source-contract assertions enforce that
prefix rows move only at commit, visual state invalidates reuse, and timer listeners are detached.
The Ruffle suite still catches artifact-load and input regressions; visual continuity during a
large sliced append remains a required GFx/in-game acceptance check.

The `fast-travel` scenario runs assertions inside AVM2 against the real `FCMChatWidget`, using
the selected native adapter and mock `BSUIDataManager` cache/CHANGE events. It covers both ZFE
and xScal: initial Server history through max-16 polling, Loading → All with empty/disjoint
auxiliary lists, temporary empty primary then recovery, preserved tab/history/session nonce,
no extra controls, a genuinely disjoint map roster despite stale auxiliary names, rebind,
expired grace/lease (test-owned timestamps advanced), solo recovery, and an immediate MainMenu
leave. Pure `TestFcmRoster` tests (also called by CI's `test-history.hxml`)
cover source priority, TTL expiry, solo binding, and exact empty-grace boundaries.
The 2.10.102 regression adds the native xScal sequence where MapMenuData stays empty beyond
grace while PublicTeamsData remains populated. An overlapping fallback must preserve room,
nonce, selected Server tab and history without redundant controls; disjoint cached public teams
must not conceal a populated new-world primary or bypass an empty primary's bounded recovery.
The same scenario runs against the invisible bridge, with its unchanged 30-second limits.
Both scenarios now repeat map recovery → loading → empty map/overlapping public teams three
times per provider. Each cycle asserts the **selected provider** changes from MapMenuData to
PublicTeamsData, clears the empty timer, preserves the original nonce/room and sends no redundant
ROSTER/LEAVE. The HUD additionally retains the exact original history object and the attached,
visible, selected Server tab. The bridge remains invisible and owns no editor. Playwright requires
all three named cycle-pass markers plus the terminal scenario pass, so a skipped cycle or a
transient clear/rebind cannot be concealed by an eventually healthy final state. Test-owned
timestamps reach the grace boundary without adding real-time waits or extending production TTLs.
That 2.10.102 suite contained 28 tests and passed locally in 36.2 seconds on 2026-09-15; port 41739
was successfully rebound after teardown. The production 2.10.110 suite has 37 cases. Added cases
exercise timer-driven delayed authentication on both providers, xScal queue retirement versus real
forward gaps, and retained-local-row cosmetic refresh without same-name identity bleed. Existing
hop/expiry/MainMenu assertions still run
**after** the repeated cycles, with stale auxiliary/public-team names present.

Native 2.10.102 xScal logs subsequently confirmed two normal same-world loading transitions
without a room reset, but MapMenuData stayed populated. That supports ordinary fast-travel
continuity, **not** native acceptance of the empty-map fallback; keep the latter explicitly
pending in the [acceptance record](hud-xscal-acceptance-2026-09-15.md).

The harness reads provider/scenario parameters from the loaded movie, not its unattached Sprite
(whose `loaderInfo` is null). Tests assert the actual discovered adapter matches the requested
provider. Ruffle 0.6.0 ignores `traceObserver` before its instance exists; install it after
`load()` and report delayed scenario results with `flash.Lib.trace`, not Haxe's on-stage debug
field. This supplies real internal assertions without relying on unsupported inbound callbacks.
The deterministic scenario skips hosted snapshots and never sends a live message. Test timers
stop on success/failure; normal player/browser/server teardown remains automatic. Packaging
asserts the scenario driver is absent from the production SWF. Real GFx/native scheduling and
actual server identity still require manual in-game acceptance.

For the invisible background mod, `scenario=bridge-fast-travel` loads `FCMServerBridge` instead
of `FCMChatWidget`. Its ready-provider mock drives real cache/CHANGE subscriptions through the
two storage provider mocks. Both adapters preserve the generation through short loading
and primary-empty recovery, retire it on a disjoint full roster, expire prolonged loading,
invalidate MainMenu evidence, and release owned subscriptions/timers on shutdown. No chat UI/editor or
live traffic is created. Run the full suite for bridge changes as well as visible-widget changes;
the existing required `hud-ruffle` job includes both scenarios. The visible scenario additionally
asserts `SERVER` exists in its visible, attached tab text field after a room confirmation.

Retained regressions from 0.1.2 use sealed, AS3-style getter-backed provider/event classes,
fresh `fromClient` pushes while `GetDataFromClient` remains stale, original observation-time
expiry, test-provider rejection, duplicate menu reconnect requests and nested getter callbacks.
`BRIDGE-EVENTS PASS` is required on both providers. A healthy reconnect refresh must neither
disconnect from the menu dispatch stack nor discard the established room/cursor. Timers and
subscriptions still terminate on success/failure. These tests cover AVM2 control flow, not native
native storage latency or the cause of a Fallout freeze. The 0.2.0 bridge has no native
connect/disconnect/send path; status is cached in the loader menu.

Bridge 0.1.3 adds `BRIDGE-DIAGNOSTICS PASS` to both provider scenarios. The mock retains the
actual loader menu preparation callback and records its rows; assertions require the correct
version/provider and rejection reason, eight bounded non-actionable diagnostic rows, no player
data, and no provider reads, controls, nonce changes or queued refresh when the menu is built.
Pure tests cover absent/test/unready/menu-loading/list-shape/expiry/read-failure reasons. The
diagnostic labels are cached from the normal observation path; they must not turn opening F11
into a new synchronous native call. This closes the diagnostic-coverage gap, not the still-unproven
cause of the native “Waiting for a fresh world roster” failure.

Bridge 0.1.4 additionally requires `BRIDGE-ERRORS PASS` on both providers. Actual AVM2 Error
objects exercise getter, nested name-processing and subscription failures with distinct numeric
IDs. Each attempt keeps its own phase; a nested callback cannot relabel the outer getter error.
Failed observations cannot create membership or send controls. The cached subscription row shows
successful registrations out of eight plus the latest numeric error, never exception text or
stack/payload data. Pure tests reject invalid, fractional, out-of-range and string error IDs.
The throwing conversion fixture validates its behavior before use: Flash Haxe's `Std.string`
swallows anonymous-object `toString` errors, so an anonymous fixture would falsely test success.
These injected codes are harness evidence only, not a reproduction or diagnosis of the native
0.1.3 screenshot's all-source `read failed` result.

Bridge 0.1.5 extends both error scenarios to test its cached `Missing class` row using actual
AVM2 Error accessors. Only the canonical E1014 class-identifier template is accepted; appended
stack/private text and other messages must show `not reported`. Pure cases cover bounds,
delimiters, non-string values, wrong error IDs and reset. This diagnostic must not establish a
room or send controls. The native 0.1.4 screenshot's processor-entry E1014 is not reproduced by
these injected errors. The combined harness links bridge classes into its movie, not an isolated
packaged bridge movie in GFx, so passing it cannot establish native class-resolution compatibility.

When a local Fallout 76 installation is found (or `FCM_FALLOUT76_DATA` points at its `Data`
directory), preparation extracts `programs/fonts_programs.swf` from the installed Interface BA2
into ignored, temporary simulator output and supplies it to Ruffle. Harness builds resolve the
game aliases directly to `Roboto Condensed` and `Roboto Condensed Bold`, matching the local
`fontconfig_en.txt`; production builds retain `$MAIN_Font`/`$MAIN_Font_Bold`. No game font is
committed or distributed, and Ruffle font metrics remain non-acceptance evidence.

Harness mode has an explicit xScal/ZFE selector. xScal exposes the observed
`__SFECodeObj.chatInterface` object-method contract and receives parsed ActionScript objects. ZFE
exposes `__ZFE.call`, positively answers `chat.v1.getRuntimeInfo` with
`zfe-chat-online-v1`, and receives JSON-string payloads for `chat.v1.*`. The production
`FcmNativeApi.discover()` and provider-specific call routing remain between the widget and these
mocks; the simulator does not call the localhost DEV bridge until the selected provider's real
`sendMessage` surface is invoked. Both mocks expose numeric `Input.*`, while the harness also emits
the loader's bubbling named user-event shape. “X-Cal” and “XS-Cal” are treated as references to the
same xScal provider, not additional invented extender contracts.

The public xScal source at upstream commit `2c073777b8399960122c4971694f5b6e8be2a8ba`
was evaluated and deliberately not retained as an emulator dependency. It provides the MovieRoot
hook, generic callback registry, and `GetXSRuntimeInfo`, but not the installed runtime's
`chatInterface`, relay client, plugin/module system, or `Input.*` surface. The emulator must instead
reproduce a sanitized, versioned contract observed from the Nexus xScal 0.2.16 DLL.

That fixture is `simulator/fixtures/installed-xscal-0.2.16.json`. It records the Nexus DLL's
version, SHA-256, byte size, supported Fallout runtime, exact chat method names, and numeric input
callback names without copying the DLL, endpoint, messages, account identifiers, or credentials.
The browser suite replays authentication gating, cursor polling, synthetic regular/Discord/event
links, Discord-ID targeting, sends, and Insert registration/pressed/unregistration semantics.

`hudmodloader-chat/native-capture/Capture-HudSession.ps1` supplies the native evidence loop. It
attaches read-only to a user-launched Fallout process, fingerprints the exact Fallout/xScal/widget/
HUDModLoader artifacts, tails only log bytes written after capture starts, sanitizes them in real
time, and records that it does not own the game process. It never launches, kills, or modifies the
game and does not copy the DLL. Its PowerShell sanitizer and incremental log reader run in CI.

Linux/Steam Proton uses the schema-compatible `native-capture/capture_hud_session.py`. Its unit tests
(`native-capture/test_capture_linux.py`, including log redaction) run in the CI game-mod job. It validates
the selected `Fallout76.exe` against the supplied installation through `/proc`, fingerprints the
same artifacts, records X11/Wayland session metadata, and tails the same fresh logs. It contains no
window-control or virtual-input integration and sends no process signals; `inputAutomation=false`
is explicit in every Linux manifest. Its process selection, sanitizer, tailer, and fingerprinting
are covered by Linux CI tests.

## Decision

Build a deterministic, browser-driven simulator around the exact production
`FCMChatWidget.swf`. Use Ruffle for AVM2 playback and a purpose-built mock host for HUDModLoader,
SharedHUDTools, ZFE, and xScal contracts. Use it for rapid UI, keybind, input, relay, screenshot,
and failure-path testing.

Do not name its output `zfe.log` or `xscal.log`: those names imply the native providers ran inside
Fallout 76. Emit `sim-zfe.log`, `sim-xscal.log`, JSONL events, screenshots, and a manifest containing
emulator and widget hashes.

Keep a smaller native acceptance tier. If a legally licensed Scaleform GFx 4.6 SDK/player is
available, add a custom GFx host between the simulator and the game. Otherwise use a dedicated
Windows machine with the real game for scheduled, supervised ZFE/xScal smoke tests.

## Feasibility and limits

- The widget already isolates provider discovery/routing in `FcmNativeApi.hx`; most state machines
  already have pure Haxe tests.
- HUDModLoader and xScal are open source, so their object shapes and callbacks can be represented by
  pinned contract fixtures.
- Ruffle runs AVM2 SWFs and provides desktop/web runners, headless screenshots, trace assertions,
  and browser tests for ExternalInterface behavior.
- Autodesk's GFx API supports host-to-movie invocation, movie-to-host callbacks, and explicit key
  and character event injection, making a licensed custom host technically viable.

A standalone player cannot generate authentic provider logs: the native DLLs must run inside the
real Fallout 76 process. Ruffle is not Bethesda's Scaleform build, so font metrics,
`scaleform.gfx.Extensions`, focus, clipping, and text layout can differ. Mock SharedHUDTools verifies
FCM's response to its contract, not actual HUDMenu forwarding or ControlMap suppression. A dummy
`Fallout76.exe` can test only the desktop overlay's process detector; it cannot load this HUD mod.

## Architecture

```text
Playwright scenarios
  ├─ key/character events and provider profile
  ├─ scripted relay replies, latency, disconnects and malformed data
  └─ screenshots/video, state probes and JSONL traces
                    │
                    ▼
Ruffle web player + FCM harness host
  ├─ exact built FCMChatWidget.swf
  ├─ MockSharedHUDTools (editor, menu, named HUD events)
  ├─ MockZFE (__ZFE.call and native-input fallback)
  ├─ MockXScal (chatInterface and generic Input.* dispatcher)
  └─ deterministic clock, relay queue, config store and log sink
```

The harness stays outside the production BA2. Any widget hooks must require an explicit
`fcm_harness` compile define, with a packaging test proving they are absent from production.

Provide two host modes:

1. **Contract host** — lightweight deterministic mocks, used by CI.
2. **Local loader-stack host** — attempts to load the user's locally extracted `hudmenu.swf`,
   `hudmodloader.swf`, and `HUDTools.swf`, with mocks only at game/native boundaries. These assets
   are proprietary/local inputs: never commit or upload them. Failure in Ruffle remains an emulator
   compatibility result, not evidence that the game files are defective.

Neither mode should be described as “running Fallout 76.” They emulate the widget's observed host
contracts. Only M5 runs Fallout 76.

## Milestones

### M0 — one-day compatibility spike

Pin a Ruffle release and SHA, load the current normalized SWF unchanged, capture its first rendered
frame and AVM2 trace, inventory missing APIs, and compare basic text bounds against an in-game
400×260 reference. Stop and choose the GFx-host route if required display/text primitives fail.

Run a second spike against the locally extracted loader stack. Record every missing game object or
callback needed to reach widget registration, rather than silently adding permissive mocks.

Exit: deterministic trace and screenshot artifacts, plus a written go/no-go for M1.

### M1 — provider contract simulator

Implement pinned fixtures:

- ZFE: `__ZFE.call(verb, JSON-string)` with runtime, auth, connect, poll, send, report, input,
  storage, timeout, and malformed-response cases.
- xScal: object/no-argument `chatInterface` methods plus a separate generic callback implementing
  numeric `Input.RegisterKey`, `Input.IsKeyPressed`, and `Input.UnregisterKey` Boolean results.
- SharedHUDTools: visible editor, balanced ownership, submit/cancel callbacks, menu actions, focus
  loss, and missing-submit-callback recovery.

Exit: identical scenarios pass for both profiles and prove provider calls never cross families.

### M2 — programmable UI and input

Automate Insert, text/space/punctuation, backspace/Delete, caret selection, Enter, Escape, Page
Up/Down, row Up/Down, held/repeated/aliased key edges, F11 settings, every binding alias, mouse
wheel, auto-hide, focus loss, reload, and stale callbacks. Cover ordinary/Discord/event links,
emoji/link rows, selected-row colors, resize, wrapping, and clipping.

Each scenario records key edges, mock calls, trace, semantic state, and screenshots. Use only a few
stable golden images; do not make the suite depend on Ruffle font pixels.

Exit: two clean headless runs produce identical semantic results.

## Performance budgets

Measure first, then gate regressions at the correct altitude:

- Advance the movie on a deterministic 30 fps virtual clock; never use wall-clock sleeps for widget
  assertions.
- Keep one browser/context per worker and reset the movie between scenarios. Do not launch a new
  Ruffle/browser process for every keypress or assertion.
- Capture semantic probes continuously, but screenshots only at named checkpoints and video only on
  failure or an explicit debug run.
- Shard the suite by provider and scenario group. Initial CI target: no more than three minutes total,
  1.5 GiB peak RSS per worker, and four workers; M0 records the baseline before these become gates.
- Preserve the widget's existing six-row render slices and instrument each slice. Flag a simulator
  regression above 8 ms or 20% over its pinned baseline, whichever is larger. Treat this as an FCM
  regression signal—not a prediction of native GFx frame time.
- Add 50/125/200/500-row scenarios, long wrapped messages, emoji-heavy rows, and rapid incoming
  batches. Report p50/p95/max render-slice duration, heap/RSS, dropped virtual frames, and artifact
  size.
- Block unexpected external network access. Use in-process fixtures by default; when testing the
  local backend, bind only to loopback on an OS-assigned port.

The local native log reviewed for this plan recorded 78–79-row snapshot completion around 95–99 ms
across scheduled slices and individual poll/render work around 67–68 ms. Those are end-to-end native
observations, not per-frame simulator thresholds; retain them as comparison evidence.

## Automatic teardown contract

Every run receives an unguessable run ID, dedicated temporary directory, exact child-process list,
and OS-assigned ports. Teardown runs from `finally` locally and an `if: always()` CI step:

1. stop scenario input and flush structured logs;
2. capture failure screenshots/video and the run manifest;
3. close pages, browser contexts, and the browser through their owning APIs;
4. request graceful shutdown from the loopback server and Ruffle process;
5. after a five-second deadline, terminate only PIDs recorded for that run, never by broad process
   name;
6. verify every owned PID exited and every allocated port can be rebound;
7. delete the run's temporary directory after artifact copying;
8. fail the test if children, ports, locks, or temporary files remain.

Add a startup orphan audit for prior harness run directories/PID manifests. It may clean only a
validated harness-owned directory and a still-matching recorded process command line. Containerized
CI should use a read-only source mount, writable temporary/artifact mounts, resource limits, and
automatic container removal.

The real-game tier is different: it must not stop `Fallout76`, the production overlay, Steam, ZFE,
or xScal unless the user explicitly authorized that exact test run and the runner recorded the exact
process it launched. On timeout without that authority, stop sending input, collect evidence, mark
the run blocked, and leave the user's applications untouched.

### M3 — relay and recovery laboratory

Use the local backend or deterministic relay fixture for delays, disconnect/reconnect, cursor gaps,
duplicates, retries, rate limits, limited accounts, room changes, and browser-open handoff. Provide
a live panel showing simulated calls/logs while a developer drives the HUD manually.

Exit: every scenario in `hud-recovery.md` is automated or explicitly native-only.

### M4 — optional licensed GFx host

If a licensed Scaleform SDK exists, build a Windows host that loads/advances the production SWF,
injects mock bridge functions, supplies ExternalInterface, translates Windows keydown/up and
character input into `GFx::KeyEvent`/`GFx::CharEvent`, sets the exact viewport, and captures frames.
This improves renderer fidelity but still does not certify Bethesda HUDMenu, provider hooks, fonts,
or ControlMap. Never acquire or redistribute proprietary GFx binaries without a valid license.

### M5 — bounded real-game smoke runner

Use a dedicated Windows QA machine, real installation, test account, and exactly one provider at a
time. Keep it supervised until Bethesda/provider policy and account safety are reviewed. It may
launch the already-installed game, send bounded keys to the game window, capture video/screenshots,
and tail sanitized native logs. It must not read memory, inject code, scan ports, alter gameplay
state, or kill `Fallout76` outside an explicitly owned test run.

The compact matrix is: boot, open/type/edit/submit/cancel, channels/rows, one relay message, one
link, F11 persistence, reload/unload, and provider identification. Native logs are authoritative.

## CI artifacts

After M2, add a non-game `hud-simulator` CI job. On failure upload:

- manifest with commit, source/SWF SHA-256, Ruffle version/SHA, and profile;
- sanitized `events.jsonl`;
- `sim-zfe.log` or `sim-xscal.log` headed `SIMULATED — NOT NATIVE PROVIDER OUTPUT`;
- screenshot/short recording, console trace, and failed assertions.

Use generated fixtures only—no tokens, real messages, stable account IDs, or real membership.

## Local game-file audit (read-only, 2026-09-14)

Confirmed on the mounted Steam installation:

- `Fallout76.exe`: 99,230,048 bytes; SHA-256
  `9def7201736a1d1d6c3833aebfb2d6e1ac9dfc2a6d3ac127cf8443c2d3b1d593`.
- `HUDModLoader.ba2`: BTDX v1 GNRL with exactly `interface/hudmenu.swf`,
  `interface/hudmodloader.swf`, and `interface/HUDTools.swf`.
- Extracted host artifacts validate as: HUDMenu CWS v15/3 frames; HUDModLoader CWS v17/1 frame;
  HUDTools CWS v17/1 frame. Their SHA-256 values are respectively
  `130c1e16dbfc7901adf129d3c7df7318293994a7da13095853ab0511b4364fd4`,
  `e24d707799ba1bd7c58ce2e297ebab2d8f72a19c55a74042adecdfaabf4f3843`, and
  `c0fdaa0f54f0d36c4e84516e2941cc1ead31fa2867a32d5ff18a030eb1dbb5a3`.
- `hudmodloader.ini` registers one `FCMChatWidget` child.
- The active `dxgi.dll` contains xScal/chat capability markers; `xscal.ini` enables chat and points
  at the production relay. The current xScal log identifies Fallout runtime `1.7.25.39`.
- The installed widget archive is BTDX v1 GNRL with one `interface/FCMChatWidget.swf`; that SWF is
  FWS v32 and identifies widget `2.10.85`. The workspace candidate is newer, so this installed copy
  must not be used as evidence for current-source behavior.
- The existing native ZFE log proves real SharedHUDTools editor focus, HUD named key down/up events,
  relay polling, and sliced row rendering occurred in-game. Sanitized timings above came from it.

This review supports the contract-host design and supplies real assets for the private loader-stack
spike. It does not make Ruffle equivalent to Fallout 76, and no local game file was changed.

## Production 2.10.110 verification (2026-09-16)

The complete 37-case suite and the pure Haxe/source/package/SWF/BA2/emoji checks passed for the
final production tree, followed by hosted CI. The provider-identical BA2 was then installed on the
desktop and MSI laptop. Fresh final-build ZFE 0.15.0 logs showed saved-auth and history restoration;
the desktop reached relay-confirmed Server membership without a message-triggered auth refresh.
The native xScal soak evidence belongs to 2.10.109: both machines crossed the former
queue-retirement failure boundary without resync or FCM errors, and the same logic plus compiled
xScal scenarios shipped in 2.10.110. This evidence accepts the released startup/recovery fixes but does not make the simulator
authoritative for new game builds, provider versions, real world hops, or ControlMap suppression.

## Authority matrix

| Surface | Ruffle simulator | Licensed GFx host | Real game |
| --- | --- | --- | --- |
| FCM state/relay logic | authoritative | corroborating | smoke |
| Visual layout | approximate | high fidelity | authoritative |
| SharedHUDTools | simulated | simulated | authoritative |
| Key/character sequences | deterministic | deterministic GFx | authoritative smoke |
| ControlMap suppression | unavailable | unavailable | authoritative |
| ZFE/xScal calls | contract simulation | contract simulation | authoritative |
| Provider logs | simulated labels | simulated labels | authentic |
| General CI | suitable | licensed runner only | unsuitable |

## Evidence anchors

- Autodesk Scaleform player/launcher:
  <https://help.autodesk.com/cloudhelp/ENU/Scaleform-Help/scaleform_help/getting_started/installation_usage/using_scaleform_launcher.html>
- Autodesk GFx keyboard/character events:
  <https://help.autodesk.com/cloudhelp/ENU/Scaleform-Help/scaleform_help/integration_tutorial/integration_game_engine/integration_processing.html>
- Autodesk GFx host/movie communication:
  <https://help.autodesk.com/cloudhelp/ENU/Scaleform-Help/scaleform_help/game_communication.html>
- HUDModLoader: <https://github.com/GitCrazy-wc/hudmodloader>
- xScal: <https://github.com/DCHoaxer/xScal>
- Ruffle: <https://github.com/ruffle-rs/ruffle>

## Ultrawide positioning regression

The compiled `ultrawide` scenario runs with both xScal and ZFE in the required
`hud-ruffle` suite. It exercises production menu callbacks, all compact customization
branches, repeated movement to x=-330, horizontal bounds, INI round-trip, editor
alignment and position-only recovery. Display-tree fixtures exercise all 18 customization
branches, the host's four-level nesting limit, upward/downward menus, off-frame positions,
scaled parents and 16:9/21:9/32:9/small viewport bounds. Hidden and other-mod columns must
remain unchanged. These fixtures represent the pinned host's public tree contract; they
are not a loaded copy of HUDModLoader. Pure config/layout tests and backend
`hudLayoutService` tests cover matching relay validation and saved negative offsets.
Actual 21:9/32:9 host transforms, clipping and F11 menu placement remain native-only:
check both screen edges, open editor, resize, reload, and Reset position on each provider.

Local verification, 2026-09-17: all 52 Playwright cases, 21 pure Haxe suites,
seven backend layout tests, backend typecheck, Haxe compiler diagnostics (only standard-library
warnings), source/package/BA2/SWF and embedded emoji checks passed. Port 41739 was rebound
successfully after Playwright teardown. Rebuilt the local one-entry BTDX v1 GNRL widget
archive while preserving entry metadata; its decoded SWF equals the tested production SWF.

- SWF SHA-256: `d46443ccb42fa62658cc339d6ad9d1cfb90daa56afe8cdca6374f699161f767e`
- BA2 SHA-256: `c98ec17956e6edb330597fa9a7669c055b1567d61675f81deccc201d47dcdb04`

This is an unreleased local candidate retaining the existing version marker. No game install,
backend deployment, hosted CI pass or native ultrawide acceptance is claimed.

Authorized desktop test installation, 2026-09-17 23:24 UTC: with Fallout76 closed,
installed the exact BA2 above to the existing Steam/Proton installation at
`/mnt/ExtraStorage/SteamLibrary/steamapps/common/Fallout76/Data/FCMChatWidget.ba2`.
Removed the background bridge BA2, loader/archive registrations, installed manifest/guide
and cached export; the loader now contains only `FCMChatWidget` and the archive list is
`HUDModLoader.ba2,FCMChatWidget.ba2`. Kept the existing xScal DLL, DEV relay configuration,
native credentials and HUD values. Updated the geometry comment to describe negative X.
The installed decoded SWF equals the tested source artifact. Recoverable original files
and exact-path restore manifest are under
`.extender-backups/before-ultrawide-hud-yy312z1c/` in that game installation.
The game was not launched; native acceptance and relay deployment remain pending.

Authorized local target switch, 2026-09-17 23:36 UTC: with the game closed, changed
only `[Chat] relayEndpoint` in the installed `xscal.ini` to
`wss://falloutchatmod.com/relay` and `[FCMChat] linkUrl` in `Data/FCMChat.ini` to
`falloutchatmod.com/link`. The tested BA2, other settings and native credentials
were preserved. Original configs and exact-path restore manifest are under
`.extender-backups/before-ultrawide-prod-_a6j20lh/`. The local candidate now targets
production; this configuration change did not deploy the backend or launch the game.

## Typing and Server membership renewal

The `typing-renewal` compiled scenario runs against both xScal and ZFE adapters in
`hud-ruffle`. It opens the actual mock SharedHUDTools editor, keeps a draft and selection,
then makes four renewals due using test-owned timestamps. Each send must occur while the
editor is open, retain room/nonce/selected Server tab/history, and refresh the lease only
after the production poll path receives `SERVER-READY`. A repeated immediate tick must
remain throttled. These are deterministic deadline tests, not a real-time native soak.

The same scenario rejects unlinked controls and ZFE without async-control capability,
requires missing confirmations to expire at 60 seconds, and requires expired roster
observations to send LEAVE even during typing. From 2.10.145, pure `test-command.hxml`
covers the 9,999/10,000 millisecond scheduling boundary for both confirmed and
unconfirmed rooms, timer/reply deadline headroom, and unsafe transports. Existing world-hop,
stale-confirmation, roster and packaged-bridge suites remain required.

Native acceptance: stay in the same populated world with fresh roster observations, keep
editing for more than 90 seconds, verify Server remains selected with common history and no
input disruption, then verify editor close, actual travel/world changes and real expiry still
follow their normal behavior. Do not extend observation freshness or lease TTLs to hide a failure.

### Server renewal candidate verification (2026-09-17 local)

The rebuilt 2.10.110 private candidate passed the complete 54-case Ruffle suite,
21 pure Haxe suites, source/package/SWF/BA2/emoji checks, 45 targeted backend
shared-server tests, 6 dashboard bridge-feed tests, and 1,230 overlay unit tests.
Simulator teardown released port 41739. Hosted CI and native acceptance remain pending.

The tested SWF was repacked with the existing BA2 entry metadata preserved.
After confirming Fallout 76 was closed, only the installed widget BA2 was replaced;
production endpoints, provider credentials and UI settings were preserved. The
background bridge remains uninstalled. The previous archive is backed up under
`/mnt/ExtraStorage/SteamLibrary/steamapps/common/Fallout76/.extender-backups/before-typing-renewal-eklofezh`.

- SWF SHA-256: `a98240dbdc0ad5f26f2ba4f5b2c8d8bd857cb6a32f83e22364d1d7ff7d760e69`
- BA2 SHA-256: `e8d47dc8be08fca77115f863e574b28e90e9122a3b0b9d905926a7e5d549c91b`
- Private package: `/home/devotek/Downloads/FCM-HUD-2.10.110-Ultrawide-Server-Renewal-Test-2026-09-17.zip`
- ZIP SHA-256: `f3a4672e55aea513ffc2a4836057b5a80a465e7358321bc7c2302dcae6328137`

The ZIP contains the exact installed archive and production configuration examples.
It is an unreleased test candidate, not a public release. Native testing must still
keep the editor open for more than 90 seconds and verify membership, history, draft
and selection preservation. The separate relay layout-validator deployment is
still needed for persisted extended horizontal offsets through xScal.
