/**
 * Unit tests for FcmConfig — the pure config parser/clamp unit (CAP-001..005, #303/#304).
 * Run: haxe test-config.hxml   (compiles with --interp, no flash deps)
 *
 * Minimal hand-rolled assert harness (utest/munit not in the toolchain). Non-zero exit
 * on any failure so CI fails the step.
 */
class TestFcmConfig {
    static var failures:Int = 0;

    static function check(name:String, cond:Bool):Void {
        if (cond) Sys.println("ok   - " + name);
        else { Sys.println("FAIL - " + name); failures++; }
    }
    static function eqi(name:String, got:Int, want:Int):Void {
        check(name + " (got=" + got + " want=" + want + ")", got == want);
    }
    static function eqs(name:String, got:String, want:String):Void {
        check(name + " (got=" + got + " want=" + want + ")", got == want);
    }
    static function eqb(name:String, got:Bool, want:Bool):Void {
        check(name + " (got=" + got + " want=" + want + ")", got == want);
    }
    static function countLines(text:String, prefix:String):Int {
        var count:Int = 0;
        for (line in text.split("\n")) if (StringTools.startsWith(line, prefix)) count++;
        return count;
    }

    static function main():Void {
        var visibilityDefaults = new FcmConfig();
        check("blue nameplates enabled by default", visibilityDefaults.blueNameplates);
        check("blue nameplates opt-out persists", !FcmConfig.parse(FcmConfig.parse("[FCMChat]\nblueNameplates=false").toIni()).blueNameplates);
        check("inspection hidden by default", visibilityDefaults.hideInHUDModes.indexOf("InspectMode") >= 0);
        check("examine confirmations hidden by default", visibilityDefaults.hideInHUDModes.indexOf("ExamineConfirmMode") >= 0);
        check("modal messages hidden by default", visibilityDefaults.hideInHUDModes.indexOf("MessageMode") >= 0);
        eqs("custom visibility list remains authoritative",
            FcmConfig.parse("[FCMChat]\nhideInHUDModes=ContainerMode\n").hideInHUDModes.join(","), "ContainerMode");
        check("menu above frame shifts down", FcmMenuPlacement.shift(-100, 210, 1080) == 108);
        check("menu below frame shifts up", FcmMenuPlacement.shift(1000, 210, 1080) == -138);
        check("menu inside frame stays put", FcmMenuPlacement.shift(300, 210, 1080) == 0);
        check("menu right overflow", FcmMenuPlacement.shift(1850, 150, 1920) == -88);
        var wide = FcmConfig.parse("[FCMChat]\nx=-330\nwidth=600");
        eqi("negative INI x survives", wide.x, -330);
        eqi("negative x round trip", FcmConfig.parse(wide.toIni()).x, -330);
        wide.x = -9999; wide.clamp();
        eqi("left envelope", wide.x, -960);
        // ── parseHexColor: accepts #RRGGBB / RRGGBB / 0xRRGGBB; invalid -> fallback ──
        eqi("hex #RRGGBB",       FcmConfig.parseHexColor("#F5CB5B", 0), 0xF5CB5B);
        eqi("hex RRGGBB",        FcmConfig.parseHexColor("F5CB5B", 0),  0xF5CB5B);
        eqi("hex 0xRRGGBB",      FcmConfig.parseHexColor("0xF5CB5B", 0), 0xF5CB5B);
        eqi("hex whitespace",    FcmConfig.parseHexColor("  #0A0907 ", 0), 0x0A0907);
        eqi("hex bad->fallback", FcmConfig.parseHexColor("nope", 0x123456), 0x123456);
        eqi("hex short->fallbk", FcmConfig.parseHexColor("#FFF", 0x123456), 0x123456);
        eqi("hex empty->fallbk", FcmConfig.parseHexColor("", 0x111111), 0x111111);
        eqi("hex null->fallbk",  FcmConfig.parseHexColor(null, 0x222222), 0x222222);
        // Supporter transport parsing and vector-render color selection share the same
        // validation path. The SWF draws the marker as geometry, never as a Unicode glyph.
        eqb("supporter marker accepts server flag", FcmConfig.supporterStarPresent(true, ""), true);
        eqb("supporter marker accepts validated colour", FcmConfig.supporterStarPresent(false, "#FD4DA6"), true);
        eqb("supporter marker rejects unsafe colour", FcmConfig.supporterStarPresent(false, "url(evil)"), false);
        eqi("supporter color validates server value", FcmConfig.supporterStarColor("#FD4DA6", 0), 0xFD4DA6);
        eqi("supporter color falls back safely", FcmConfig.supporterStarColor("url(evil)", 0xF5CB5B), 0xF5CB5B);
        var hudWire:String = "FCMHUD/1;m=m-1;s=1;c=%23FD4DA6;t=X%3BY";
        eqs("HUD transport decodes message id", FcmConfig.hudTransportMessageId(hudWire), "m-1");
        eqb("HUD transport recognizes prefix", FcmConfig.hudTransportHasStar(hudWire), true);
        eqs("HUD transport decodes tag", FcmConfig.hudTransportTag(hudWire), "X;Y");
        eqs("HUD transport validates color", FcmConfig.hudTransportStarColor(hudWire), "#FD4DA6");
        eqs("HUD name color carrier", FcmConfig.hudTransportNameColor("FCMHUD/1;n=%23FF8800"), "#FF8800");
        eqs("HUD link carrier", FcmConfig.hudTransportValue("FCMHUD/1;u=https%3A%2F%2Fexample.com%2Fx", "u"), "https://example.com/x");
        eqs("HUD rejects invalid name color", FcmConfig.hudTransportNameColor("FCMHUD/1;n=url%28evil%29"), "");
        eqb("HUD transport rejects ordinary target", FcmConfig.hudTransportHasStar("user_123"), false);
        eqs("HUD transport rejects invalid color",
            FcmConfig.hudTransportStarColor("FCMHUD/1;c=url%28evil%29"), "");
        var guildWire:String = "FCMHUD/1;m=m-2;gt=ABC;gc=%23FF8800;t=VIP";
        eqs("HUD guild tag carrier", FcmConfig.hudTransportGuildTag(guildWire), "ABC");
        eqs("HUD guild color carrier", FcmConfig.hudTransportGuildColor(guildWire), "#FF8800");
        eqs("HUD guild key is not the supporter tag", FcmConfig.hudTransportTag(guildWire), "VIP");
        eqs("HUD feedback g= is never a guild tag", FcmConfig.hudTransportGuildTag("FCMHUD/1;g=ABC"), "");
        eqs("HUD guild tag key does not leak into feedback", FcmConfig.hudTransportValue(guildWire, "g"), "");
        eqs("HUD guild tag rejects lowercase", FcmConfig.hudTransportGuildTag("FCMHUD/1;gt=abc"), "");
        eqs("HUD guild tag rejects long", FcmConfig.hudTransportGuildTag("FCMHUD/1;gt=ABCDEF"), "");
        eqs("HUD guild tag rejects short", FcmConfig.hudTransportGuildTag("FCMHUD/1;gt=A"), "");
        eqs("HUD guild tag rejects punctuation", FcmConfig.hudTransportGuildTag("FCMHUD/1;gt=A%5DB"), "");
        eqs("HUD guild color needs a tag", FcmConfig.hudTransportGuildColor("FCMHUD/1;gc=%23FF8800"), "");
        eqs("HUD guild color rejects unsafe", FcmConfig.hudTransportGuildColor("FCMHUD/1;gt=ABC;gc=url%28x%29"), "");
        eqs("HUD guild absent", FcmConfig.hudTransportGuildTag(hudWire), "");
        eqs("json string compact", FcmConfig.extractJsonString('{"tag":"X"}', "tag"), "X");
        eqs("json string whitespace", FcmConfig.extractJsonString('{ "tag" : \"X\" }', "tag"), "X");
        eqs("json string newline whitespace", FcmConfig.extractJsonString('{\n tag\t:\n \"X\"\n}', "tag"), "X");
        eqs("json string escaped quote", FcmConfig.extractJsonString('{"tag":"a\\\"b"}', "tag"), "a\\\"b");
        eqs("custom emoji markup becomes readable shortcode",
            FcmConfig.normalizeDiscordEmojiMarkup("hello <:vaultboy:123456789012345678>"),
            "hello :vaultboy:");
        eqs("animated custom emoji markup drops the numeric id",
            FcmConfig.normalizeDiscordEmojiMarkup("<a:wave:987654321098765432>"), ":wave:");
        eqs("multiple custom emoji tokens normalize",
            FcmConfig.normalizeDiscordEmojiMarkup("<:one:123456789012345678> <a:two:987654321098765432>"),
            ":one: :two:");
        eqs("malformed custom emoji stays unchanged",
            FcmConfig.normalizeDiscordEmojiMarkup("<:bad-name:123456789012345678>"),
            "<:bad-name:123456789012345678>");
        eqb("json bool compact", FcmConfig.extractJsonBool('{"supporterStar":true}', "supporterStar"), true);
        eqb("json bool whitespace", FcmConfig.extractJsonBool('{ "supporterStar" : true }', "supporterStar"), true);
        eqb("json bool unquoted native", FcmConfig.extractJsonBool('{supporterStar: true}', "supporterStar"), true);
        eqb("json bool numeric native", FcmConfig.extractJsonBool('{supporterStar: 1}', "supporterStar"), true);
        eqb("json bool false", FcmConfig.extractJsonBool('{"supporterStar":false}', "supporterStar"), false);
        eqb("nested relay layout permission", FcmConfig.extractJsonBool(
            '{"success":true,"state":"authenticated","permissions":{"canSaveHudLayout":true}}',
            "canSaveHudLayout"), true);
        eqb("missing relay layout permission", FcmConfig.extractJsonBool(
            '{"success":true,"state":"authenticated","permissions":{"canSend":true}}',
            "canSaveHudLayout"), false);
        eqb("json bool body key is ignored", FcmConfig.extractJsonBool('{"body":"supporterStar: true"}', "supporterStar"), false);
        eqb("json bool quoted body key is ignored", FcmConfig.extractJsonBool('{"body":"\\"supporterStar\\":true"}', "supporterStar"), false);

        // ── clampInt / clampFloat ──
        eqi("clampInt below", FcmConfig.clampInt(5, 10, 20), 10);
        eqi("clampInt above", FcmConfig.clampInt(99, 10, 20), 20);
        eqi("clampInt within", FcmConfig.clampInt(15, 10, 20), 15);
        check("clampFloat below", FcmConfig.clampFloat(-1.0, 0.0, 1.0) == 0.0);
        check("clampFloat above", FcmConfig.clampFloat(9.0, 0.0, 1.0) == 1.0);
        check("clampFloat within", FcmConfig.clampFloat(0.5, 0.0, 1.0) == 0.5);

        // ── parseBool ──
        eqb("bool true",   FcmConfig.parseBool("true", false), true);
        eqb("bool false",  FcmConfig.parseBool("false", true), false);
        eqb("bool 1",      FcmConfig.parseBool("1", false), true);
        eqb("bool bad->fb", FcmConfig.parseBool("xyz", true), true);

        // ── defaults (empty INI) = today's look + locked keybinds ──
        var d = FcmConfig.parse("");
        eqi("default x", d.x, 10);
        eqi("default y", d.y, 10);
        eqi("default width", d.width, 400);
        eqi("default height", d.height, 260);
        eqi("default fontSize", d.fontSize, 14);
        eqi("default input height", d.effectiveInputHeight(), 28);
        eqi("default shared input font", d.effectiveInputFontSize(), 14);
        eqi("default native input font", d.effectiveInputFontSize(true), 13);
        var input = FcmConfig.parse("[FCMChat]\ninputHeight=48\ninputFontSize=24\nfontSize=16\n");
        eqi("independent input height", input.effectiveInputHeight(), 48);
        eqi("independent input font", input.effectiveInputFontSize(), 24);
        eqi("native input font override", input.effectiveInputFontSize(true), 24);
        eqi("feed font unchanged", input.fontSize, 16);
        eqs("input settings survive save", FcmConfig.parse(input.toIni()).toIni(), input.toIni());
        check("input height is serialized once", countLines(input.toIni(), "inputHeight=") == 1);
        check("input font size is serialized once", countLines(input.toIni(), "inputFontSize=") == 1);
        var inherited = FcmConfig.parse("[FCMChat]\nfontSize=22\ninputFontSize=0\n");
        eqi("inherit feed font", inherited.effectiveInputFontSize(), 22);
        eqi("input grows to fit text", inherited.effectiveInputHeight(), 32);
        var invalidInput = FcmConfig.parse("[FCMChat]\ninputHeight=no\ninputFontSize=no\n");
        eqi("invalid input height defaults", invalidInput.inputHeight, 28);
        eqi("invalid input font inherits", invalidInput.inputFontSize, 0);
        var small = FcmConfig.parse("[FCMChat]\nheight=120\ninputHeight=999\ninputFontSize=999\n");
        eqi("input height cap", small.inputHeight, 120);
        eqi("input glyph cap", small.inputFontSize, 47);
        eqi("small panel reserves feed", small.effectiveInputHeight(), 50);
        eqi("small panel fits font", small.effectiveInputFontSize(), 40);
        small.height = 260;
        eqi("resize restores requested height", small.effectiveInputHeight(), 120);
        eqi("resize restores requested font", small.effectiveInputFontSize(), 47);
        var low = FcmConfig.parse("[FCMChat]\ninputHeight=-1\ninputFontSize=-1\n");
        eqi("input height minimum", low.inputHeight, 28);
        eqi("input font minimum", low.inputFontSize, 8);
        eqi("reset input height", FcmConfig.resetToDefaults(input).inputHeight, 28);
        eqi("reset input font", FcmConfig.resetToDefaults(input).inputFontSize, 0);

        eqi("default autoHideSec", d.autoHideSec, 60);
        eqi("default bgColor", d.bgColor, 0x0A0907);
        eqi("default borderColor", d.borderColor, 0xF5CB5B);
        eqi("default textColor", d.textColor, 0xFAF4DA);
        eqi("default channelTagColor", d.channelTagColor, 0x8FBC8F);
        eqi("default selectedRowColor", d.selectedRowColor, 0xF5CB5B);
        check("default bgAlpha", d.bgAlpha == 0.94);
        eqi("default maxMessages", d.maxMessages, 200);
        eqi("default maxSendLen", d.maxSendLen, 225);
        eqi("default pollMs", d.pollMs, 5000);
        eqi("parse pollMs", FcmConfig.parse("[FCMChat]\npollMs=8000\n").pollMs, 8000);
        eqi("clamp pollMs min", FcmConfig.parse("[FCMChat]\npollMs=10\n").pollMs, 1000);
        eqi("clamp pollMs max", FcmConfig.parse("[FCMChat]\npollMs=999999\n").pollMs, 60000);
        eqi("default xscalPollMs", d.xscalPollMs, 1000);
        eqi("parse xscalPollMs", FcmConfig.parse("[FCMChat]\nxscalPollMs=2500\n").xscalPollMs, 2500);
        eqi("clamp xscalPollMs min", FcmConfig.parse("[FCMChat]\nxscalPollMs=10\n").xscalPollMs, 1000);
        eqi("clamp xscalPollMs max", FcmConfig.parse("[FCMChat]\nxscalPollMs=999999\n").xscalPollMs, 60000);
        eqi("xscalPollMs independent of pollMs", FcmConfig.parse("[FCMChat]\npollMs=8000\n").xscalPollMs, 1000);
        eqs("default openKey", d.openKey, "INSERT");
        eqs("default xScal input mode", d.xscalInputMode, "native");
        eqs("select xScal host editor", FcmConfig.parse("[FCMChat]\nxscalInputMode=SHARED\n").xscalInputMode, "shared");
        eqs("reject unknown xScal input mode", FcmConfig.parse("[FCMChat]\nxscalInputMode=other\n").xscalInputMode, "native");
        eqs("xScal input mode survives serialization",
            FcmConfig.parse("[FCMChat]\nxscalInputMode=shared\n").toIni().indexOf("xscalInputMode=shared\n") >= 0 ? "yes" : "no", "yes");
        var environment = FcmConfig.parse("[FCMChat]\nopenKey=T\nxscalInputMode=shared\nchannelNextKey=TeamChat\nhideInHUDModes=ContainerMode\nlinkUrl=dev.falloutchatmod.com/link\n");
        var merged = FcmConfig.mergePersistedCustomization(environment,
            "[FCMChat]\nopenKey=INSERT\nchannelNextKey=NextPage\nhideInHUDModes=\nlinkUrl=falloutchatmod.com/link\ntabActiveColor=#5AB0FF\n");
        eqs("persisted appearance cannot restore stale open key", merged.openKey, "T");
        eqs("persisted appearance cannot restore xScal mode", merged.xscalInputMode, "shared");
        eqs("persisted appearance cannot restore stale channel key", merged.channelNextKey, "TeamChat");
        eqs("persisted appearance keeps environment endpoint", merged.linkUrl, "dev.falloutchatmod.com/link");
        eqs("persisted appearance keeps container safety gate", merged.hideInHUDModes.join(","), "ContainerMode");
        eqi("persisted appearance still applies active-tab color", merged.tabActiveColor, 0x5AB0FF);
        // openKey is interpolated into htmlText (idle prompt) — must be a safe key token
        // ([A-Za-z0-9_]); anything else falls back to default (crash rule #2, htmlText injection).
        eqs("openKey safe kept", FcmConfig.parse("[FCMChat]\nopenKey=PAGE_DOWN\n").openKey, "PAGE_DOWN");
        eqs("period openKey token kept", FcmConfig.parse("[FCMChat]\nopenKey=PERIOD\n").openKey, "PERIOD");
        var arbitraryKeys = FcmConfig.parse("[FCMChat]\nopenKey=VK_190\nchannelNextKey=COMMA\nchannelPrevKey=NUMPAD3\nscrollUpKey=SLASH\nscrollDownKey=F24\nscrollBottomKey=VK_186\nactivateLinkKey=SEMICOLON\nhideKey=VK_222\n");
        eqs("raw VK open key kept", arbitraryKeys.openKey, "VK_190");
        eqs("punctuation next key kept", arbitraryKeys.channelNextKey, "COMMA");
        eqs("numpad previous key kept", arbitraryKeys.channelPrevKey, "NUMPAD3");
        eqs("punctuation scroll key kept", arbitraryKeys.scrollUpKey, "SLASH");
        eqs("F24 scroll key kept", arbitraryKeys.scrollDownKey, "F24");
        eqs("raw VK newest key kept", arbitraryKeys.scrollBottomKey, "VK_186");
        eqs("semicolon link key kept", arbitraryKeys.activateLinkKey, "SEMICOLON");
        eqs("raw VK hide key kept", arbitraryKeys.hideKey, "VK_222");
        eqs("unknown open key falls back", FcmConfig.parse("[FCMChat]\nopenKey=NOTAKEY\n").openKey, "INSERT");
        eqs("openKey unsafe->default", FcmConfig.parse("[FCMChat]\nopenKey=<b>&x\n").openKey, "INSERT");
        eqs("default channelNextKey", d.channelNextKey, "NextPage");
        eqs("default channelPrevKey", d.channelPrevKey, "PrevPage");
        eqs("default scrollUpKey", d.scrollUpKey, "Up");
        eqs("default scrollDownKey", d.scrollDownKey, "Down");
        eqs("default scrollBottomKey (unset)", d.scrollBottomKey, "");
        eqs("default link activation key", d.activateLinkKey, "F8");
        eqs("default hideKey", d.hideKey, "DELETE");
        eqs("blank hide key disables binding", FcmConfig.parse("[FCMChat]\nhideKey=\n").hideKey, "");
        eqb("default showChannelTag", d.showChannelTag, true);
        eqb("default showHints", d.showHints, false);
        eqs("default linkUrl", d.linkUrl, "falloutchatmod.com/link");
        eqs("parse linkUrl (dev)",
            FcmConfig.parse("[FCMChat]\nlinkUrl=dev.falloutchatmod.com/link\n").linkUrl, "dev.falloutchatmod.com/link");
        eqs("linkUrl unsafe->default",
            FcmConfig.parse("[FCMChat]\nlinkUrl=<b>&x\n").linkUrl, "falloutchatmod.com/link");
        eqs("default displayNameOverride (unset)", d.displayNameOverride, "");
        eqs("parse displayNameOverride",
            FcmConfig.parse("[FCMChat]\ndisplayName=Kate6H\n").displayNameOverride, "Kate6H");
        eqs("displayNameOverride unsafe->default",
            FcmConfig.parse("[FCMChat]\ndisplayName=<b>&x\n").displayNameOverride, "");
        eqs("displayNameOverride trims",
            FcmConfig.parse("[FCMChat]\ndisplayName=  Kate6H  \n").displayNameOverride, "Kate6H");
        check("displayNameOverride clamps to 64",
            FcmConfig.parse("[FCMChat]\ndisplayName=" + [for (k in 0...80) "a"].join("") + "\n").displayNameOverride.length == 64);
        check("displayNameOverride round-trips",
            FcmConfig.parse(FcmConfig.parse("[FCMChat]\ndisplayName=Kate6H\n").toIni()).displayNameOverride == "Kate6H");
        eqs("default broadcastEventsMode", d.broadcastEventsMode, "allow");
        check("default broadcastEvents has 7 wiki-sourced names", d.broadcastEvents.length == 7);
        check("default broadcastEvents includes Scorched Earth",
            FcmConfig.eventPassesFilter("Scorched Earth", d.broadcastEvents, d.broadcastEventsMode));
        check("default broadcastEvents excludes Head Hunt",
            !FcmConfig.eventPassesFilter("Head Hunt", d.broadcastEvents, d.broadcastEventsMode));
        check("default broadcastEvents excludes Distinguished Guests",
            !FcmConfig.eventPassesFilter("Distinguished Guests", d.broadcastEvents, d.broadcastEventsMode));
        eqs("parse broadcastEventsMode deny",
            FcmConfig.parse("[FCMChat]\nbroadcastEventsMode=DENY\n").broadcastEventsMode, "deny");
        eqs("parse broadcastEventsMode garbage->allow",
            FcmConfig.parse("[FCMChat]\nbroadcastEventsMode=sometimes\n").broadcastEventsMode, "allow");
        check("parse broadcastEvents list",
            FcmConfig.parse("[FCMChat]\nbroadcastEvents=Free Range, Project Paradise\n").broadcastEvents.join("|") == "Free Range|Project Paradise");
        check("parse broadcastEvents dedupes case-insensitively",
            FcmConfig.parse("[FCMChat]\nbroadcastEvents=Tea Time, tea time ,TEA TIME\n").broadcastEvents.length == 1);
        check("allow match is case-insensitive",
            FcmConfig.eventPassesFilter("scorched earth", ["Scorched Earth"], "allow"));
        check("allow match trims",
            FcmConfig.eventPassesFilter("  Encryptid ", ["Encryptid"], "allow"));
        check("allow rejects unlisted",
            !FcmConfig.eventPassesFilter("Distinguished Guests", ["Scorched Earth"], "allow"));
        check("allow rejects substring (Hunt vs Head Hunt)",
            !FcmConfig.eventPassesFilter("Head Hunt", ["Hunt"], "allow"));
        check("allow rejects substring (Head Hunt vs Hunt entry)",
            !FcmConfig.eventPassesFilter("Hunt", ["Head Hunt"], "allow"));
        eqs("stripEventPrefix removes prefix",
            FcmConfig.stripEventPrefix("Event: Scorched Earth"), "Scorched Earth");
        eqs("stripEventPrefix is case-insensitive",
            FcmConfig.stripEventPrefix("event:  Encryptid "), "Encryptid");
        eqs("stripEventPrefix leaves bare names alone",
            FcmConfig.stripEventPrefix("Scorched Earth"), "Scorched Earth");
        eqs("stripEventPrefix strips only one prefix",
            FcmConfig.stripEventPrefix("Event: Event: X"), "Event: X");
        eqs("stripEventPrefix null->empty", FcmConfig.stripEventPrefix(null), "");
        check("prefixed live name passes default allow-list",
            FcmConfig.eventPassesFilter("Event: Scorched Earth", d.broadcastEvents, d.broadcastEventsMode));
        check("prefixed live name passes deny-list logic",
            !FcmConfig.eventPassesFilter("Event: Scorched Earth", ["Scorched Earth"], "deny"));
        check("prefixed Head Hunt still excluded by default allow-list",
            !FcmConfig.eventPassesFilter("Event: Head Hunt", d.broadcastEvents, d.broadcastEventsMode));
        check("list entry with prefix also matches",
            FcmConfig.eventPassesFilter("Scorched Earth", ["Event: Scorched Earth"], "allow"));
        check("deny passes unlisted",
            FcmConfig.eventPassesFilter("Distinguished Guests", ["Scorched Earth"], "deny"));
        check("deny rejects listed",
            !FcmConfig.eventPassesFilter("Scorched Earth", ["Scorched Earth"], "deny"));
        check("filter rejects blank name",
            !FcmConfig.eventPassesFilter("   ", ["Scorched Earth"], "allow"));
        check("empty allow-list reads as broadcast off",
            !FcmConfig.parse("[FCMChat]\nautoBroadcastWorldEvents=true\nbroadcastEvents=\n").autoBroadcastActive());
        check("non-empty allow-list with toggle on reads as active",
            FcmConfig.parse("[FCMChat]\nautoBroadcastWorldEvents=true\nbroadcastEvents=Tea Time\n").autoBroadcastActive());
        check("deny with empty list reads as active",
            FcmConfig.parse("[FCMChat]\nautoBroadcastWorldEvents=true\nbroadcastEvents=\nbroadcastEventsMode=deny\n").autoBroadcastActive());
        check("master toggle off reads as inactive regardless",
            !FcmConfig.parse("[FCMChat]\nautoBroadcastWorldEvents=false\nbroadcastEvents=Tea Time\n").autoBroadcastActive());
        check("broadcast filter round-trips",
            FcmConfig.parse(FcmConfig.parse("[FCMChat]\nbroadcastEvents=Free Range,Project Paradise\nbroadcastEventsMode=deny\n").toIni()).broadcastEvents.join("|") == "Free Range|Project Paradise"
            && FcmConfig.parse(FcmConfig.parse("[FCMChat]\nbroadcastEvents=Free Range,Project Paradise\nbroadcastEventsMode=deny\n").toIni()).broadcastEventsMode == "deny");

        var menuCfg = new FcmConfig();
        check("width action accepted", menuCfg.customizeSize("cz_width_up"));
        eqi("width grows independently", menuCfg.width, 430);
        eqi("width leaves height", menuCfg.height, 260);
        menuCfg.customizeSize("cz_height_dn");
        eqi("height shrinks independently", menuCfg.height, 240);
        eqi("height leaves width", menuCfg.width, 430);
        menuCfg.customizeSize("cz_input_font_up");
        eqi("input font exits auto", menuCfg.inputFontSize, 15);
        eqi("input font leaves feed", menuCfg.fontSize, 14);
        menuCfg.customizeSize("cz_input_font_auto");
        eqi("input font returns to auto", menuCfg.inputFontSize, 0);
        menuCfg.customizeSize("cz_input_height_up");
        eqi("input row grows independently", menuCfg.inputHeight, 32);
        eqi("input height leaves panel", menuCfg.height, 240);
        for (item in menuCfg.sizingMenu())
            check("menu action supported " + item.id, menuCfg.customizeSize(item.id));
        check("unknown sizing action rejected", !menuCfg.customizeSize("bogus"));
        menuCfg.width = 1920;
        menuCfg.customizeSize("cz_width_up");
        eqi("menu width bounded", menuCfg.width, 1920);
        menuCfg.height = 120;
        menuCfg.customizeSize("cz_height_dn");
        eqi("menu height bounded", menuCfg.height, 120);

        var hideCfg = FcmConfig.parse("[FCMChat]\nautoHideEnabled=false\nautoHideSec=95\n");
        check("auto-hide can be off with positive delay", !hideCfg.autoHideActive());
        hideCfg.adjustAutoHideDelay(5);
        check("delay change does not enable auto-hide", !hideCfg.autoHideActive());
        eqi("delay changes while disabled", hideCfg.autoHideSec, 100);
        hideCfg.toggleAutoHide();
        check("toggle restores auto-hide", hideCfg.autoHideActive());
        eqi("toggle preserves delay", hideCfg.autoHideSec, 100);
        hideCfg.toggleAutoHide();
        var restoredHide = FcmConfig.parse(hideCfg.toIni());
        check("disabled state survives save", !restoredHide.autoHideActive());
        eqi("saved delay retained", restoredHide.autoHideSec, 100);
        var legacyHide = FcmConfig.parse("[FCMChat]\nautoHideSec=0\n");
        check("legacy zero is off", !legacyHide.autoHideActive());
        legacyHide.adjustAutoHideDelay(5);
        check("legacy disabled stays disabled on delay change", !legacyHide.autoHideActive());
        legacyHide.autoHideSec = 0;
        legacyHide.toggleAutoHide();
        eqi("enabling legacy zero supplies default delay", legacyHide.autoHideSec, 60);
        legacyHide.adjustAutoHideDelay(999);
        eqi("delay maximum", legacyHide.autoHideSec, 600);
        legacyHide.adjustAutoHideDelay(-999);
        eqi("delay minimum", legacyHide.autoHideSec, 1);
        var editorCfg = FcmConfig.parse("[FCMChat]\nwidth=600\nheight=300\ninputHeight=48\ninputFontSize=24\n");
        var editor = editorCfg.inputRect();
        eqi("editor width matches panel padding", editor.width, 588);
        eqi("editor height matches input padding", editor.height, 42);
        eqi("editor vertical placement", editor.y, 256);
        check("editor remains inside panel", editor.y + editor.height <= editorCfg.height);
        editorCfg.customizeSize("cz_width_up");
        eqi("editor follows live width", editorCfg.inputRect().width, 618);
        editorCfg.customizeSize("cz_input_height_up");
        eqi("editor follows live input height", editorCfg.inputRect().height, 46);

        var colors = FcmConfig.parse("[FCMChat]\ninputBgColor=#123456\ninputTextColor=#ABCDEF\nselectedRowColor=#654321\nbgAlpha=0.25\n");
        eqi("input background parses", colors.inputBgColor, 0x123456);
        eqi("input font color parses", colors.inputTextColor, 0xABCDEF);
        eqi("selected row color parses", colors.selectedRowColor, 0x654321);
        eqs("appearance survives local save", FcmConfig.parse(colors.toIni()).toIni(), colors.toIni());
        for (field in FcmConfig.COLOR_FIELDS) {
            check("color menu action " + field, colors.customizeColor("cz_color_" + field + "_5"));
            eqi("color applied " + field, Reflect.field(colors,field), 0xFFFFFF);
        }
        check("bad color index rejected", !colors.customizeColor("cz_color_bgColor_99"));
        check("partial index rejected", !colors.customizeColor("cz_color_bgColor_5oops"));
        for (field in ["showChannelTag", "chanColorGlobal", "defaultChannel", "inputWidth", "inputAlignment"])
            check("restricted menu field " + field, !colors.customizeColor("cz_color_" + field + "_5"));
        var locked = FcmConfig.parse("[FCMChat]\nshowChannelTag=false\nchannelTagColor=#123456\ncolorGeneral=#123456\ninputWidth=999\ninputAlignment=right\n");
        check("tags remain enabled", locked.showChannelTag);
        eqi("tag identity stays fixed", locked.channelTagColor, 0x8FBC8F);
        eqi("channel identity stays fixed", locked.channelColor("global"), 0x1ABAFF);
        eqi("input width stays bounded", locked.inputRect().width, locked.width - 12);
        eqi("input alignment stays fixed", locked.inputRect().x, 6);
        check("locked keys not saved", locked.toIni().indexOf("showChannelTag") < 0 && locked.toIni().indexOf("colorGeneral") < 0);

        // Reset restores the authoritative defaults, retaining only the environment-owned link URL.
        var customized = FcmConfig.parse("[FCMChat]\n"
            + "x=900\ny=500\nwidth=800\nheight=500\nfontSize=20\nbgAlpha=0.25\n"
            + "borderColor=123456\nmaxMessages=250\nautoHideSec=0\nshowHints=true\n"
            + "linkUrl=dev.falloutchatmod.com/link\n");
        var reset = FcmConfig.resetToDefaults(customized);
        var expectedReset = new FcmConfig();
        expectedReset.linkUrl = "dev.falloutchatmod.com/link";
        eqs("reset all settings to defaults", reset.toIni(), expectedReset.toIni());
        check("reset returns a new config", reset != customized);
        eqs("decode storage JSON text",
            FcmConfig.decodeJsonText("[FCMChat]\\nx=42\\nlinkUrl=dev.falloutchatmod.com/link\\n"),
            "[FCMChat]\nx=42\nlinkUrl=dev.falloutchatmod.com/link\n");
        eqs("decode storage escaped quote and slash", FcmConfig.decodeJsonText("a\\\"b\\\\c"), "a\"b\\c");
        eqs("decode received chat JSON escapes",
            FcmConfig.decodeJsonText("quote: \\\"Bertha\\\"; slash: \\/; tab: \\t; unicode: \\u263a"),
            "quote: \"Bertha\"; slash: /; tab: \t; unicode: ☺");

        // ── full parse ──
        var ini = "[FCMChat]\n"
            + "x=50\ny=60\nwidth=600\nheight=400\nfontSize=18\n"
            + "bgColor=#101010\nbgAlpha=0.5\nborderColor=00FF00\ntextColor=0xABCDEF\n"
            + "maxMessages=250\nmaxSendLen=120\n"
            + "openKey=INSERT\nchannelNextKey=NextPage\nchannelPrevKey=PrevPage\n"
            + "scrollUpKey=Console\nscrollDownKey=F12\nscrollBottomKey=HOME\n"
            + "hideKey=DiagnosticSnapshot\n"
            + "showChannelTag=false\nshowHints=true\n";
        var c = FcmConfig.parse(ini);
        eqi("parse x", c.x, 50);
        eqi("parse width", c.width, 600);
        eqi("parse fontSize", c.fontSize, 18);
        eqi("parse bgColor", c.bgColor, 0x101010);
        check("parse bgAlpha", c.bgAlpha == 0.5);
        eqi("parse borderColor (bare)", c.borderColor, 0x00FF00);
        eqi("parse textColor (0x)", c.textColor, 0xABCDEF);
        eqi("parse maxMessages", c.maxMessages, 250);
        eqi("parse maxSendLen", c.maxSendLen, 120);
        eqs("parse scrollUpKey", c.scrollUpKey, "Console");
        eqs("parse scrollDownKey", c.scrollDownKey, "F12");
        eqs("parse scrollBottomKey", c.scrollBottomKey, "HOME");
        eqs("parse link activation key", FcmConfig.parse("[FCMChat]\nactivateLinkKey=F8\n").activateLinkKey, "F8");
        eqs("parse hideKey", c.hideKey, "DiagnosticSnapshot");
        var rebound = FcmConfig.parse("[FCMChat]\nopenKey=HOME\nhideKey=END\n");
        eqs("Home replaces Insert after config reload", rebound.openKey, "HOME");
        eqs("End replaces Delete after config reload", rebound.hideKey, "END");
        eqs("parse physical next-channel key", FcmConfig.parse("[FCMChat]\nchannelNextKey=F8\n").channelNextKey, "F8");
        eqs("parse physical previous-channel key", FcmConfig.parse("[FCMChat]\nchannelPrevKey=F7\n").channelPrevKey, "F7");
        eqs("parse physical hide key", FcmConfig.parse("[FCMChat]\nhideKey=F2\n").hideKey, "F2");
        eqb("channel tag visibility override ignored", c.showChannelTag, true);
        eqb("parse showHints", c.showHints, true);
        check("legacy timestamp settings are ignored", FcmConfig.parse(
            "[FCMChat]\nshowTimestamps=true\ntimestampColor=#FFFFFF\n").toIni().indexOf("showTimestamps") < 0);

        // ── clamps + invalid fallbacks ──
        var bad = FcmConfig.parse("[FCMChat]\nwidth=5\nheight=99999\nfontSize=999\nbgAlpha=9\n"
            + "maxMessages=1\nmaxSendLen=9999\nchannelNextKey=Jump\nbgColor=zzz\n");
        eqi("clamp width min", bad.width, 200);
        eqi("clamp height max", bad.height, 1080);
        eqi("clamp fontSize max", bad.fontSize, 47);
        check("clamp bgAlpha max", bad.bgAlpha == 1.0);
        eqi("clamp maxMessages min", bad.maxMessages, 10);
        eqi("clamp maxSendLen max", bad.maxSendLen, 500);
        eqs("invalid action->default", bad.channelNextKey, "NextPage");
        eqs("invalid scroll-up token->default", FcmConfig.parse("[FCMChat]\nscrollUpKey=<bad>\n").scrollUpKey, "Up");
        eqs("blank scroll-bottom stays unset", FcmConfig.parse("[FCMChat]\nscrollBottomKey=\n").scrollBottomKey, "");
        eqi("invalid color->default", bad.bgColor, 0x0A0907);

        // ── x/y clamped into the horizontal envelope and vertical viewport ──
        var off = FcmConfig.parse("[FCMChat]\nx=5000\ny=5000\nwidth=480\nheight=306\n");
        eqi("clamp x to horizontal envelope", off.x, 2880 - 480);
        eqi("clamp y to viewport", off.y, 1080 - 306);

        // ── section-scoped: keys outside [FCMChat] ignored; comments skipped ──
        var scoped = FcmConfig.parse("x=999\n[Other]\nwidth=999\n[FCMChat]\n; comment\nx=42\n");
        eqi("section scope x", scoped.x, 42);
        eqi("section scope width default", scoped.width, 400);

        // ── chanLabel: slug -> proper-cased channel name (CAP-012, D-09) ──
        eqs("chanLabel global",  FcmConfig.chanLabel("global"),  "General");
        eqs("chanLabel trade",   FcmConfig.chanLabel("trade"),   "Trading");
        eqs("chanLabel events",  FcmConfig.chanLabel("events"),  "Events");
        eqs("chanLabel infests", FcmConfig.chanLabel("infests"), "Infests");
        eqs("chanLabel raids",   FcmConfig.chanLabel("raids"),   "Raids");
        eqs("chanLabel server",  FcmConfig.chanLabel("server"),  "Server");
        eqs("chanLabel unknown->TitleCase", FcmConfig.chanLabel("foobar"), "Foobar");
        eqs("chanLabel empty",   FcmConfig.chanLabel(""),        "");
        eqs("chanLabel null",    FcmConfig.chanLabel(null),      "");

        // ── channelColor: per-channel colors mirror website chat_rooms.color (prod 2026-06-28) ──
        eqi("chanColor global (General)",  d.channelColor("global"),  0x1ABAFF);
        eqi("chanColor trade (Trading)",   d.channelColor("trade"),   0x008F37);
        eqi("chanColor events",            d.channelColor("events"),  0xC88A51);
        eqi("chanColor infests",           d.channelColor("infests"), 0x5ABD0A);
        eqi("chanColor raids",             d.channelColor("raids"),   0xCE0909);
        eqi("chanColor server",            d.channelColor("server"),  0xECBB51);
        eqi("chanColor unknown->tagColor", d.channelColor("nope"),    d.channelTagColor);
        eqi("chanColor null->tagColor",    d.channelColor(null),      d.channelTagColor);
        eqi("chanColor case-insensitive",  d.channelColor("  RAIDS "), 0xCE0909);
        eqi("channel color override ignored",
            FcmConfig.parse("[FCMChat]\ncolorRaids=#123456\n").channelColor("raids"), 0xCE0909);
        eqs("config serialization round-trip", FcmConfig.parse(c.toIni()).toIni(), c.toIni());

        // ── dimColor: scales a color toward black (inactive sub-tabs) ──
        eqi("dimColor 0.5",      FcmConfig.dimColor(0xFFFFFF, 0.5), 0x7F7F7F);
        eqi("dimColor 0.0",      FcmConfig.dimColor(0xABCDEF, 0.0), 0x000000);
        eqi("dimColor 1.0",      FcmConfig.dimColor(0xABCDEF, 1.0), 0xABCDEF);
        eqi("dimColor clamp >1", FcmConfig.dimColor(0x102030, 2.0), 0x102030);

        // ── htmlEscape: numeric refs for unsanitized relay input (SR-001, crash rule #2) ──
        eqs("htmlEscape plain",  FcmConfig.htmlEscape("hello world"), "hello world");
        eqs("htmlEscape lt",     FcmConfig.htmlEscape("a<b"),   "a&#60;b");
        eqs("htmlEscape gt",     FcmConfig.htmlEscape("a>b"),   "a&#62;b");
        eqs("htmlEscape amp",    FcmConfig.htmlEscape("a&b"),   "a&#38;b");
        eqs("htmlEscape quote",  FcmConfig.htmlEscape("a\"b"),  "a&#34;b");
        // amp escaped first so the refs we emit are not double-encoded
        eqs("htmlEscape no double-encode", FcmConfig.htmlEscape("a&b<c"), "a&#38;b&#60;c");
        // markup-injection / GFx-crash payloads are neutralized
        eqs("htmlEscape font tag", FcmConfig.htmlEscape("</font><font color=\"#FF0000\">x"),
            "&#60;/font&#62;&#60;font color=&#34;#FF0000&#34;&#62;x");
        eqs("htmlEscape img tag",  FcmConfig.htmlEscape("<img src='evil.swf'>"),
            "&#60;img src='evil.swf'&#62;");
        eqs("htmlEscape null",   FcmConfig.htmlEscape(null), "");
        eqs("htmlEscape empty",  FcmConfig.htmlEscape(""),   "");

        eqs("regular server label unchanged", FcmConfig.chanLabel("server"), "Server");
        eqs("staff own server label", FcmConfig.chanLabel("server", true), "Your server");
        eqs("staff regular channel unchanged", FcmConfig.chanLabel("trade", true), "Trading");
        if (failures > 0) { Sys.println(failures + " FAILURE(S)"); Sys.exit(1); }
        Sys.println("ALL PASS");
    }
}
