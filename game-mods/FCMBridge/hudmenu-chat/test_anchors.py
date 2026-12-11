#!/usr/bin/env python3
"""Anchor assertions for apply-patch.py (chat.v1 build).

Verifies that all 6 injection anchors used by apply-patch.py are present in a
decompiled HUDMenu.as. Run this against a fresh ffdec export before patching to
confirm the game's HUDMenu has not moved any injection point.

Also verifies that fcm-inject.as contains the chat.v1 call surface and does NOT
contain the removed FCMHUD/1 socket verbs (writeUTFBytes / HELLO~ / SEND~).

Usage:
    python3 test_anchors.py <path/to/decompiled/HUDMenu.as>

Exit codes:
    0 — all assertions pass
    1 — one or more assertions fail (details printed to stderr)

Run without arguments to test fcm-inject.as alone (anchor checks are skipped).
"""
import sys, re, os
HERE = os.path.dirname(os.path.abspath(__file__))
INJECT_AS = os.path.join(HERE, 'fcm-inject.as')
WIDGET_HX = os.path.join(HERE, '..', 'hudmodloader-chat', 'FCMChatWidget.hx')
USER_EVENT_HX = os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmUserEvent.hx')
WIDGET_CONFIG_HX = os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmConfig.hx')
WIDGET_WIRE_HX = os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmWire.hx')
WIDGET_INI = os.path.join(HERE, '..', 'hudmodloader-chat', 'FCMChatWidget.ini')

errors = []
warnings = []

def check(condition, label):
    if not condition:
        errors.append("FAIL: " + label)
    else:
        print("PASS: " + label)

def warn(condition, label):
    if not condition:
        warnings.append("WARN: " + label)

# The ZFE key decoder is verified as a whole by GFx, even for boolean responses.
# Guard both parse and nested-object paths against reintroducing exception dependencies.
native_src = open(os.path.join(HERE, '..', 'FcmNativeApi.hx'), encoding='utf-8').read()
key_decoder = native_src.split('static function inputResultIsTrue', 1)[1].split('static function findXscal', 1)[0]
check('FcmJson.parse(text)' in key_decoder, 'ZFE navigation uses the bounded GFx JSON reader')
check('haxe.Json' not in native_src, 'ZFE navigation decoder has no general JSON parser/printer dependency')

# ZFE 0.15 acknowledges sends and controls in two stages. These receipts run in
# Fallout's GFx VM, where Flash's native JSON global is absent even though Ruffle
# implements it. Keep the receipt decoder on the bounded FcmJson reader.
wire_src = open(WIDGET_WIRE_HX, encoding='utf-8').read()
check('FcmJson.parse(raw)' in wire_src,
      'ZFE async receipt decoder uses the bounded GFx JSON reader')
check('haxe.Json' not in wire_src,
      'ZFE async receipt decoder has no native Flash JSON dependency')

# ---------------------------------------------------------------------------
# 1. Verify fcm-inject.as — chat.v1 API presence + FCMHUD/1 removal
# ---------------------------------------------------------------------------
try:
    inject_src = open(INJECT_AS, encoding="latin1").read()
except FileNotFoundError:
    errors.append("FAIL: fcm-inject.as not found at " + INJECT_AS)
    inject_src = ""

if inject_src:
    # chat.v1 API must be present (delegated to FCMBridge).
    check("fcmSendMessage" in inject_src,
          "fcm-inject.as delegates to FCMBridge.fcmSendMessage (chat.v1)")
    check("_fcmBridge" in inject_src,
          "fcm-inject.as references _fcmBridge field")
    check("fcmSwitchChannelTo" in inject_src,
          "fcm-inject.as calls fcmSwitchChannelTo for channel switching")
    check("fcmChannelSlug" in inject_src,
          "fcm-inject.as uses channel slugs (not UUIDs)")
    check("_fcmChannelSlug" in inject_src,
          "fcm-inject.as tracks active channel as slug string")

    # OpenChatKey must use INSERT (matches the shipped FCM.ini fragment).
    check('"INSERT"' in inject_src,
          'fcm-inject.as default OpenChatKey is INSERT (matches FCM.ini)')

    # FCMHUD/1 socket verbs must be GONE.
    check("writeUTFBytes" not in inject_src,
          "fcm-inject.as does NOT contain writeUTFBytes (FCMHUD/1 removed)")
    check('"HELLO~"' not in inject_src and "'HELLO~'" not in inject_src,
          "fcm-inject.as does NOT contain HELLO~ verb (FCMHUD/1 removed)")
    check('"SEND~"' not in inject_src and "'SEND~'" not in inject_src,
          "fcm-inject.as does NOT contain SEND~ verb (FCMHUD/1 removed)")
    check('"CHAN~"' not in inject_src and "'CHAN~'" not in inject_src,
          "fcm-inject.as does NOT contain CHAN~ verb (FCMHUD/1 removed)")
    check("_fcmHelloSent" not in inject_src,
          "fcm-inject.as does NOT contain _fcmHelloSent (HELLO not needed)")

    # Legacy bridge lookup (for socket) must be gone; ZFE lookup kept.
    # Check for function DEFINITIONS, not comment references.
    check("function fcmFindBridge" not in inject_src,
          "fcm-inject.as does NOT define fcmFindBridge function (legacy socket bridge removed)")
    check("fcmFindZfe" in inject_src,
          "fcm-inject.as still contains fcmFindZfe (__ZFE API lookup)")

    # Field declarations that apply-patch.py writes.
    check("_fcmBridge" in inject_src,
          "fcm-inject.as references _fcmBridge (relay bridge instance)")

    # Self-loader is retained (HUDModLoader-absent standalone path).
    check("fcmSelfLoadBridge" in inject_src,
          "fcm-inject.as retains fcmSelfLoadBridge (standalone self-loader)")
    check("FCMBridge.swf" in inject_src,
          "fcm-inject.as loads FCMBridge.swf via Loader (standalone path)")
    check("fcmStageHasChatWidget" in inject_src
          and "fcmChatWidgetMarker" in inject_src
          and "FCMChatWidget present" in inject_src,
          "fcm-inject.as skips the legacy feed when the HUDModLoader widget is active")

    # ZFE host-pass: HUDMenu shares __ZFE with the child bridge (ZFE 0.9.8
    # child_bridge_access=disabled fix).
    check("fcmPassZfeToBridge" in inject_src,
          "fcm-inject.as defines fcmPassZfeToBridge (host ZFE pass-down for child_bridge_access=disabled)")
    check("hostZfe" in inject_src,
          "fcm-inject.as discovers hostZfe at HUDMenu level before passing")
    check("fcmSetNativeApi" in inject_src,
          "fcm-inject.as calls fcmSetNativeApi on the bridge (injects either provider)")
    check("__SFECodeObj" in inject_src and "__SFCodeObj" in inject_src
          and "chatInterface" in inject_src and "fcmSetNativeApi" in inject_src,
          "fcm-inject.as passes either xScal chat surface when ZFE is absent")
    check('var hostNative:* = hostXscal' in inject_src
          and 'provider:String = (hostXscal != null) ? "xscal" : ""' in inject_src
          and 'hostNative = hostZfe' in inject_src,
          "fcm-inject.as gives explicit xScal chatInterface priority when both extenders are present")
    check('fcmSetNativeApi(hostNative, provider, hostLogger)' in inject_src
          and 'provider = (hostNative != null) ? "legacy" : ""' in inject_src,
          "fcm-inject.as passes the provider hint and quarantines ambiguous __SFCodeObj/logger")
    check('var stage:* = scope.stage' in inject_src
          and 'stageCandidate' in inject_src,
          "fcm-inject.as can find xScal diagnostics on the main stage")

    # Channel table uses slugs, not UUIDs.
    check('"global"' in inject_src or "'global'" in inject_src,
          "fcm-inject.as channel table contains 'global' slug")
    check('"trade"' in inject_src or "'trade'" in inject_src,
          "fcm-inject.as channel table contains 'trade' slug")
    check('"events"' in inject_src or "'events'" in inject_src,
          "fcm-inject.as channel table contains 'events' slug")
    check('"infests"' in inject_src or "'infests'" in inject_src,
          "fcm-inject.as channel table contains 'infests' slug")
    check('"raids"' in inject_src or "'raids'" in inject_src,
          "fcm-inject.as channel table contains 'raids' slug")

    # UUID constants must be gone (they lived in the old fcmChannelUuid table).
    # Slugs ship to ZFE; the relay owns the UUID mapping.
    check("000000000005" not in inject_src,
          "fcm-inject.as does NOT contain raw channel UUIDs (relay owns mapping)")

    check("_fcmInputActive" in inject_src
          and "_fcmInputActive && this._fcmBridge" in inject_src
          and "_fcmNavigationAction" in inject_src,
          "fcm-inject.as gates feed navigation on Insert and de-duplicates action edges")

# ---------------------------------------------------------------------------
# 2. Verify apply-patch.py FIELDS block uses chat.v1 field names
# ---------------------------------------------------------------------------
PATCH_PY = os.path.join(HERE, 'apply-patch.py')
try:
    patch_src = open(PATCH_PY, encoding="latin1").read()
except FileNotFoundError:
    errors.append("FAIL: apply-patch.py not found at " + PATCH_PY)
    patch_src = ""

if patch_src:
    check("_fcmBridge" in patch_src,
          "apply-patch.py FIELDS includes _fcmBridge")
    check("_fcmChannelSlug" in patch_src,
          "apply-patch.py FIELDS includes _fcmChannelSlug (slug, not UUID)")
    # These fields were removed in the chat.v1 rewrite; they must not appear in
    # the FIELDS constant (the generated AS3 code block). The FIELDS string is
    # delimited by triple-quotes; check it specifically, not the whole file.
    import ast
    fields_block = ""
    m_fields = re.search(r"^FIELDS\s*=\s*\(([^)]+)\)", patch_src, re.MULTILINE | re.DOTALL)
    if m_fields:
        # Reconstruct the string value by evaluating the concat safely.
        try:
            fields_block = eval(m_fields.group(0).split("=", 1)[1].strip())
        except Exception:
            fields_block = m_fields.group(1)
    check("_fcmInputActive:Boolean = false" in fields_block,
          "apply-patch.py FIELDS includes Insert-gated input state")
    check("_fcmHelloSent" not in fields_block,
          "apply-patch.py FIELDS constant does NOT include _fcmHelloSent (removed)")
    check("_fcmChannelId:" not in fields_block and '"_fcmChannelId"' not in fields_block,
          "apply-patch.py FIELDS constant does NOT include _fcmChannelId (UUID field removed)")

# ---------------------------------------------------------------------------
# 3. Verify TextChat fragment — FCM.ini
# ---------------------------------------------------------------------------
FRAGMENT_INI = os.path.join(HERE, '..', 'Data', 'ZFE', 'TextChat', 'fragments', 'FCM.ini')
try:
    ini_src = open(FRAGMENT_INI, encoding="utf-8").read()
except FileNotFoundError:
    errors.append("FAIL: FCM.ini fragment not found at " + os.path.normpath(FRAGMENT_INI))
    ini_src = ""

if ini_src:
    check("[TextChat]" in ini_src,
          "FCM.ini has [TextChat] section")
    check("AllowedChannels=" in ini_src,
          "FCM.ini has AllowedChannels key")
    check("DefaultChannel=global" in ini_src,
          "FCM.ini DefaultChannel is global")
    check("OpenChatKey=INSERT" in ini_src,
          "FCM.ini OpenChatKey is INSERT")
    check("EnableTimestamps=true" in ini_src,
          "FCM.ini EnableTimestamps=true")
    check("Endpoint=" in ini_src,
          "FCM.ini has Endpoint placeholder")
    # AllowedChannels must contain all 6 FCM slugs.
    for slug in ("global", "trade", "server", "events", "raids", "infests"):
        check(slug in ini_src,
              "FCM.ini AllowedChannels contains slug: " + slug)

# ---------------------------------------------------------------------------
# 4. Verify FCMBridge.hx — chat.v1 API presence + FCMHUD/1 removal
# ---------------------------------------------------------------------------
BRIDGE_HX = os.path.join(HERE, '..', 'FCMBridge.hx')
try:
    bridge_src = open(BRIDGE_HX, encoding="utf-8").read()
except FileNotFoundError:
    errors.append("FAIL: FCMBridge.hx not found at " + os.path.normpath(BRIDGE_HX))
    bridge_src = ""

if bridge_src:
    post_init_match = re.search(
        r"function postDiscoveryInit\(\):Void \{(.*?)\n    \}",
        bridge_src,
        re.DOTALL,
    )
    post_init_body = post_init_match.group(1) if post_init_match else ""

    # chat.v1 API calls.
    check('"chat.v1.connect"' in bridge_src,
          "FCMBridge.hx calls chat.v1.connect")
    check('"chat.v1.pollEvents"' in bridge_src,
          "FCMBridge.hx calls chat.v1.pollEvents")
    check('"chat.v1.sendMessage"' in bridge_src,
          "FCMBridge.hx calls chat.v1.sendMessage")
    check('"chat.v1.getAuthState"' in bridge_src,
          "FCMBridge.hx calls chat.v1.getAuthState")

    # worldId self-read via BSUIDataManager (EULA-safe).
    check("BSUIDataManager" in bridge_src,
          "FCMBridge.hx reads worldId from BSUIDataManager (EULA §4(F)-safe)")
    check("worldId" in bridge_src,
          "FCMBridge.hx references worldId for server channel binding")
    check("HMAC" in bridge_src.upper() or "hmacSha256" in bridge_src,
          "FCMBridge.hx includes HMAC-SHA256 for worldId control message")
    check("WORLD_CTRL_PREFIX" in bridge_src,
          "FCMBridge.hx defines WORLD_CTRL_PREFIX sentinel for relay intercept")

    # Public send method called by fcm-inject.as.
    check("fcmSendMessage" in bridge_src,
          "FCMBridge.hx exposes public fcmSendMessage()")
    check("fcmSwitchChannelTo" in bridge_src,
          "FCMBridge.hx exposes public fcmSwitchChannelTo()")

    # Channel slugs used (not UUIDs).
    check("CHANNEL_SLUGS" in bridge_src,
          "FCMBridge.hx has CHANNEL_SLUGS array")
    for slug in ("global", "trade", "server", "events", "raids", "infests"):
        check('"' + slug + '"' in bridge_src,
              "FCMBridge.hx CHANNEL_SLUGS contains: " + slug)

    # Legacy socket layer must be GONE.
    check("readUTFBytes" not in bridge_src,
          "FCMBridge.hx does NOT contain readUTFBytes (legacy bridge removed)")
    check("writeUTFBytes" not in bridge_src,
          "FCMBridge.hx does NOT contain writeUTFBytes (legacy bridge removed)")
    check("findLegacyBridge" not in bridge_src,
          "FCMBridge.hx does NOT contain findLegacyBridge (legacy bridge removed)")
    check("isLegacyBridge" not in bridge_src,
          "FCMBridge.hx does NOT contain isLegacyBridge (legacy bridge removed)")
    check('"FCMHUD/1"' not in bridge_src,
          "FCMBridge.hx does NOT reference FCMHUD/1 protocol string")

    # zfe-chat-online-v1 capability check.
    check("zfe-chat-online-v1" in bridge_src,
          "FCMBridge.hx checks for zfe-chat-online-v1 capability at startup")

    # Auth state gate — limited-state rendering + input gate (#device-link).
    check("_authState" in bridge_src,
          "FCMBridge.hx tracks _authState field")
    check('"authenticated"' in bridge_src,
          'FCMBridge.hx compares against "authenticated" authState value')
    check('"limited"' in bridge_src,
          'FCMBridge.hx references "limited" authState value')
    check("fcmCanSend" in bridge_src,
          "FCMBridge.hx exposes public fcmCanSend() for input gate")
    check("fcmLinkHint" in bridge_src,
          "FCMBridge.hx exposes public fcmLinkHint() for hint text")

    # Pinned system notice — relay push of link-code as system channel event.
    check("_pinnedSystemBody" in bridge_src,
          "FCMBridge.hx stores _pinnedSystemBody for link-code pin")
    check('"system"' in bridge_src,
          'FCMBridge.hx special-cases channel == "system" (pinned notice)')
    check("senderUserId" in bridge_src,
          "FCMBridge.hx also checks senderUserId == system for system events")
    check("pinned system notice" in bridge_src.lower() or "pinnedSystemBody" in bridge_src,
          "FCMBridge.hx renders pinned system notice above feed")

    # The legacy renderer assigns the final feed string to GFx htmlText. Keep
    # the same numeric-reference escaping contract as FcmConfig.htmlEscape:
    # named entities are rejected by the Fallout 76 Scaleform parser.
    check('static function htmlEscape(s:String):String' in bridge_src,
          "FCMBridge.hx defines numeric-reference htmlEscape")
    for source, escaped, label in (
        ('StringTools.replace(s, "&", "&#38;")', "&#38;", "ampersand"),
        ('StringTools.replace(s, "<", "&#60;")', "&#60;", "less-than"),
        ('StringTools.replace(s, ">", "&#62;")', "&#62;", "greater-than"),
        ('''StringTools.replace(s, '"', "&#34;")''', "&#34;", "double-quote"),
    ):
        check(source in bridge_src and escaped in bridge_src,
              "FCMBridge.hx htmlEscape covers " + label + " with numeric reference")
    render_match = re.search(r"function renderRecords\(records:Array<String>\):Void \{(.*?)\n    \}\n\n    function setText", bridge_src, re.DOTALL)
    check(render_match is not None,
          "FCMBridge.hx renderRecords body is inspectable for escaping coverage")
    if render_match is not None:
        render_body = render_match.group(1)
        check("htmlEscape(_pinnedSystemBody)" in render_body,
              "FCMBridge.hx escapes the pinned system body before htmlText")
        check("htmlEscape(name)" in render_body and "htmlEscape(body)" in render_body,
              "FCMBridge.hx escapes remote sender and body before htmlText")

    # Gate in fcmSendMessage must block when not authenticated.
    check("send blocked" in bridge_src or "_authState != \"authenticated\"" in bridge_src,
          "FCMBridge.hx fcmSendMessage blocks send when authState != authenticated")

    # worldId sends must still be unblocked by the auth gate (HMAC channel, not normal send).
    # The sendWorldIdControl call goes directly to _api.call, bypassing the _authState check.
    check("sendWorldIdControl" in bridge_src,
          "FCMBridge.hx sendWorldIdControl is separate from gated fcmSendMessage")

    # ZFE host-inject: fcmSetZfe lets the parent SWF share __ZFE with the child
    # (child_bridge_access=disabled fix for ZFE 0.9.8).
    check("fcmSetZfe" in bridge_src,
          "FCMBridge.hx exposes public fcmSetZfe() for host-injected ZFE reference")
    check("postDiscoveryInit" in bridge_src,
          "FCMBridge.hx has postDiscoveryInit() helper (shared by self-discovery and host-inject paths)")
    check("_zfeInjectedByHost" in bridge_src,
          "FCMBridge.hx tracks _zfeInjectedByHost to guard against double-init")
    check("FcmNativeApi.discover" in bridge_src and "fcmSetNativeApi" in bridge_src,
          "FCMBridge.hx discovers and accepts either native chat provider")
    check("probeChatCapability" in bridge_src
          and "if (!_api.probeChatCapability())" in post_init_body
          and "chat.v1.getRuntimeInfo" not in post_init_body,
          "FCMBridge.hx probes the selected provider without an unconditional ZFE runtime call")

# ---------------------------------------------------------------------------
# 4c. Verify FCMChatWidget tab renderer lifecycle
# ---------------------------------------------------------------------------
# The widget previously rendered the borderless TextField tab strip at startup,
# then added HUDButton tabs in the exact same row on a SERVER-tab transition.
# This source-level guard keeps the mutually-exclusive renderer invariant in the
# CI job that already validates game-mod sources.
try:
    widget_src = open(WIDGET_HX, encoding="utf-8").read()
except FileNotFoundError:
    errors.append("FAIL: FCMChatWidget.hx not found at " + os.path.normpath(WIDGET_HX))
    widget_src = ""

if widget_src:
    try:
        widget_config_src = open(WIDGET_CONFIG_HX, encoding="utf-8").read()
    except FileNotFoundError:
        widget_config_src = ""
    check('scrollUpKey:String     = "Up"' in widget_config_src
          and 'scrollDownKey:String   = "Down"' in widget_config_src
          and 'scrollBottomKey:String = ""' in widget_config_src
          and 'case "scrollupkey"' in widget_config_src
          and 'case "scrolldownkey"' in widget_config_src
          and 'case "scrollbottomkey"' in widget_config_src,
          "FcmConfig exposes opt-in scroll key settings with an unset newest binding")
    check('scrollUpKey=" + scrollUpKey' in widget_config_src
          and 'scrollDownKey=" + scrollDownKey' in widget_config_src
          and 'scrollBottomKey=" + scrollBottomKey' in widget_config_src,
          "FcmConfig persists all scroll key settings")
    check('scrollUpKey=Up' in open(os.path.join(os.path.dirname(WIDGET_HX), "FCMChat.ini"), encoding="utf-8").read()
          and 'scrollDownKey=Down' in open(os.path.join(os.path.dirname(WIDGET_HX), "FCMChat.ini"), encoding="utf-8").read()
          and 'scrollBottomKey=' in open(os.path.join(os.path.dirname(WIDGET_HX), "FCMChat.ini"), encoding="utf-8").read(),
          "FCMChat.ini ships default arrow scrolling and no scroll-to-bottom bind")
    check('scrollDirection(raw:String, configuredUp:String = "Up", configuredDown:String = "Down")' in open(os.path.join(os.path.dirname(WIDGET_HX), "FcmCommand.hx"), encoding="utf-8").read()
          and 'physicalNavigationAction' in open(os.path.join(os.path.dirname(WIDGET_HX), "FcmCommand.hx"), encoding="utf-8").read(),
          "FcmCommand supports configurable named and physical scroll actions")
    check("tf.wordWrap = wrap" in widget_src and "tf.autoSize = wrap ?" in widget_src
          and "contentTf.height =" not in widget_src and "FcmFeedWrap" not in widget_src,
          "Styled message text uses native wrapping and automatic height without manual shrink")
    check('"chat render unavailable"' not in widget_src and "_logTf.text = !_connected" in widget_src,
          "Rendering failure uses a gated text fallback")
    widget_build = open(os.path.join(os.path.dirname(WIDGET_HX), "build.hxml"), encoding="utf-8").read()
    check("-D haxeJSON" in widget_build, "Widget bundles JSON instead of requiring native Flash JSON")
    check("|| !_hudLayoutSupported" in widget_src and 'extractJsonBool(state, "canSaveHudLayout")' in widget_src,
          "HUD layout commands require the authenticated backend capability")
    check("static inline var USE_NATIVE_INPUT:Bool = true;" in widget_src,
          "FCMChatWidget attempts native input lazily on open")
    check('if (low == "false" || low == "true") return "";' in widget_src,
          "FCMChatWidget never renders bare boolean input responses as chat text")
    check("runStartupProbe()" not in widget_src,
          "FCMChatWidget never activates native input during startup")
    native_open = re.search(
        r"function openInputNative\(\):Bool \{(.*?)\n    \}",
        widget_src,
        re.DOTALL,
    )
    if native_open is None:
        check(False, "FCMChatWidget defines the lazy native input open path")
    else:
        native_body = native_open.group(1)
        clear_pos = native_body.find('callTop("clearChatInput", "{}")')
        read_pos = native_body.find('callTop("readChatInput", "{}")')
        visible_pos = native_body.find("_inputOpen   = true;")
        check(clear_pos >= 0 and read_pos > clear_pos and visible_pos > read_pos,
              "FCMChatWidget clears and verifies native input before showing it")
        check("activation buffer not clear; falling back" in native_body,
              "FCMChatWidget falls back when native activation leaves text behind")
    check("function openInputSharedHudTools" in widget_src,
          "FCMChatWidget retains the SharedHUDTools compatibility editor")
    check("_nativeInputCommandFailed" in widget_src
          and "closeInputNative(true)" in widget_src
          and "_nativeInputUsable = false;" in widget_src,
          "FCMChatWidget disables native input after an in-session helper failure")
    check('var finalRaw:String = callTop("readChatInput", "{}");' in widget_src
          and "final read helper failed; dropping submit" in widget_src,
          "FCMChatWidget drops a submit when the final native buffer read fails")
    check("PlatformChangeEvent" not in widget_src
          and "forceKeyboardPlatform" not in widget_src,
          "FCMChatWidget does not inject an undocumented platform-change event")
    check("function showHudLoaderMenu" in widget_src
          and 'Reflect.field(_hudTools, "ShowMenu")' in widget_src
          and 'Reflect.field(_hudTools, "CloseMenu")' in widget_src
          and 'active && !_inputOpen' in widget_src
          and 'action == "F11"' in widget_src,
          "FCMChatWidget toggles the HUDModLoader menu on F11")
    rebuild_match = re.search(
        r"function rebuildChannelTabs\(\):Void \{(.*?)\n    \}",
        widget_src,
        re.DOTALL,
    )
    check(rebuild_match is not None,
          "FCMChatWidget defines rebuildChannelTabs")
    if rebuild_match is not None:
        rebuild_body = rebuild_match.group(1)
        check("buildChannelTabs()" not in rebuild_body,
              "FCMChatWidget never overlays HUDButtons on the static tab strip")
        # renderTabs() redraws the main and static sub-tab rows (GUILD and PM are main tabs).
        check("renderTabs()" in rebuild_body or "renderSubTabs()" in rebuild_body,
              "FCMChatWidget rebuilds the static tab strip on world changes")

    check("hmacSha256Hex" not in widget_src,
          "FCMChatWidget does not ship a forgeable relay-control HMAC secret")
    check("jsonObjectEnd" in widget_src,
          "FCMChatWidget uses string-aware JSON object boundaries")
    check("findBSUI()" in widget_src,
          "FCMChatWidget resolves BSUIDataManager through the HUDModLoader-safe finder")
    check("function readLocalPlayerNameFromData" in widget_src
          and "isLocalPlayer" in widget_src
          and "characterName" in widget_src,
          "FCMChatWidget can inspect the local PlayerListData character candidate")
    check("function readNamedData" in widget_src
          and "CharacterInfoData" in widget_src,
          "FCMChatWidget can inspect the CharacterInfoData character candidate")
    check("function readAccountDisplayName" in widget_src
          and 'getBSUIData(mgr, "AccountInfoData")' in widget_src,
          "FCMChatWidget reads the public Fallout handle from AccountInfoData")
    check(re.search(r"^\s*function readDisplayNameWithAccountFallback", widget_src,
                    re.MULTILINE) is None,
          "FCMChatWidget has no obsolete compatibility resolver")
    version_match = re.search(r'static inline var VERSION:String\s*=\s*"(\d+\.\d+\.\d+)";', widget_src)
    build_doc = open(os.path.join(os.path.dirname(WIDGET_HX), "BUILD.md"), encoding="utf-8").read()
    check(version_match is not None and f"**Widget version:** {version_match.group(1)}." in build_doc,
          "FCMChatWidget source version matches the documented test build")
    check('FcmAuthFlow.classify' in widget_src
          and 'transport accepted; xScal auth pending' in widget_src
          and 'xScal auth state' in widget_src,
          "FCMChatWidget classifies pending and terminal xScal auth states")
    receipt_guard = 'if (rawChannel == "system" && senderUserId == "system" && StringTools.startsWith(body, "FCMACK/1;"))'
    check(receipt_guard in widget_src
          and 'acceptOutboxReceipt(body);\n                continue;' in widget_src,
          "HUD delivery receipts require a private system event and bypass chat rendering")
    check('if (_api.provider == FcmNativeApi.XSCAL)' in widget_src
          and 'refreshAuthState();' in widget_src
          and 'isPendingTransportResponse' in widget_src,
          "FCMChatWidget refreshes xScal auth during polling and ignores pending transport responses")
    check('FcmInputRoute.preferred(provider, _ownedInputUsable,' in widget_src
          and 'if (route == FcmInputRoute.XSCAL_SESSION)' in widget_src
          and 'openXscalSessionInput()' in widget_src
          and 'else if (route == FcmInputRoute.SHARED) openInputSharedHudTools();' in widget_src
          and 'text editor unavailable; no ControlMap lock, input refused' in widget_src,
          "FCMChatWidget routes ZFE to the ControlMap editor and xScal to its native session")
    check("function dispatchEditText" not in widget_src
          and "_editTextLockOwned" not in widget_src
          and "BSUIDataManager.dispatchEvent" not in widget_src,
          "FCMChatWidget does not dispatch ControlMap events from the child widget")
    check('FcmCommand.externalInputClosePath' in widget_src
          and 'function closeInputSharedHudTools' in widget_src
          and 'EndTextEdit' in widget_src,
          "FCMChatWidget closes SharedHUDTools before named social/input actions")
    check("FcmNativeApi.discover" in widget_src and "supportsNativeInput" in widget_src,
          "FCMChatWidget selects the provider and avoids ZFE-only input on xScal")
    check("startPhysicalNavigation" in widget_src
          and "Input.RegisterKey" in widget_src
          and "isPhysicalKeyPressed" in widget_src
          and "stopPhysicalNavigation" in widget_src,
          "FCMChatWidget polls registered physical keys when HUDModLoader collapses Page actions")
    load_config_at = widget_src.find("loadPersistedConfig();")
    physical_navigation_at = widget_src.find("startPhysicalNavigation();", load_config_at + 1)
    connect_at = widget_src.find("startConnect();", physical_navigation_at + 1)
    check(load_config_at >= 0 and physical_navigation_at > load_config_at and connect_at > physical_navigation_at,
          "FCMChatWidget starts physical navigation at provider discovery, before the relay connect")
    check("_api == null || !_connected) return;\n        stopPhysicalNavigation();" not in widget_src
          and "!_physicalNavReady || _api == null || !_connected" not in widget_src,
          "FCMChatWidget physical navigation is not gated on the relay session")
    check("inputDispatcherName" in widget_src and "lastInputResponse" in widget_src,
          "FCMChatWidget logs which Input.* dispatcher accepted registration and the raw response")
    check("FcmCommand.virtualKeyCode" in widget_src
          and "_physicalOpenKey" in widget_src
          and "physical openKey edge" in widget_src
          and "keyCode != _physicalOpenKey" in widget_src,
          "FCMChatWidget polls the configured openKey through Input.* on both providers")
    check("_api.provider != FcmNativeApi.ZFE" in widget_src
          and "xScal has no ZFE isChatKeyPressed command" in widget_src,
          "FCMChatWidget keeps the ZFE-only open-key poll off xScal")
    check("physicalNavigationAction" in widget_src
          and "VK_PAGEUP:Int = 0x21" in widget_src
          and "VK_PAGEDOWN:Int = 0x22" in widget_src,
          "FCMChatWidget uses configured physical navigation and documented Page Up/Page Down virtual-key codes")
    check("probeChatCapability" in widget_src
          and "if (!_api.probeChatCapability())" in widget_src,
          "FCMChatWidget probes only the selected provider capability")
    check('MENU_ACTION_TIMEOUT_MS' in widget_src
          and 'true, false, MENU_ACTION_TIMEOUT_MS' in widget_src,
          "FCMChatWidget uses a positive repeatable HUDTools menu timeout")
    check('closeHudLoaderMenuAfterStateChange();' in widget_src
          and 'Auto-hide: ON' in widget_src and 'Auto-hide: OFF' in widget_src,
          "FCMChatWidget refreshes the auto-hide label after toggling")
    check('FcmEmoji.plan(' in widget_src
          and 'FcmEmojiRenderer.decorate' in widget_src,
          "FCMChatWidget renders emojis only in the shared presentation layer")
    check('FcmCommand.isRelink(s)' in widget_src
          and 'function requestRelink' in widget_src
          and 'CLEAR_AUTH_COMMAND:String = "clearChatAuth"' in widget_src,
          "FCMChatWidget exposes a guarded local-auth relink command")
    check('FcmConfig.hudTransportMessageId(hudTransport)' in widget_src
          and 'FcmConfig.hudTransportHasStar(hudTransport)' in widget_src
          and 'FcmConfig.hudTransportStarColor(hudTransport)' in widget_src,
          "FCMChatWidget decodes native-known HUD identity and cosmetics transport")
    check('extractJsonBool(obj, "supporterStar")' in widget_src
          and 'supporterStarPresent' in widget_src
          and 'var rawTag:String' in widget_src
          and 'SupporterStarBitmap' not in widget_src
          and 'setImageSubstitutions' not in widget_src
          and 'function makeSupporterStar' in widget_src
          and 'function buildFeedMessageRow' in widget_src
          and 'FcmStarLayout.markerSpaces' in widget_src
          and 'star.visible = false' in widget_src
          and 'authorBounds.x - slotBounds.x >= markerBounds.width + STAR_CONTENT_GAP' in widget_src
          and 'FcmConfig.supporterStarColor' in widget_src
          and 'row.addChild(star)' in widget_src
          and 'U+2605' not in widget_src
          and '★' not in widget_src,
          "FCMChatWidget renders supporter stars as guarded row-local vector geometry, never as a HUD glyph or image")
    check('function reconcileOwnEcho' in widget_src
          and 'FcmEcho.choose' in widget_src
          and 'localSendId' in widget_src
          and 'sendAccepted' in widget_src
          and 'rec.pending = false' in widget_src
          and 'ownEchoMatched=' in widget_src
          and 'ownEchoFallback=' in widget_src
          and 'allowPreAck' in open(os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmEcho.hx'), encoding='utf-8').read()
          and 'optimisticUpdated=' in widget_src,
          "FCMChatWidget reconciles self-sends against authoritative live events")
    check('pending:Bool' in widget_src
          and 'addOptimisticEcho' in widget_src
          and 'pending: true' in widget_src
          and 'nextLocalSendId' in widget_src
          and 'removeOptimisticRecord(localSendId)' in widget_src
          and 'continue;' in widget_src,
          "FCMChatWidget creates one canonical send row and completes it in place")
    check('var ackTransportMessageId:String = FcmConfig.hudTransportMessageId(ackHudTransport);' in widget_src
          and 'var ackSupporterStar:Bool = FcmConfig.supporterStarPresent(' in widget_src
          and 'FcmConfig.hudTransportHasStar(ackHudTransport)' in widget_src
          and 'FcmConfig.hudTransportStarColor(ackHudTransport)' in widget_src
          and 'var ackCosmeticsKnown:Bool' in widget_src
          and 'awaiting authoritative live echo' in widget_src
          and 'ackCosmetics=' in widget_src,
          "FCMChatWidget keeps authoritative cosmetics as the source of truth after a stripped send acknowledgement")
    check('_feedLayer' in widget_src
          and '_feedRows:Array<FeedRowView>' in widget_src
          and 'makeFeedTextField("", viewportWidth, fs + 8, true)' in widget_src
          and 'row.addChild(channelTf)' not in widget_src
          and 'contentTf.x = box.x' not in widget_src
          and 'row.addChild(contentTf)' in widget_src
          and 'rendered.view.y = contentY' in widget_src
          and '_feedContentLayer.y = -_feedScrollY' in widget_src
          and 'contentTf.y + authorBounds.y' in widget_src
          and 'localToGlobal' not in widget_src
          and 'globalToLocal' not in widget_src,
          "FCMChatWidget keeps text and supporter markers in one deterministic row-local layout")
    feed_row = widget_src.split('function buildFeedMessageRow', 1)[1].split('function buildFeedNoticeRow', 1)[0]
    check('contentTf.text = runs.text;' in feed_row
          and 'runs.nameStart, runs.nameEnd, FONT_BOLD, nameColor' in feed_row
          and 'runs.nameEnd, runs.statusStart, FONT_BODY, _cfg.textColor' in feed_row
          and 'function formatFeedRange' in widget_src
          and 'tf.setTextFormat(' in widget_src,
          "FCMChatWidget formats exact name and body ranges without HTML color inheritance")
    check('static inline var LOG_INPUT_GAP:Int     = 4;' in widget_src
          and 'var logBottom:Int = h - _cfg.effectiveInputHeight() - LOG_INPUT_GAP;' in widget_src
          and '_logTf.height = logHeight;' in widget_src
          and 'var input = _cfg.inputRect();' in widget_src,
          "FCMChatWidget keeps the feed clip rectangle above the top-level HUDTools input")
    check('function formatSharedInput():Void' in widget_src
          and '[x + input.x, y + input.y, input.width, input.height, FONT_BODY,' in widget_src
          and '_cfg.effectiveInputFontSize(), nh(_cfg.inputTextColor), nh(_cfg.inputBgColor), _cfg.bgAlpha]' in widget_src
          and 'refreshSharedInputLayout();' in widget_src,
          "FCMChatWidget applies input bounds, colors and opacity to the actual SharedHUDTools editor")
    check('function snapLogToBottom():Void' in widget_src
          and '_feedScrollY = _feedMaxScrollY' in widget_src
          and 'applyFeedScroll();' in widget_src,
          "FCMChatWidget snaps row-local feed content to the visible area above the input")
    check('function scheduleEchoPoll():Void' in widget_src
          and '_sendEchoPollTimer' in widget_src
          and 'scheduleEchoPoll();' in widget_src,
          "FCMChatWidget polls immediately after a successful send for the authoritative echo")
    check('var localUserId:String = _relayUserId.length > 0 ? _relayUserId : _userId;' in widget_src
          and 'ownCosmeticsForSend()' in widget_src
          and 'addOptimisticEcho(slug, raw, "", ownCosmetics.tag, ownCosmetics.supporterStar,' in widget_src
          and 'new Timer(1, 1)' in widget_src
          and 'updateOptimisticRecord(localSendId, messageId, ackTag,' in widget_src
          and 'cosmeticsKnown' in widget_src
          and 'seedOwnCosmeticsFromHistory' in widget_src
          and 'senderUserId: senderUserId' in widget_src,
          "FCMChatWidget paints one tokenized row before the synchronous send and reconciles after the ACK")
    wire_path = os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmWire.hx')
    check('FcmWire.findEventsArrayStart(rs)' in widget_src
          and os.path.exists(wire_path)
          and 'class FcmWire' in open(wire_path, encoding='utf-8').read(),
          "FCMChatWidget accepts whitespace-safe chat.v1 events responses")
    fallout_name_match = re.search(
        r"function readFalloutDisplayName\([^)]*\):String \{(.*?)\n    \}\n\n    function hasResolvedDisplayName",
        widget_src,
        re.DOTALL,
    )
    check(fallout_name_match is not None,
          "FCMChatWidget defines an inspectable Fallout public-name resolver")
    if fallout_name_match is not None:
        fallout_name_body = fallout_name_match.group(1)
        check("readAccountDisplayName(mgr)" in fallout_name_body
              and "readLocalPlayerNameFromData" in fallout_name_body
              and 'readNamedData(mgr, "CharacterInfoData")' in fallout_name_body
              and "selectFalloutDisplayName(accountName, localName, characterInfoName)" in fallout_name_body,
              "FCMChatWidget makes AccountInfoData authoritative over character candidates")
    ready_match = re.search(
        r"function hasResolvedDisplayName\(\):Bool \{(.*?)\n    \}\n\n    /\*\*",
        widget_src,
        re.DOTALL,
    )
    check(ready_match is not None,
          "FCMChatWidget defines an inspectable Fallout identity readiness gate")
    if ready_match is not None:
        ready_body = ready_match.group(1)
        check("_falloutIdentityReady" in ready_body
              and "isUsableFalloutDisplayName" in ready_body
              and "_characterIdentityReady" not in ready_body,
              "FCMChatWidget readiness gate requires the Fallout account handle")
    check("function hasResolvedDisplayName():Bool" in widget_src,
          "FCMChatWidget has an explicit non-placeholder identity gate")
    start_connect_match = re.search(
        r"function startConnect\(\):Void \{(.*?)\n    \}\n\n    /\*\*",
        widget_src,
        re.DOTALL,
    )
    check(start_connect_match is not None,
          "FCMChatWidget defines an inspectable connect lifecycle")
    if start_connect_match is not None:
        start_connect_body = start_connect_match.group(1)
        reset_identity = start_connect_body.find("resetFalloutIdentity();")
        refresh_identity = start_connect_body.find("refreshDisplayName();")
        identity_gate = start_connect_body.find("if (!hasResolvedDisplayName())")
        identity_retry = start_connect_body.find("scheduleConnectRetry()", identity_gate)
        native_connect = start_connect_body.find('call("chat.v1.connect"', identity_gate)
        check(reset_identity >= 0 and refresh_identity > reset_identity,
              "FCMChatWidget resets cached Fallout identity before each connect probe")
        check(identity_gate >= 0 and identity_retry > identity_gate and native_connect > identity_retry,
              "FCMChatWidget defers native connect until HUD identity is resolved")
    refresh_match = re.search(
        r"function refreshDisplayName\([^)]*\):Void \{(.*?)\n    \}\n\n    // BSUIDataManager",
        widget_src,
        re.DOTALL,
    )
    check(refresh_match is not None,
          "FCMChatWidget defines an inspectable HUD identity refresh path")
    if refresh_match is not None:
        refresh_body = refresh_match.group(1)
        check("readFalloutDisplayName" in refresh_body
              and "readDisplayNameWithAccountFallback" not in refresh_body
              and "chat.v1.connect" not in refresh_body
              and "reconcileDisplayName" not in refresh_body,
              "FCMChatWidget keeps refreshDisplayName account-authoritative and observation-only")
    check("_lastSentDisplayName" not in widget_src
          and "reconcileDisplayName" not in widget_src,
          "FCMChatWidget has no cached late-identity native reconnect path")
    check("openInputSharedHudTools();" in widget_src
          and "ZFE uses the host-owned SharedHUDTools editor" in widget_src
          and "xScal defaults to its native" in widget_src
          and "_cfg.xscalInputMode" in widget_src
          and "text editor unavailable; no ControlMap lock, input refused" in widget_src,
          "FCMChatWidget keeps provider-specific input ownership explicit")
    try:
        user_event_src = open(USER_EVENT_HX, encoding="utf-8").read()
    except FileNotFoundError:
        user_event_src = ""
    check('FcmUserEvent.action(e)' in widget_src
          and 'FcmUserEvent.isDown(e)' in widget_src
          and 'untyped event[field]' in user_event_src
          and 'Reflect.getProperty(event, field)' in user_event_src,
          "FCMChatWidget reads native HUDModLoader getter event fields")
    check("FcmCommand.navigationAction" in widget_src
          and "FcmCommand.navigationEdgeIsNew" in widget_src
          and "_navigationActionsDown" in widget_src
          and "FcmCommand.actionKey(action)" in widget_src
          and "function clearNavigationLatches" in widget_src
          and "Page actions switch channels" in widget_src,
          "FCMChatWidget handles one-shot channel actions without a selection mode")
    check("FcmCommand.feedNavigationEnabled(_inputOpen, _hidden)" in widget_src
          and "navAction == \"feed-up\"" in widget_src
          and "navAction == \"feed-down\"" in widget_src
          and "navAction == \"feed-bottom\"" in widget_src
          and "function scrollUp" in widget_src
          and "function scrollDown" in widget_src,
          "FCMChatWidget maps configured scroll actions only while Insert owns the feed")
    check("_fcmNavigationAction:String = \"\"" in patch_src
          and "_fcmNavigationDown:Array = []" in patch_src
          and "fcmNavigationIsDown" in inject_src
          and "fcmNavigationMarkDown" in inject_src
          and "fcmNavigationClear" in inject_src
          and "_fcmNavigationAction = \"\"" in inject_src,
          "HUDMenu patch carries independent standalone navigation edge latches")
    check('normalized == "prevpage"' in inject_src
          and 'normalized == "pageup"' in inject_src
          and "public function fcmSwitchChannelPrev" in inject_src
          and "fcmSwitchChannelPrev" in bridge_src,
          "standalone HUD path handles previous-page channel switching")
    check('normalized == "arrowup"' in inject_src
          and 'normalized == "arrowdown"' in inject_src
          and "fcmScrollUp" in bridge_src
          and "fcmScrollDown" in bridge_src
          and "fcmScrollToBottom" in bridge_src,
          "standalone HUD path handles arrow scrolling and Home/End newest")
    check('function runEventPollSafely' in widget_src
          and 'function runWorldPollSafely' in widget_src
          and 'runEventPollSafely();' in widget_src
          and 'runWorldPollSafely();' in widget_src
          and 'function(_) { pollEvents(); }' not in widget_src
          and 'function(_) { checkWorldId(); }' not in widget_src
          and 'isolated timer exception phase=' in widget_src,
          "FCMChatWidget isolates both five-second timer boundaries with phase diagnostics")
    check('function startXscalWarmup' in widget_src
          and 'function runXscalWarmupSafely' in widget_src
          and 'XSCAL_WARMUP_MS:Int = 250' in widget_src
          and 'XSCAL_WARMUP_MAX:Int = 20' in widget_src
          and 'startXscalWarmup();' in widget_src,
          "FCMChatWidget drains xScal initial history during a bounded warm-up")
    check('function fcmHandleHostUserEvent' in widget_src
          and 'return _inputOpen;' in widget_src
          and 'fcmFindChatWidget' in inject_src
          and 'Reflect.callMethod(modern, modernHandler' in inject_src,
          "HUDMenu hands named actions to the modern widget before vanilla consumption")
    check('var eventCount:Int = 0;' in bridge_src
          and 'function startInitialHistoryDrain' in bridge_src
          and 'function markSeenLegacyEvent' in bridge_src
          and 'MAX_MSGS:Int     = 125' in bridge_src,
          "legacy bridge drains the bounded history and deduplicates provider replay")
    check('if (previousWorldId.length > 0 && previousWorldId != worldId)' in bridge_src
          and 'clearServerRecords("world changed")' in bridge_src,
          "legacy bridge clears ephemeral server history on world changes")
    check('_sendTimers.remove(' not in widget_src and '_sendTimers.splice(timerIndex, 1)' in widget_src
          and 'deferred callback failed:' in widget_src,
          "deferred send cleanup uses GFx-compatible splice inside a guarded callback")
    check('_rosterSnapshots.keys()' not in widget_src and '_rosterCallbacks.keys()' not in widget_src,
          "roster lifecycle avoids runtime Map key iterator dependencies")
    check('widgetMustRequestHistoryResync'  in widget_src
          and '_history.needsRecovery(_authState == "authenticated", flash.Lib.getTimer())' in widget_src
          and 'FcmWire.isDroppedEvent' in widget_src
          and 'droppedCount' in widget_src,
          "FCMChatWidget gates shared recovery on authentication and advances over dropped markers")
    check('function runAfterConfigSafely' in widget_src
          and 'function runInitSafely' in widget_src
          and 'function onInputSubmitSafely' in widget_src,
          "FCMChatWidget guards config, startup, and input callback boundaries")
    roster_src = open(os.path.join(os.path.dirname(WIDGET_HX), "FcmRoster.hx"), encoding="utf-8").read()
    live_roster_src = widget_src.split('function collectRoster(', 1)[1].split('function rosterReadFailed(', 1)[0]
    check('FcmRoster.readNames(key, d, _displayName)' in live_roster_src
          and 'FcmRoster.readNative' not in live_roster_src
          and 'rememberRosterSnapshot(key, snapshot, now, pushed)' in live_roster_src
          and 'if (skippedEntries > 0) return;' in live_roster_src
          and '_rosterSourceObservations:Array' in widget_src
          and '_rosterSourceObservations = [];' in widget_src
          and 'FcmHudRosterReader' not in widget_src
          and 'FcmHudRosterReader' not in roster_src
          and 'result.skipped++' in roster_src
          and 'if (result.skipped > 0)' in roster_src
          and 'rosterReadFailed(key, "snapshot", e)' in widget_src,
          "visible HUD restores native-proven traversal, rejecting damaged lists without refreshing cached evidence")
    check('\\x00' not in roster_src and 'String.fromCharCode(0)' not in roster_src,
          "visible HUD roster decoder never embeds a NUL literal in the SWF string pool")
    check('clearNavigationLatches();' in widget_src
          and 'clearNavigationLatches();\n        _inputOpen = true;' in widget_src,
          "FCMChatWidget resets navigation ownership at input open/close boundaries")
    check('function fcmNormalizeAction' in inject_src
          and 'normalized == "pagedown"' in inject_src
          and 'normalized == "pageup"' in inject_src
          and 'there is no persistent channel-selection mode' in inject_src,
          "standalone HUD path normalizes aliases without creating a channel-selection mode")
    check('fcmScheduleStandaloneFallback' in inject_src
          and 'fcmDisableForModernWidget' in inject_src
          and 'fcmNotifyModernWidget' in inject_src
          and 'fcmInitSafe' in inject_src
          and 'fcmEventSafe' in inject_src
          and 'fcmForwardSafe' in inject_src
          and '_fcmModernWidgetActive' in inject_src
          and 'modern widget owns submit; legacy forward skipped' in inject_src,
          "standalone HUD path defers and retires the legacy renderer around the modern widget")
    check("announceModernWidgetSafely" in widget_src
          and 'Reflect.field(current, "fcmNotifyModernWidget")' in widget_src
          and "announceModernWidgetSafely();\n            loadConfig();" in widget_src,
          "modern widget claims HUDMenu renderer ownership immediately on stage attach")
    command_src = open(os.path.join(HERE, '..', 'hudmodloader-chat', 'FcmCommand.hx'), encoding='utf-8').read()
    check("function mergeNativeInputText" in widget_src
          and "mergeNativeInputTextWithMode" in widget_src
          and "detectNativeInputMode" in command_src
          and "return before + current" in command_src,
          "FCMChatWidget preserves native drafts across cumulative and one-character ZFE reads")
    check("applyServerControlResult" in widget_src
          and "_serverSessionReady" in widget_src,
          "FCMChatWidget gates SERVER on an acknowledged relay control")
    check("blank worldId ignored; fresh roster session remains authoritative" in widget_src,
          "FCMChatWidget keeps a fresh roster room when legacy worldId is blank")
    check('WORLD_ROSTER_PREFIX:String = "FCMCTL/1/ROSTER:"' in widget_src
          and 'var body:String = FcmCommand.rosterControlBody(aliases, namesField);' in widget_src
          and '"FCMCTL/1/ROSTER:" + fields.join("|")' in open(
              os.path.join(os.path.dirname(WIDGET_HX), "FcmCommand.hx"), encoding="utf-8").read(),
          "FCMChatWidget sends printable roster controls")
    check('function refreshRosterSnapshots' in widget_src
          and 'refreshRosterSnapshots(_rosterManager);' in widget_src
          and '_rosterSnapshots.sessionNames(' in widget_src
          and '_rosterSnapshots.waitForRoster(' in widget_src,
          "FCMChatWidget refreshes effective world rosters and waits through transient empties")
    check('if (_needsLink || _authState != "authenticated") return;' in widget_src
          and 'if (!_api.supportsNonBlockingControl()) return;' in widget_src
          and 'FcmCommand.shouldSendRoster(true, _serverSessionReady' in widget_src,
          "FCMChatWidget gates nonblocking authenticated renewal independently of editor ownership")
    check('NUL:String      = ctrlChar(0)' in widget_src
          and 'UNIT_SEP:String = ctrlChar(31)' in widget_src,
          "FCMChatWidget builds compatibility control bytes at runtime, not in the SWF string pool")
    check('"HUDTools message received bodyLen=" + bodyLen' in widget_src
          and '"msg from=" + sender + " body="' not in widget_src
          and '"relay identity available aliases=relay/"' in widget_src,
          "FCMChatWidget diagnostics avoid logging HUD text and relay identifiers")
    check('"FCMCTL/1/RESYNC"' in widget_src and 'function requestHistoryResync' in widget_src
          and 'function scheduleHistoryResyncFallback' in widget_src
          and 'HISTORY_RESYNC_FALLBACK_MS' in widget_src,
          "FCMChatWidget delays history replay until an empty or dropped initial poll")
    check('FcmRenderGeneration' in widget_src
          and '_renderGeneration.begin()' in widget_src
          and '_renderGeneration.isCurrent(renderToken)' in widget_src
          and 'cancelPendingRender();' in widget_src,
          "FCMChatWidget invalidates delayed feed slices across rebuild and reload")
    check('_renderGeneration.runCurrent(renderToken, doSlice, renderRecordsFallback);' in widget_src
          and 'function renderRecordsFallback(err:Dynamic)' in widget_src
          and 'function(_:Dynamic) { doSlice(); }' not in widget_src,
          "FCMChatWidget guards delayed render exceptions as well as the first slice")
    check('function requestRender()' in widget_src
          and 'FcmRenderCoalescer' in widget_src
          and '_renderCoalescer.request()' in widget_src
          and 'function buildFeedRowSinglePass' in widget_src
          and 'FcmFeedPlan.needsEmojiPass' in widget_src
          and 'FcmFeedPlan.headTrimOffset(_renderedRecordKeys, newKeys)' in widget_src
          and 'FcmFeedPlan.windowReuseCount(_renderedRecordKeys, newKeys, offset)' in widget_src
          and 'kept:FeedRowView = _feedRows[reuseOffset + i]' in widget_src
          and 'rows[i].view.y = rows[i].contentY;' in widget_src
          and 'FcmFeedPlan.nextSliceSize' in widget_src
          and 'cachedFeedFormat(' in widget_src
          and 'cachedLineHeight()' in widget_src
          and '_feedContentLayer.removeChild(kept.view)' not in widget_src
          and 'layer.addChildAt(rows[i].view, i)' in widget_src
          and 'return _renderedVisualContext == feedVisualContext();' in widget_src
          and 'removeEventListener(TimerEvent.TIMER_COMPLETE, _sliceTimerHandler)' in widget_src,
          "FCMChatWidget coalesces burst renders and reuses feed rows")
    check('_cfg.xscalPollMs : _cfg.pollMs' in widget_src
          and 'addEventListener(Event.ENTER_FRAME, onPerfFrame)' in widget_src
          and 'removeEventListener(Event.ENTER_FRAME, onPerfFrame)' in widget_src
          and '_perf.notePoll(' in widget_src and '_perf.noteRenderTurn(' in widget_src,
          "FCMChatWidget polls xScal on its own interval and logs a timing summary")
    event_parser = widget_src[widget_src.index('function parseAndRenderEvents('):widget_src.index('function markSeenEvent(')]
    replay_guard = event_parser.find('!markSeenEvent(channel, evId, messageId)')
    echo_match = event_parser.find('if (reconcileOwnEcho(')
    check(replay_guard >= 0 and replay_guard < echo_match,
          "FCMChatWidget rejects replays before they can consume a pending self-send")
    check('_broadcastInFlight' in widget_src
          and '_history.release(chan, 0, "world:" + id)' in widget_src
          and 'auto-broadcast history guard threw' in widget_src,
          "FCMChatWidget retries rejected public-event broadcasts without permanent dedupe")
    check('_history.clearWorldBroadcasts();' in widget_src
          and 'reason == "roster boundary"' in widget_src,
          "FCMChatWidget clears synthetic event identities only at world boundaries")
    check('_history.accept(channel, eventId, messageId,' in widget_src
          and '_history.clearServer();' in widget_src
          and '_history.startConnection();' in widget_src,
          "FCMChatWidget resets replay identity with the feed and native connection")
    check('FcmCommand.shouldRebindRosterSession(_lastRosterSent, namesField)' in widget_src
          and '_rosterBoundaryPending' not in widget_src,
          "FCMChatWidget uses the effective roster, not an auxiliary snapshot, for boundaries")
    check('return FcmConfig.extractJsonString(json, key);' in widget_src
          and 'extractJsonString' in widget_src,
          "FCMChatWidget accepts whitespace-formatted JSON string members")
    check("function dispatchEditText" not in widget_src
          and "BSUIDataManager.dispatchEvent" not in widget_src,
          "FCMChatWidget does not synthesize child-domain ControlMap events")
    check("startTypeMirror" not in widget_src,
          "FCMChatWidget does not overlap the HUDTools entry with a duplicate typing mirror")
    check(re.search(r'\["cz_reset",\s*"Reset all settings"', widget_src) is not None,
          "FCMChatWidget exposes Reset all settings in the Customize submenu")
    check("_cfg = FcmConfig.resetToDefaults(_cfg);" in widget_src
          and 'if (id == "cz_reset")' in widget_src,
          "FCMChatWidget applies the authoritative defaults for the reset action")
    check('callTop("writeStorage", payload)' in widget_src
          and 'callTop("readStorage", payload)' in widget_src,
          "FCMChatWidget persists Customize settings in vendor-scoped ZFE storage")
    check('"chat.v1.moderationAction"' in widget_src
          and 'function handleModerationCommand' in widget_src,
          "FCMChatWidget exposes a HUD moderation command surface")
    check('"canKickUser"' in widget_src
          and '"canMuteUser"' in widget_src
          and '"canBanUser"' in widget_src,
          "FCMChatWidget renders moderation controls only from relay permissions")
    check('function resolveModerationTarget' in widget_src
          and 'StringTools.trim(rec.user).toLowerCase()' in widget_src
          and 'rec.messageId.substr(0, 8)' in widget_src
          and 'rec.senderUserId' in widget_src,
          "FCMChatWidget resolves visible names locally to immutable relay record IDs")
    check('tsHtml' not in widget_src
          and 'showTimestamps' not in widget_src
          and 'createdAt:String' in widget_src
          and 'FcmFeedPlan.replayVisibleInFeed' in widget_src
          and 'FcmFeedPlan.compareChronology' in widget_src,
          "FCMChatWidget uses timestamps only for replay projection and chronological order")

try:
    widget_ini_src = open(WIDGET_INI, encoding="utf-8").read()
except FileNotFoundError:
    errors.append("FAIL: FCMChatWidget.ini not found at " + os.path.normpath(WIDGET_INI))
    widget_ini_src = ""

if widget_ini_src:
    check("OpenChatKey=INSERT" in widget_ini_src,
          "FCMChatWidget.ini uses INSERT as the native open-chat key")
    check("Endpoint=wss://falloutchatmod.com/relay" in widget_ini_src,
          "FCMChatWidget.ini targets the production /relay endpoint")
    endpoint_lines = [line.strip() for line in widget_ini_src.splitlines()
                      if line.strip().startswith("Endpoint=")]
    check(all("/zfe-relay" not in line for line in endpoint_lines),
          "FCMChatWidget.ini does not configure the obsolete /zfe-relay path")

# ---------------------------------------------------------------------------
# 4b. Verify fcm-inject.as auth gate additions
# ---------------------------------------------------------------------------
if inject_src:
    # Auth gate in fcmForward — must call fcmCanSend before forwarding.
    check("fcmCanSend" in inject_src,
          "fcm-inject.as calls fcmCanSend() to gate sending (limited-state check)")
    check("fcmLinkHint" in inject_src,
          "fcm-inject.as calls fcmLinkHint() to get hint text when send is blocked")
    check("fcmShowAuthHint" in inject_src,
          "fcm-inject.as defines and calls fcmShowAuthHint() to display link notice")
    check("falloutchatmod.com/link" in inject_src,
          "fcm-inject.as fallback hint references falloutchatmod.com/link")

    # Gated send must return before calling fcmSendMessage when not linked.
    check("canSend" in inject_src or "fcmCanSend" in inject_src,
          "fcm-inject.as checks canSend variable before fcmSendMessage call")

# ---------------------------------------------------------------------------
# 5. HUDMenu.as anchor checks (only when a file path is provided)
# ---------------------------------------------------------------------------
if len(sys.argv) > 1:
    hudmenu_path = sys.argv[1]
    try:
        hm_src = open(hudmenu_path, encoding="latin1").read()
    except (FileNotFoundError, IOError) as e:
        errors.append("FAIL: Cannot open HUDMenu.as: " + str(e))
        hm_src = ""

    if hm_src:
        print("\n--- HUDMenu.as anchor checks ---")

        # Anchor 1: HUDChatBase_mc field.
        check('public var HUDChatBase_mc:MovieClip;' in hm_src,
              "Anchor 1: HUDChatBase_mc field present")

        # Anchor 2: CharacterInfoData Subscribe.
        check('BSUIDataManager.Subscribe("CharacterInfoData",this.onCharacterInfoUpdate);' in hm_src,
              "Anchor 2: CharacterInfoData Subscribe present")

        # Anchor 3: enterChatMode function (vanilla or HUDModLoader variant).
        m3 = re.search(r'      (?:internal|public) function enterChatMode\(\) : \*', hm_src)
        check(m3 is not None,
              "Anchor 3: enterChatMode function present (internal or public)")

        # Anchor 4: sendChatMessage dispatch.
        m4 = re.search(r'BSUIDataManager\.dispatchEvent\(new NetworkedUIEvent\("networked::UIEVENT","ChatMessage",[^,]+,"All",(\w+)\)\);', hm_src)
        check(m4 is not None,
              'Anchor 4: sendChatMessage dispatch (NetworkedUIEvent "ChatMessage") present')

        # Anchor 5: ProcessUserEvent.
        m5 = re.search(r'public function ProcessUserEvent\((\w+):String, (\w+):Boolean\) : Boolean\n      \{', hm_src)
        check(m5 is not None,
              "Anchor 5: ProcessUserEvent function present")
        if m5 is not None:
            hook_body = hm_src[m5.end():]
            check('fcmEventSafe(String(' + m5.group(1) + '),' + m5.group(2) + ')' in hook_body
                  and ' = true;' in hook_body,
                  "Anchor 5: FCM event hook can set vanilla's consumed flag")

        # Anchor 6: chatEntryKeyUp.
        m6 = re.search(r'internal function chatEntryKeyUp\((\w+):KeyboardEvent\) : void\n      \{', hm_src)
        check(m6 is not None,
              "Anchor 6: chatEntryKeyUp function present")

        if m3 is not None:
            warn("'flash.utils.setTimeout'" in hm_src,
                 "import flash.utils.setTimeout present (import anchor for EXTRA_IMPORTS)")

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
print()
if warnings:
    for w in warnings:
        print(w, file=sys.stderr)
if errors:
    for e in errors:
        print(e, file=sys.stderr)
    print("\n" + str(len(errors)) + " assertion(s) FAILED", file=sys.stderr)
    sys.exit(1)
else:
    print("All assertions passed.")
