/**
 * GUILD and PM main tabs in the compiled widget: the FALLOUT 76 | GUILD | PM main row with
 * channel sub-tabs only under FALLOUT 76, the relay's guild membership marker, guild rows in
 * the GUILD tab with a General mirror and unread count, `/c` from any tab and plain text on
 * the GUILD tab, the "not in a guild" path (the directory), and next/previous order (channels,
 * GUILD's CHAT / ROSTER / SETTINGS / DIRECTORY sub-views, PM). GuildSystemScenario covers the
 * views and actions themselves.
 * `guild-legacy` is a relay without guild delivery: no marker and no rows; the widget keeps
 * working and still sends `/c`.
 */
@:access(FCMChatWidget)
@:access(MockXscal)
class GuildMainTabsScenario {
    static function check(label:String, ok:Bool):Void { if (!ok) throw label; }

    static function guildRows(widget:FCMChatWidget):Array<Dynamic> {
        // Relay rows only: local notices (no message id) also live on the guild channel.
        return [for (record in widget._records) if (record.channel == "guild" && record.messageId != "") record];
    }

    static function feedText(widget:FCMChatWidget):String {
        var out = new StringBuf();
        for (row in widget._feedRows) if (row.textField != null) out.add(row.textField.text + "\n");
        return out.toString();
    }

    static function hasNotice(widget:FCMChatWidget, text:String):Bool {
        for (record in widget._records)
            if (record.messageId == "" && record.senderUserId == "" && record.body.indexOf(text) >= 0) return true;
        return false;
    }

    static function mainTabs(widget:FCMChatWidget):String return widget._tabTf == null ? "" : widget._tabTf.text;
    static function subTabs(widget:FCMChatWidget):String return widget._subTf == null ? "" : widget._subTf.text;

    /** Submit through the production path and wait for the relay's private guild answer. */
    static function submit(widget:FCMChatWidget, provider:String, label:String, text:String,
            expectedBody:String, next:Void->Void):Void {
        var commandsBefore = MockXscal.guildCommandCount;
        var publicBefore = MockXscal.ordinarySendCount;
        widget.handleSubmittedText(text);
        var attempts = 0;
        var timer = new haxe.Timer(200);
        timer.run = function():Void {
            try {
                if (++attempts > 75) throw label + " timed out (last=" + MockXscal.lastGuildBody + ")";
                // Success has no notice: the relay's own guild row for the send is the confirmation
                // (a relay below the guild gate delivers no row, so only the answer is awaited).
                var sentText = StringTools.trim(expectedBody.substr(2));
                if (MockXscal.guildCommandCount != commandsBefore + 1 || widget._outbox.entries.length > 0
                        || (MockXscal.widgetReceivesGuild()
                            && [for (r in guildRows(widget)) if (r.body == sentText) r].length == 0)) return;
                timer.stop();
                check(label + " shows no sent notice", !hasNotice(widget, "Sent to your guild"));
                check(label + " sent canonical command", MockXscal.lastGuildBody == expectedBody);
                check(label + " uses the General transport", MockXscal.lastGuildChannel == "global");
                check(label + " is never a public send", MockXscal.ordinarySendCount == publicBefore);
                for (record in widget._records) {
                    // The relay's own guild row for this send is expected; anything else is an echo.
                    if (record.channel == "guild" && record.messageId != "") continue;
                    check(label + " command is never echoed", record.body != expectedBody && record.body != text);
                }
                next();
            } catch (error:Dynamic) {
                timer.stop();
                fail(provider, label + ": " + Std.string(error));
            }
        };
    }

    static function waitFor(provider:String, label:String, ready:Void->Bool, next:Void->Void):Void {
        var attempts = 0;
        var timer = new haxe.Timer(200);
        timer.run = function():Void {
            try {
                if (++attempts > 75) throw label + " timed out";
                if (!ready()) return;
                timer.stop();
                next();
            } catch (error:Dynamic) {
                timer.stop();
                fail(provider, label + ": " + Std.string(error));
            }
        };
    }

    static function fail(provider:String, message:String):Void {
        flash.Lib.trace("GUILD FAIL " + provider + " " + message);
    }

    static function run(widget:FCMChatWidget, provider:String, legacy:Bool):Void {
        check("widget reports its version to the relay", MockXscal.lastClientVersion == FCMChatWidget.VERSION);
        check("relay gate matches this scenario", MockXscal.widgetReceivesGuild() == !legacy);
        widget.selectChannel(0);
        check("main row is FALLOUT 76 | GUILD | PM", mainTabs(widget).indexOf("FALLOUT 76") == 0
            && mainTabs(widget).indexOf("GUILD") > 0 && mainTabs(widget).indexOf("PM") > mainTabs(widget).indexOf("GUILD"));
        check("channel row lists FALLOUT 76 channels only", subTabs(widget).indexOf("GENERAL") == 0
            && subTabs(widget).indexOf("TRADING") > 0 && subTabs(widget).indexOf("PM") < 0
            && subTabs(widget).indexOf("GUILD") < 0);
        check("active main tab has an outline", widget._mainTabBox != null && widget._mainTabBox.parent == widget);
        check("GUILD waits for the membership marker", widget._guildState == FcmGuildChat.STATE_UNKNOWN
            && widget.navOrder().indexOf(7) < 0);

        if (legacy) {
            runLegacy(widget, provider);
            return;
        }

        // Not in a guild: the GUILD tab opens the directory and no chat is sent.
        MockXscal.enqueueGuildState(false);
        waitFor(provider, "no-guild marker", function() return widget._guildState == FcmGuildChat.STATE_NONE, function():Void {
            widget.handleSubmittedText("c");
            check("bare c opens the GUILD tab", widget._chanIdx == 7);
            check("without a guild c opens the directory", widget._guildView == FcmGuildChat.VIEW_DIRECTORY
                && subTabs(widget) == "NOT IN A GUILD   DIRECTORY");
            // Sends leave the widget on a deferred callback, so wait for the private request.
            waitFor(provider, "directory request", function() return MockXscal.lastGuildSystemBody == "/guild view directory",
                function():Void notMember(widget, provider));
        });
    }

    static function notMember(widget:FCMChatWidget, provider:String):Void {
        {
            var publicBefore = MockXscal.ordinarySendCount;
            widget.handleSubmittedText("hello anyone");
            widget.handleSubmittedText("/c hello anyone");
            check("no guild send without a guild", MockXscal.guildCommandCount == 0
                && MockXscal.ordinarySendCount == publicBefore);
            check("not-in-a-guild notice shown", hasNotice(widget, FcmGuildChat.NOT_MEMBER_NOTICE));
            check("the directory is reachable by next/previous", widget.navOrder().indexOf(7) >= 0);

            // Joined: the marker names the guild; rows arrive as private events.
            MockXscal.enqueueGuildState(true, "VT", "Vault Tec");
            waitFor(provider, "member marker", function() return widget._guildState == FcmGuildChat.STATE_MEMBER, function():Void {
                check("GUILD row names the guild and its views",
                    subTabs(widget) == "[VT]   CHAT   ROSTER   SETTINGS   DIRECTORY");
                widget.handleSubmittedText("g");
                check("bare g returns to FALLOUT 76 / General", widget._chanIdx == 0
                    && subTabs(widget).indexOf("GENERAL") == 0);
                MockXscal.enqueueIncomingGuild("gm-history-1", "Ada", "older guild hello", true);
                MockXscal.enqueueIncomingGuild("gm-live-1", "Bob", "rally at the camp", false,
                    MockXscal.SUPPORTER_COSMETICS);
                waitFor(provider, "incoming guild rows", function() return guildRows(widget).length == 2, function():Void {
                    var rows = guildRows(widget);
                    check("guild row user is the sender", rows[1].user == "Bob" && rows[1].messageId == "gm-live-1");
                    check("guild row carries the sender's supporter look", rows[1].supporterStar == true
                        && rows[1].starColor == "#00ccff" && rows[1].color == "#ff8800" && rows[1].tag == "VIP");
                    check("plain sender has no supporter look", rows[0].supporterStar == false && rows[0].color == ""
                        && rows[0].tag == "");
                    check("history row is stored", rows[0].user == "Ada" && rows[0].body == "older guild hello");
                    check("unread counts live incoming rows only", widget._guildUnread == 1
                        && mainTabs(widget).indexOf("GUILD (1)") > 0);
                    widget.renderRecords();
                    var general = feedText(widget);
                    check("guild rows mirrored into General", general.indexOf("[Guild]") >= 0
                        && general.indexOf("rally at the camp") >= 0);
                    // A replayed row (subscribe overlap) is not duplicated.
                    MockXscal.enqueueIncomingGuild("gm-live-1", "Bob", "rally at the camp", true);
                    submit(widget, provider, "/c from General", "/c on my way", "/c on my way", function():Void {
                        waitFor(provider, "outgoing /c row", function() return guildRows(widget).length == 3, function():Void {
                            var own = guildRows(widget)[2];
                            check("outgoing row is the player's", own.user == "Simulator76" && own.body == "on my way");
                            check("own guild row shows the player's supporter look", own.supporterStar == true
                                && own.color == "#ff8800" && own.tag == "VIP");
                            widget.renderRecords();
                            check("supporter tag renders on the guild row", feedText(widget).indexOf("VIP") >= 0);
                            check("own row is not unread", widget._guildUnread == 1);
                            check("General keeps its tab after /c", widget._chanIdx == 0);
                            onGuildTab(widget, provider);
                        });
                    });
                });
            });
        }
    }

    static function onGuildTab(widget:FCMChatWidget, provider:String):Void {
        widget.handleSubmittedText("c");
        check("bare c opens the GUILD tab", widget._chanIdx == 7);
        check("viewing GUILD clears unread", widget._guildUnread == 0 && mainTabs(widget).indexOf("GUILD (") < 0);
        widget.renderRecords();
        var guildFeed = feedText(widget);
        check("GUILD tab shows guild rows", guildFeed.indexOf("rally at the camp") >= 0
            && guildFeed.indexOf("on my way") >= 0 && guildFeed.indexOf("older guild hello") >= 0);
        check("GUILD tab hides public chat", guildFeed.indexOf("Deterministic history row") < 0);
        submit(widget, provider, "plain GUILD text", "hello guild", "/c hello guild", function():Void {
            waitFor(provider, "plain text guild row", function() return guildRows(widget).length == 4, function():Void {
                check("plain GUILD text becomes a guild row", guildRows(widget)[3].body == "hello guild");
                MockXscal.enqueueIncomingGuild("gm-live-2", "Bob", "seen while viewing");
                waitFor(provider, "guild row while viewing", function() return guildRows(widget).length == 5, function():Void {
                    check("row read while the tab is shown", widget._guildUnread == 0);
                    var publicBefore = MockXscal.ordinarySendCount;
                    widget.handleSubmittedText("/giveaway start 10m prize");
                    check("channel-only commands are refused on GUILD", MockXscal.ordinarySendCount == publicBefore
                        && hasNotice(widget, "needs a FALLOUT 76 channel"));
                    // Overlay order: FALLOUT 76 channels, then GUILD's sub-views, then PM.
                    var order = widget.navOrder();
                    check("next/previous order ends GUILD, PM", order[order.length - 2] == 7 && order[order.length - 1] == 6);
                    for (view in [FcmGuildChat.VIEW_ROSTER, FcmGuildChat.VIEW_SETTINGS, FcmGuildChat.VIEW_DIRECTORY]) {
                        widget.cycleChannel();
                        check("next walks the GUILD sub-views (" + view + ")", widget._chanIdx == 7 && widget._guildView == view);
                    }
                    widget.cycleChannel();
                    check("next from DIRECTORY is PM", widget._chanIdx == 6
                        && subTabs(widget).indexOf("/w <name> <message>") == 0);
                    widget.cycleChannel();
                    check("next from PM wraps to General", widget._chanIdx == 0);
                    widget.cyclePrev();
                    check("previous from General is PM", widget._chanIdx == 6);
                    widget.cyclePrev();
                    check("previous from PM is GUILD's last view", widget._chanIdx == 7
                        && widget._guildView == FcmGuildChat.VIEW_DIRECTORY);
                    widget.cyclePrev(); widget.cyclePrev(); widget.cyclePrev();
                    check("previous walks back to guild chat", widget._chanIdx == 7 && widget._guildView == FcmGuildChat.VIEW_CHAT);
                    widget.handleSubmittedText("t");
                    check("bare t returns to a FALLOUT 76 channel", widget._chanIdx == 1
                        && subTabs(widget).indexOf("GENERAL") == 0);
                    flash.Lib.trace("GUILD PASS " + provider);
                });
            });
        });
    }

    static function runLegacy(widget:FCMChatWidget, provider:String):Void {
        // The relay never sends a marker or guild rows; the widget still sends `/c` and stays healthy.
        MockXscal.enqueueGuildState(true, "VT", "Vault Tec");
        MockXscal.enqueueIncomingGuild("gm-legacy-1", "Bob", "you should not see this");
        widget.handleSubmittedText("c");
        check("GUILD tab opens before any marker", widget._chanIdx == 7 && subTabs(widget) == "GUILD CHAT");
        submit(widget, provider, "legacy plain GUILD text", "hello guild", "/c hello guild", function():Void {
            check("no guild event delivered (delivered=" + MockXscal.guildEventsDelivered + ")",
                MockXscal.guildEventsDelivered == 0);
            check("no guild row stored (rows=" + guildRows(widget).length + ")", guildRows(widget).length == 0);
            check("membership still unknown", widget._guildState == FcmGuildChat.STATE_UNKNOWN);
            check("link gate untouched", !widget._needsLink);
            // `/guild` would be ordinary chat to an older relay: it never leaves the widget.
            var publicBefore = MockXscal.ordinarySendCount;
            var callsBefore = MockXscal.callCount;
            widget.handleSubmittedText("/guild roster");
            check("legacy /guild stays local", MockXscal.ordinarySendCount == publicBefore
                && MockXscal.callCount == callsBefore && MockXscal.guildSystemCommandCount == 0
                && hasNotice(widget, FcmGuildChat.NO_RELAY_SUPPORT));
            check("legacy GUILD keeps chat only", widget._guildView == FcmGuildChat.VIEW_CHAT
                && subTabs(widget) == "GUILD CHAT");
            flash.Lib.trace("GUILD-LEGACY PASS " + provider);
        });
    }

    public static function start(widget:FCMChatWidget, provider:String, legacy:Bool):Void {
        var attempts = 0;
        var ready = new haxe.Timer(200);
        ready.run = function():Void {
            try {
                if (++attempts > 60) throw "setup timed out";
                if (!widget._connected || widget._authState != "authenticated") return;
                ready.stop();
                run(widget, provider, legacy);
            } catch (error:Dynamic) {
                ready.stop();
                fail(provider, Std.string(error));
            }
        };
    }
}
