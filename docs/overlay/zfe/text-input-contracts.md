# HUD text input: ZFE and xScal contracts

This describes the current `FCMChatWidget` input routes; the native tests below identify
their tested artifacts and provider versions. One provider-neutral BA2 contains both routes. The widget requires
**one active extender**; if it detects both, it shows a provider-conflict message and stops
discovery. [Provider discovery](../../../game-mods/FCMBridge/FcmNativeApi.hx) and
[route selection](../../../game-mods/FCMBridge/hudmodloader-chat/FcmInputRoute.hx) are the
source of truth. The chat relay transport is separate from keyboard capture; see
[FCM relay integration](native-chat-relay/fcm-integration.md).

## Choose the editor

| Provider | Open-key detection | Text editor | Gameplay-key ownership | When opening fails |
| --- | --- | --- | --- | --- |
| ZFE | Owner-scoped `hotkeys.v1` where supported, plus numeric `Input.*` polling for physical Insert; the legacy chat-key watcher is a compatibility route | Host `SharedHUDTools.TextEdit`, including when `zfe-input-v1` is advertised | HUDTools owns the balanced Fallout ControlMap text lock | Refuse the editor if HUDTools cannot open; do not start an unlocked native draft |
| xScal 0.2.18, default `xscalInputMode=native` | Numeric `Input.RegisterKey` / `Input.IsKeyPressed`; the session begins on the open key's **release** (2.10.157+) | Native `Input.BeginInput` / `PollInput` / `EndInput` session | xScal owns keyboard capture during its session | Native refusal: report unavailable; the player retries with the next press (no automatic retry). Unsupported session API: use the host editor. Malformed ownership or unconfirmed release: block reopening until reload |
| xScal with `xscalInputMode=shared` | Same numeric open-key polling | `SharedHUDTools.TextEdit` | HUDTools owns the ControlMap lock | Refuse entry if the host editor cannot open; controller text entry is unsupported |
| Older xScal without the session API | Same numeric open-key polling | `SharedHUDTools.TextEdit` fallback | HUDTools owns the ControlMap lock | Refuse entry if the host editor cannot open; controller-mode physical typing on this fallback is best effort |

The configured `openKey` comes from `Data/FCMChat.ini` on both providers. Registration and
polling through `Input.*` detect a physical key edge; **registration does not suppress Fallout's
gameplay action**. ZFE keeps its owner hotkey and numeric open-key registration together so
physical Insert can arrive with a controller active. The widget checks HUD-mode and modal
ownership before opening either editor and uses edge latches to avoid opening twice. See
[`FCMChatWidget.openInput`](../../../game-mods/FCMBridge/hudmodloader-chat/FCMChatWidget.hx)
and the [keybind guide](../../../game-mods/FCMBridge/hudmodloader-chat/KEYBINDS.txt).

`Data/FCMChat.ini` also selects the xScal editor. Native typing failed on the
tested Windows laptop with xScal 0.2.18 and froze the game with the author's
0.2.19 build. It worked in the Linux/Steam Proton test with xScal 0.2.18.
The tester approved typing and gameplay-key blocking on the Windows laptop
with xScal 0.2.20, the matching Steam Address Library, the unchanged 2.10.134
BA2, and `xscalInputMode=native`. The available 0.2.20 log confirms startup
and Address Library loading only, so the native session lifecycle is supported
by the tester's report rather than a complete log. On an affected install where `Input.BeginInput` repeatedly returns
`input_unavailable`, set
`xscalInputMode=shared` and restart the game. This explicitly skips xScal's
native text session and uses the HUDModLoader host editor. It does not change
any of the eight configurable action keys or ZFE's editor. The widget keeps
this environment setting when it restores saved appearance settings. There is
no automatic switch on `input_unavailable`, because that same response can
mean another native editor owns the session.

The Windows laptop test with xScal 0.2.18 and HUDModLoader v70 confirmed that
`xscalInputMode=shared` opened the host editor, accepted typed characters,
submitted through xScal, and received one matching relay echo. The user reported
that typing worked. The log does not measure gameplay-key suppression directly;
controller text entry remains unsupported in this mode.

## ZFE: host editor and ControlMap lock

The automatic ZFE route calls the public HUDTools methods in order:

1. `FormatTextEdit(x, y, width, height, font, fontSize, textColor, backgroundColor, alpha)`
   places and styles the visible host entry field.
2. `FormatOnScreenKeyboard(0, -300)` satisfies the host editor's setup contract while keeping
   its 300×180 controller keyboard outside the viewport.
3. `TextEdit(callback, "")` opens the host editor. Enter calls back with a string; Escape or
   Tab calls back with `null`. The widget never mirrors the same text into a second input field.
4. On cancellation, menu handoff, reconnect, failure, or unload, `EndTextEdit()` releases the
   host editor. The widget invalidates its callback generation before requesting that close.

HUDTools owns `ControlMap::StartEditText` and the matching `EndEditText`. The child widget must
not dispatch either event. When a controller is active, HUDTools may initially focus an
off-screen controller field. FCM finds the **visible host entry** through the public display
list and focuses it for physical keyboard typing, including after a delayed host focus handoff.
The host ControlMap lock remains in force. The widget also watches for a lost submit callback:
it recovers an armed Enter draft once and cancels other stale focus loss without logging text.
Implementation: [host editor and focus](../../../game-mods/FCMBridge/hudmodloader-chat/FCMChatWidget.hx).

The ZFE `input.v1.begin/poll/end` decoder is retained for explicit diagnostics. Its
`zfe-input-v1` and `zfe-input-release-v1` capabilities name **owner-scoped text sessions**,
not the `Input.*` physical-key callbacks or the HUDTools ControlMap lock. The local 0.15.0
trial opened such a session while gameplay still responded to M/W. Therefore
[`FcmInputRoute.preferred`](../../../game-mods/FCMBridge/hudmodloader-chat/FcmInputRoute.hx)
selects HUDTools for ZFE even when those capabilities are advertised; the legacy ZFE native
chat-input buffer is not an automatic fallback either. `hotkeys.v1.*` is a third, separate
contract for owned key chords and edge-count polling, not text editing or gameplay suppression.

## Local caret (2.10.152 test candidate)

The unreleased caret candidate draws a blinking two-pixel insertion marker beside the
focused HUDTools entry field. It appears even in an empty input, follows the editor's
actual caret index and resets its blink after typing or movement. The editor retains
Left/Right navigation, selection, insertion and deletion; the widget never rewrites
the draft to display the marker. The marker is a separate, mouse-transparent graphic,
so it cannot enter submitted text, pending rows, message history or the relay.

The existing editor poll updates its position and blink. Focus loss hides the marker;
submit, cancellation, modal handoff and unload remove it. Its coordinates use the
editor's transform and account for text scrolling. A callback from an older editor
generation cannot stop the current poll or remove the current caret.
Basic native xScal caret operation was confirmed by the user on 2026-10-29;
see the [acceptance record](../../testing/hud-xscal-acceptance-2026-09-15.md#native-caret-test--2026-10-29).
The detailed native matrix and fresh ZFE acceptance remain pending.

ZFE and xScal's `xscalInputMode=shared`/host fallback use the actual field selection.
Native xScal retains `Input.BeginInput`/`PollInput`/`EndInput` ownership. A provider
that includes an optional numeric `caretIndex` in its poll snapshot supplies the
zero-based UTF-16 insertion position. The widget reads it on every poll, including
Left/Right/Home/End movement that leaves text and revision unchanged. The display
field stays noneditable and never takes focus; only its graphic and horizontal
scroll change to reveal the insertion point. No additional keys are registered.

The xScal test DLL supplied on 2026-10-28 provides this metadata: a fresh
2026-10-29 desktop log records its availability with HUD 2.10.152, and the user
reports the caret working. That DLL identifies itself as 0.4.31; the released
[0.4.32 source](https://github.com/DCHoaxer/xScal/blob/61b2e5496b8ad2e539a07959a267f79f8c3dc499/src/api/scaleform_callbacks.cpp#L587)
also serializes the requested `caretIndex`. The public 0.4.32 binary was not
installed or independently accepted in this test.
Missing, nonnumeric, fractional, out-of-range or split-surrogate positions hide the
graphic without ending input or switching editors. Older providers continue using
the same native editor without a caret. `xscalInputMode` and route defaults are
unchanged. The bounded `xScal caret metadata available=true/false units=utf16` log
records availability transitions without recording drafts or session tokens.
An isolated drawing failure disables the graphic for that edit and logs once;
native typing and submission continue. Reopening starts a fresh render attempt.

## xScal: native text session

### The session begins on the open key's release

While a session is active, xScal's window subclass consumes every raw keyboard record
(`WM_INPUT`), including key releases, until `EndInput`
([`InputState::FilterKeyboardMessage`](https://github.com/DCHoaxer/xScal/blob/d29fb99/src/input/input_state.cpp#L805-L811)).
Fallout reads the keyboard from those records. Up to 2.10.155 the physical open-key poll
called `BeginInput` on the key-down edge, so the open key's release arrived inside the
session and never reached the game. Fallout then treated Insert as held, and kept
switching a controller player to keyboard and mouse (prompts flicker and the cursor
moves) until alt-tab reset the keyboard. Enter and Escape did not clear it. Players
reported this on 2026-12-06; turning the widget off in xScal removed it.

Since 2.10.157 the key-down edge only arms the session (`_xscalOpenOnReleaseKey`).
On this route a key-down never calls `BeginInput`. A press in a blocked HUD mode such as
`ContainerMode` or under Pip-Boy ownership neither arms nor opens, so it cannot open chat when
the key is released back in the HUD; an unconfirmed prior release only logs the block. While armed, a 16 ms watch
(`watchXscalOpenRelease`) reads the key and calls `BeginInput` only after it has read up on
three consecutive ticks (`XSCAL_OPEN_SETTLE_READS`). `Input.IsKeyPressed` reads
`GetAsyncKeyState`, which reports the release before Fallout's window thread has pumped the
key's `WM_INPUT` break code, and xScal runs the Scaleform callback on a different thread from
that window; the settle lets the break code reach the game first. The watch also keeps the
delay after release to a couple of frames, so the first typed character is not left to the
75 ms navigation poll. A renewed press restarts the count. When the watch settles it also
records the key as up, so a press again before the next 75 ms poll is still a new edge. Any `openInput` call, such as a
key-up HUD action that opens first, disarms the watch, so a quick close cannot be followed by
a second open from the same press. ZFE and `xscalInputMode=shared` use the HUDTools editor and
still open on key-down. Other keys held across the session start
(for example a movement key) still lose their release to xScal. The settle reduces but
cannot strictly guarantee the open key's own break code is pumped first if Fallout's window
thread stalls for several frames. Only an xScal change removes both: pass through raw break
codes for keys whose make code the session did not consume.


The xScal `chatInterface` handles chat transport. Text capture uses the **separate generic
callback** exposed through `__SFCodeObj.call` on the tested build. The adapter calls it with
these exact argument shapes, not ZFE-style JSON payload strings:

```text
call("Input.BeginInput")
call("Input.PollInput", sessionId)
call("Input.EndInput", sessionId)
```

[`FcmNativeApi`](../../../game-mods/FCMBridge/FcmNativeApi.hx) makes those calls;
[`FcmXscalInput`](../../../game-mods/FCMBridge/hudmodloader-chat/FcmXscalInput.hx)
validates their replies. Begin must return a JSON string with `success:true` and a numeric,
integer `sessionId` from 1 through 4,294,967,295. Poll must return a JSON string with
`success:true`, the same session ID, a nondecreasing integer `revision`, bounded `text`, and
`state` of `active`, `submitted`, or `cancelled`. The widget polls every 40 ms and accepts at
most 512 UTF-16 units. The text is a complete native-edited snapshot; the widget never
synthesizes characters from physical key codes. A changed text with an unchanged revision,
wrong session ID, malformed reply, or reversed revision ends and disables the route.

`submitted` dispatches the trimmed nonempty snapshot once; `cancelled` discards it. Both
states end the session. Every successful begin must receive an end on terminal input, modal
handoff, failure, or widget shutdown. `EndInput` has an undocumented return shape on the
tested 0.2.18 DLL. If it does not return Boolean `true`, FCM polls the old ID once and accepts
only `{"success":false,"error":"invalid_session"}` as release confirmation. An unconfirmed
release blocks another open rather than risking two native owners. A validated submitted poll
can still dispatch its message even if cleanup cannot confirm release. See
[`openXscalSessionInput` and `closeXscalSessionInput`](../../../game-mods/FCMBridge/hudmodloader-chat/FCMChatWidget.hx).

`{"success":false,"error":"input_unavailable"}` means xScal refused the native
session. Static inspection of the public 0.2.18 DLL found that it can result
from an existing provider session, failure to locate the foreground game
window, failure to install its window subclass, a changed previously selected
window, or failure to produce the initial session snapshot. The reply
does not identify which condition occurred. Do not open a competing HUDTools
editor; the player may retry. FCM now shows a visible unavailable message.
Earlier diagnostic builds made one bounded `BeginInput` retry after the open key's
release when the key-down attempt was refused; native release probes at 78 ms and 80 ms
returned the same refusal, so refusal does not depend on key dispatch timing. Since 2.10.157
the session only begins after the release settles, so that retry was removed: a refusal shows
the unavailable message and the next press tries again. Idle polls never retry.
A `null` or Boolean `false` begin reply
means the session API is unsupported, so FCM disables that route and uses HUDTools. Other
malformed begin replies make ownership uncertain and block reopening until reload. This
fallback distinction is implemented in
[`openInput`](../../../game-mods/FCMBridge/hudmodloader-chat/FCMChatWidget.hx).

## Keep the APIs separate

| API | Argument and result shape | Purpose |
| --- | --- | --- |
| ZFE `chat.v1.*` | Command plus JSON string | Chat relay transport, not keyboard capture |
| xScal `chatInterface` | ActionScript object or no argument, depending on method | Chat relay transport, not its native text session |
| ZFE `hotkeys.v1.*` | Owner-scoped JSON registration/polling | Configured key chords; does not promise gameplay suppression |
| Provider `Input.RegisterKey` / `Input.IsKeyPressed` / `Input.UnregisterKey` | Numeric Windows virtual-key code; xScal requires Boolean success, ZFE has compatibility reply decoding | Physical key detection/navigation; no ControlMap lock |
| ZFE `input.v1.*` | JSON owner/session payloads | Diagnostic owner-scoped capture; not selected for FCM's visible editor |
| xScal `Input.BeginInput` / `PollInput` / `EndInput` | No begin argument; numeric session ID for poll/end; bounded JSON replies | Native text capture and editing on the tested 0.2.18 provider |
| `SharedHUDTools.TextEdit` / `EndTextEdit` | Host method and callback | Visible host editor and its balanced ControlMap lock |

The same corrected BA2 passed the 75-case Ruffle suite for both providers. In the local
controller-active trial, the tester reported that physical Insert, `MIW` typing without a
controller keyboard, inactive map/movement while editing, and Escape recovery worked on both
ZFE 0.15.0 and xScal 0.2.18. The ZFE log recorded off-screen keyboard placement and host-field
focus in its initial run; the xScal log recorded provider selection, a physical Insert edge,
and `invalid_session` release confirmation. This is evidence for those tested artifacts, not
a blanket guarantee for other extender or HUDModLoader versions.

The fresh Windows laptop test on 2026-09-25 used xScal 0.2.18, HUDModLoader v70,
and the exact 2.10.129 keybind diagnostic BA2. `openKey=PERIOD` registered as
VK 190 and reached FCM twice, but both native begins returned
`input_unavailable`; there was no FCM-owned session or uncertain release.
Typing still failed. The complete 78-case Ruffle suite, including ZFE editor
and rebind flows, passed before installing that BA2. Ruffle exercises the
caller contract; the Windows result shows that xScal's native refusal still
requires provider-side diagnosis.

The follow-up `xscal-native-begin-probe-2` BA2 also failed on the laptop:
`BeginInput` returned `input_unavailable` both while Period was held and
78–80 ms after release on two separate presses. No xScal session was accepted.
This rules out a simple key-release timing fix for that run. The public native
reply gives no reason beyond `input_unavailable`.
An independent interactive-session probe captured three more Period presses
while Fallout 76 remained the foreground process and the same HWND/window-owner
thread throughout. The corresponding native begins were still refused. This
removes a simple focus-loss explanation for that run, but does not identify
the xScal callback thread or its internal refusal branch.

The exact public `dxgi.dll` installed on the laptop (SHA-256
`78cb91d6e9e53bcf97f55dd82a60931aec94cc4cc2b6dc74da198d6b9dd311e4`)
has a `BeginInput` handler at RVA `0x26728`. It returns the same
`input_unavailable` string after either a failed native begin helper (RVA
`0x28a70`) or a failed initial snapshot helper (RVA `0x28bc0`). The begin
helper rejects a nonzero active session, missing/foreign foreground HWND,
`SetWindowSubclass` returning false, or a different previously subclassed
HWND. Its foreground helper (RVA `0x28294`) calls `GetForegroundWindow`,
`GetWindowThreadProcessId`, and `GetCurrentProcessId`. The laptop's actual
`comctl32.dll` exports the imported ordinal 410 as `SetWindowSubclass`; 412
and 413 are `RemoveWindowSubclass` and `DefSubclassProc`. These are static
binary observations, not a live trace through a specific refusal. The
foreground probe makes subclass failure the leading hypothesis for the
laptop, but an xScal callback thread ID or native branch code is still needed
to prove it. The fresh-session path clears the initial text before making its
snapshot, so snapshot failure is unlikely without a race or corruption.
The failure jump after `SetWindowSubclass` does not capture `GetLastError`
or emit a native diagnostic, so the existing log cannot supply the missing
return value.
[Microsoft's `SetWindowSubclass` contract](https://learn.microsoft.com/en-us/windows/win32/api/commctrl/nf-commctrl-setwindowsubclass)
forbids cross-thread subclassing.
