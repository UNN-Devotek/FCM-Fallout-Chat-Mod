/**
 * Private messages in the compiled widget: receiving into the PM tab, shown on every other tab,
 * unread count, `/w`, slash-stripped `re` and PM-tab replies, unknown-name feedback, tab
 * navigation, and a widget below the relay's PM gate (`pm-legacy`) receiving nothing.
 */
@:access(FCMChatWidget)
@:access(MockXscal)
class PrivateMessageScenario {
    static function check(label:String, ok:Bool):Void { if (!ok) throw label; }

    static var current:FCMChatWidget = null;

    static function pmRows(widget:FCMChatWidget):Array<Dynamic> {
        // Command feedback sent from the PM tab is a local notice on that tab, not a PM.
        return [for (record in widget._records) if (record.channel == "pm" && record.messageId != "") record];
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

    /**
     * Submit through the production path and wait for the relay's private answer. An empty
     * `feedback` is a successful send: the relay answers with no notice (the row confirms it).
     */
    static function submit(widget:FCMChatWidget, provider:String, label:String, text:String,
            expectedBody:String, feedback:String, next:Void->Void):Void {
        var commandsBefore = MockXscal.pmCommandCount;
        widget.handleSubmittedText(text);
        var attempts = 0;
        var timer = new haxe.Timer(200);
        timer.run = function():Void {
            try {
                if (++attempts > 75) throw label + " timed out (last=" + MockXscal.lastPmBody + ")";
                if (MockXscal.pmCommandCount != commandsBefore + 1 || widget._outbox.entries.length > 0
                        || (feedback.length > 0 && !hasNotice(widget, feedback))) return;
                timer.stop();
                check(label + " shows no sent notice", !hasNotice(widget, "PM sent"));
                check(label + " sent canonical command", MockXscal.lastPmBody == expectedBody);
                check(label + " uses the General transport", MockXscal.lastPmChannel == "global");
                // The delivered PM row legitimately carries the text (PM-tab replies send it as is);
                // no other row, such as an optimistic public echo, may.
                for (record in widget._records)
                    check(label + " command is never echoed", record.channel == "pm"
                        || (record.body != expectedBody && record.body != text));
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
                if (++attempts > 75) throw label + " timed out (pm rows=" + [for (r in pmRows(current)) r.user + ":" + r.body + ":" + r.messageId].join(" / ") + ")";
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
        flash.Lib.trace("PM FAIL " + provider + " " + message);
    }

    static function run(widget:FCMChatWidget, provider:String, legacy:Bool):Void {
        current = widget;
        var label = legacy ? "PM-LEGACY" : "PM";
        check("widget reports its version to the relay", MockXscal.lastClientVersion == FCMChatWidget.VERSION);
        check("relay gate matches this build", MockXscal.widgetReceivesPms() == !legacy);
        check("PM is the last main tab", widget.navOrder()[widget.navOrder().length - 1] == 6
            && widget.channelTabLabel(6) == "PM" && widget.tabOrder().indexOf(6) < 0);
        widget.selectChannel(0);
        var sendsBefore = MockXscal.ordinarySendCount;

        if (legacy) {
            // The relay never sends PM events below its gate; the widget stays healthy.
            MockXscal.enqueueIncomingPm("pm-legacy-1", "Bob", "you should not see this");
            submit(widget, provider, "legacy /w", "/w Carol hi there", "/w Carol hi there", "",
                function():Void {
                    check("no PM event delivered", MockXscal.pmEventsDelivered == 0 && pmRows(widget).length == 0);
                    check("no unread count", widget._pmUnread == 0 && widget.channelTabLabel(6) == "PM");
                    check("link gate untouched", !widget._needsLink);
                    check("no public send", MockXscal.ordinarySendCount == sendsBefore);
                    flash.Lib.trace(label + " PASS " + provider);
                });
            return;
        }

        // History rows never count as unread; a live incoming PM does until the tab is viewed.
        MockXscal.enqueueIncomingPm("pm-history-1", "Ada", "older hello", true);
        // A PM body is player text: it must never act as a control or link notice.
        MockXscal.enqueueIncomingPm("pm-spoof-1", "Mallory", "Your FCM link code is ABC123");
        MockXscal.enqueueIncomingPm("pm-live-1", "Bob", "psst over here", false,
            MockXscal.SUPPORTER_COSMETICS + ";gt=VT;gc=%23112233");
        waitFor(provider, "incoming PMs", function() return pmRows(widget).length == 3, function():Void {
            var rows = pmRows(widget);
            check("incoming row user is the sender", rows[2].user == "Bob" && rows[2].pmIncoming == true
                && rows[2].messageId == "pm-live-1" && rows[2].senderUserId == "");
            check("history row is stored", rows[0].user == "Ada" && rows[0].body == "older hello");
            check("PM row carries the sender's supporter look", rows[2].supporterStar == true
                && rows[2].color == "#ff8800" && rows[2].tag == "VIP" && rows[2].guildTag == "VT"
                && rows[2].guildColor == "#112233");
            check("plain PM sender has no supporter look", rows[0].supporterStar == false && rows[0].color == "");
            check("unread counts live incoming PMs only", widget._pmUnread == 2
                && widget.channelTabLabel(6) == "PM (2)");
            check("PM body is not a link notice", !widget._needsLink && rows[1].body.indexOf("ABC123") >= 0
                && rows[1].user == "Mallory");
            widget.renderRecords();
            var general = feedText(widget);
            check("incoming PM mirrored into General", general.indexOf("[PM]") >= 0
                && general.indexOf("psst over here") >= 0);
            widget.selectChannel(1);
            widget.renderRecords();
            check("incoming PM shows on Trading too", feedText(widget).indexOf("psst over here") >= 0);
            widget.selectChannel(0);
            // Replaying the same PM (subscribe backfill overlap) does not duplicate it.
            MockXscal.enqueueIncomingPm("pm-live-1", "Bob", "psst over here", true);

            submit(widget, provider, "/re", "re hey Bob", "/re hey Bob", "", function():Void {
                waitFor(provider, "outgoing reply row", function() return pmRows(widget).length == 4, function():Void {
                    var reply = pmRows(widget)[3];
                    check("reply goes to the last partner", reply.user == "To Bob" && reply.body == "hey Bob"
                        && reply.pmIncoming != true);
                    check("outgoing PM is not unread", widget._pmUnread == 2);
                    submit(widget, provider, "/w", "/w Carol hi there", "/w Carol hi there", "", function():Void {
                        waitFor(provider, "outgoing /w row", function() return pmRows(widget).length == 5, function():Void {
                            check("outgoing row reads To Carol", pmRows(widget)[4].user == "To Carol"
                                && pmRows(widget)[4].body == "hi there");
                            submit(widget, provider, "unknown name", "/w Nobody76 hello", "/w Nobody76 hello",
                                "No FCM player named Nobody76.", function():Void {
                                    check("unknown name adds no PM row", pmRows(widget).length == 5);
                                    finish(widget, provider, sendsBefore);
                                });
                        });
                    });
                });
            });
        });
    }

    static function finish(widget:FCMChatWidget, provider:String, sendsBefore:Int):Void {
        widget.renderRecords();
        var general = feedText(widget);
        check("outgoing PMs show on General", general.indexOf("To Carol") >= 0 && general.indexOf("To Bob") >= 0);
        widget.selectChannel(2);
        widget.renderRecords();
        var events = feedText(widget);
        check("both PM directions show on Events", events.indexOf("To Carol") >= 0
            && events.indexOf("psst over here") >= 0);
        widget.selectChannel(0);
        widget.handleSubmittedText("p");
        check("bare p selects the PM tab", widget._chanIdx == 6);
        check("viewing the PM tab clears unread", widget._pmUnread == 0 && widget.channelTabLabel(6) == "PM");
        widget.renderRecords();
        var pmFeed = feedText(widget);
        check("PM tab shows both directions", pmFeed.indexOf("To Carol") >= 0 && pmFeed.indexOf("psst over here") >= 0
            && pmFeed.indexOf("older hello") >= 0);
        check("PM tab hides public chat", pmFeed.indexOf("Deterministic history row") < 0);
        MockXscal.enqueueIncomingPm("pm-live-2", "Dana", "seen while viewing");
        waitFor(provider, "PM while viewing", function() return pmRows(widget).length == 6, function():Void {
            check("PM read while the tab is shown", widget._pmUnread == 0);
            // Plain text on the PM tab replies to the latest PM conversation.
            submit(widget, provider, "PM-tab reply", "plain text on the PM tab", "/re plain text on the PM tab",
                "", function():Void {
                    waitFor(provider, "PM-tab reply row", function() return pmRows(widget).length == 7, function():Void {
                        var reply = pmRows(widget)[6];
                        check("PM-tab text reaches the latest partner", reply.user == "To Dana"
                            && reply.body == "plain text on the PM tab");
                        check("PM tab stays selected after replying", widget._chanIdx == 6);
                        widget.renderRecords();
                        var replyFeed = feedText(widget);
                        check("reply shows on the PM tab without a sent notice", replyFeed.indexOf("To Dana") >= 0
                            && replyFeed.indexOf("PM sent") < 0);
                        check("supporter tag renders on the PM row", replyFeed.indexOf("VIP") >= 0
                            && replyFeed.indexOf("VT") >= 0);
                        submit(widget, provider, "/p reply", "/p also a reply", "/re also a reply", "",
                            function():Void {
                                widget.cycleChannel();
                                check("next tab wraps from PM to General", widget._chanIdx == 0);
                                widget.cyclePrev();
                                check("previous tab wraps from General to PM", widget._chanIdx == 6);
                                widget.handleSubmittedText("g");
                                check("bare g leaves the PM tab", widget._chanIdx == 0);
                                check("no PM command was published", MockXscal.ordinarySendCount == sendsBefore);
                                flash.Lib.trace("PM PASS " + provider);
                            });
                    });
                });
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
