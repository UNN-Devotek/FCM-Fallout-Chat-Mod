/**
 * The HUD guild system in the compiled widget: the GUILD sub-tabs (CHAT / ROSTER / SETTINGS /
 * DIRECTORY) with the pending badge, relay views reassembled from several events and rendered
 * on the GUILD tab only, Up/Down scrolling of a view, `/guild` actions answered privately above
 * the open view, the marker switching the views when the player leaves or joins, the local
 * help, and malformed view events ignored. Nothing here may reach a public channel.
 */
@:access(FCMChatWidget)
@:access(MockXscal)
@:access(FcmGuildViewAssembler)
class GuildSystemScenario {
    static function check(label:String, ok:Bool):Void { if (!ok) throw label; }
    static var current:FCMChatWidget = null;

    static function subTabs(widget:FCMChatWidget):String return widget._subTf == null ? "" : widget._subTf.text;
    static function viewText(widget:FCMChatWidget):String return widget == null || widget._logTf == null ? "" : widget._logTf.text;

    static function hasNotice(widget:FCMChatWidget, text:String):Bool {
        for (record in widget._records)
            if (record.messageId == "" && record.senderUserId == "" && record.body.indexOf(text) >= 0) return true;
        return false;
    }

    static function waitFor(provider:String, label:String, ready:Void->Bool, next:Void->Void):Void {
        var attempts = 0;
        var timer = new haxe.Timer(200);
        timer.run = function():Void {
            try {
                if (++attempts > 75) throw label + " timed out (last=" + MockXscal.lastGuildSystemBody
                    + " view=" + StringTools.replace(viewText(current), "\r", " | ").substr(0, 160) + ")";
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
        flash.Lib.trace("GUILD-SYSTEM FAIL " + provider + " " + message);
    }

    /** Render and read the open view. */
    static function shown(widget:FCMChatWidget, text:String):Bool {
        widget.renderRecords();
        return widget._logTf.visible && viewText(widget).indexOf(text) >= 0;
    }

    static function noPublicTraffic(widget:FCMChatWidget, publicBefore:Int):Void {
        check("guild system never sends publicly", MockXscal.ordinarySendCount == publicBefore);
        for (record in widget._records)
            check("guild commands are never echoed", !StringTools.startsWith(record.body, "/guild")
                && record.body.indexOf("FCMGUILDVIEW") < 0);
    }

    /**
     * Fallout's GFx lacks Flash 19 Array.removeAt, which Haxe's Array.remove calls. Ruffle has it,
     * so replace remove on the assembler's pending array and require that completing a
     * multi-part view never calls it.
     */
    static function assemblerAvoidsRemoveAt():Void {
        var assembler = new FcmGuildViewAssembler();
        var row = {kind: "text", text: "Member1"};
        check("first part waits", assembler.accept({view: 1, snapshot: "s1", index: 0, count: 2, rows: [row]}) == null);
        var unavailableCalls = 0;
        untyped assembler.pending.get(1)["remove"] = function(_:Dynamic):Bool {
            unavailableCalls++;
            throw "removeAt is unavailable in GFx";
        };
        var rows = assembler.accept({view: 1, snapshot: "s1", index: 1, count: 2, rows: [row]});
        check("multi-part view completes without removeAt", rows != null && rows.length == 2 && unavailableCalls == 0);
    }

    static function run(widget:FCMChatWidget, provider:String):Void {
        current = widget;
        assemblerAvoidsRemoveAt();
        var publicBefore = MockXscal.ordinarySendCount;
        MockXscal.enqueueGuildState(true, "VT", "Vault Tec", 2);
        waitFor(provider, "member marker with pending", function() return widget._guildPending == 2, function():Void {
            widget.handleSubmittedText("c");
            check("member sub-tabs with the applications badge",
                subTabs(widget) == "[VT]   CHAT   ROSTER (2)   SETTINGS   DIRECTORY");
            check("c opens guild chat for a member", widget._guildView == FcmGuildChat.VIEW_CHAT);
            var recordsBefore = widget._records.length;

            // ROSTER: requested privately, delivered in two parts and reassembled.
            widget.handleSubmittedText("/guild roster");
            check("roster opens on the GUILD tab", widget._chanIdx == 7 && widget._guildView == FcmGuildChat.VIEW_ROSTER);
            // Sends leave the widget on a deferred callback; the view arriving proves the request.
            waitFor(provider, "roster view", function() return shown(widget, "Member22"), function():Void {
                check("roster requested", MockXscal.lastGuildSystemBody == "/guild view roster");
                var text = viewText(widget);
                check("roster has applications, members and online rows", text.indexOf("APPLICATIONS (2)") >= 0
                    && text.indexOf("MEMBERS 24/50 - 3 ONLINE") >= 0 && text.indexOf("Simulator76 (you)") >= 0);
                check("view events never become chat records", widget._records.length == recordsBefore);
                check("the view replaces the feed", widget._feedLayer == null || !widget._feedLayer.visible);
                if (widget._logTf.maxScrollV > 1) {
                    widget.scrollDown(); widget.scrollDown();
                    check("Down scrolls the view", widget._logTf.scrollV == 3);
                    widget.scrollUp();
                    check("Up scrolls the view", widget._logTf.scrollV == 2);
                    widget.renderRecords();
                    check("scroll survives a re-render", widget._logTf.scrollV == 2);
                }

                // An action answers on g= above the open view and refreshes marker and roster.
                widget.handleSubmittedText("/guild approve Dee");
                waitFor(provider, "approve", function() return widget._guildPending == 1
                        && widget._guildViewFeedback == "Dee joined the guild.", function():Void {
                    check("badge follows the marker", subTabs(widget).indexOf("ROSTER (1)") > 0);
                    check("feedback shown above the view", shown(widget, "Dee joined the guild.")
                        && viewText(widget).indexOf("Dee joined the guild.") < viewText(widget).indexOf("MEMBERS"));
                    check("feedback is not a guild chat row", !hasNotice(widget, "Dee joined the guild."));
                    check("an approved applicant leaves the roster", shown(widget, "Eli: let me in")
                        && viewText(widget).indexOf("Dee: let me in") < 0);

                    // SETTINGS through next, then an MOTD change.
                    widget.cycleChannel();
                    check("next opens SETTINGS", widget._guildView == FcmGuildChat.VIEW_SETTINGS
                        && widget._guildViewFeedback == "");
                    waitFor(provider, "settings view", function() return shown(widget, "Raid at 8"), function():Void {
                        widget.handleSubmittedText("/guild motd Meet at Whitespring");
                        waitFor(provider, "motd", function() return shown(widget, "Meet at Whitespring")
                                && widget._guildViewFeedback == "Message of the day saved.", function():Void {
                            widget.cycleChannel();
                            check("next opens DIRECTORY", widget._guildView == FcmGuildChat.VIEW_DIRECTORY);
                            waitFor(provider, "directory view", function() return shown(widget, "YOUR GUILD"), function():Void {
                                widget.handleSubmittedText("/guild find bos");
                                check("search stays on the directory", widget._guildView == FcmGuildChat.VIEW_DIRECTORY);
                                waitFor(provider, "directory search request",
                                    function() return MockXscal.lastGuildSystemBody == "/guild view directory bos",
                                    function():Void leaveAndJoin(widget, provider, publicBefore));
                            });
                        });
                    });
                });
            });
        });
    }

    static function leaveAndJoin(widget:FCMChatWidget, provider:String, publicBefore:Int):Void {
        widget.handleSubmittedText("/guild leave");
        waitFor(provider, "leave prompt", function() return widget._guildViewFeedback.indexOf("/guild leave confirm") >= 0, function():Void {
            check("leave needs confirm", widget._guildState == FcmGuildChat.STATE_MEMBER);
            widget.handleSubmittedText("/guild leave confirm");
            waitFor(provider, "left", function() return widget._guildState == FcmGuildChat.STATE_NONE
                    && shown(widget, "INVITES (1)"), function():Void {
                check("no-guild sub-tabs with the invites badge", subTabs(widget) == "NOT IN A GUILD   DIRECTORY (1)");
                check("directory offers JOIN", viewText(widget).indexOf("JOIN") >= 0);
                var requests = MockXscal.guildViewRequestCount;
                widget.handleSubmittedText("/guild roster");
                check("no roster without a guild", MockXscal.guildViewRequestCount == requests
                    && hasNotice(widget, FcmGuildChat.NOT_MEMBER_NOTICE)
                    && widget._guildView == FcmGuildChat.VIEW_DIRECTORY);

                widget.handleSubmittedText("/guild join BOS");
                waitFor(provider, "joined", function() return widget._guildState == FcmGuildChat.STATE_MEMBER
                        && widget._guildTag == "BOS", function():Void {
                    check("joined sub-tabs", StringTools.startsWith(subTabs(widget), "[BOS]   CHAT"));
                    check("still on the directory", widget._guildView == FcmGuildChat.VIEW_DIRECTORY);
                    waitFor(provider, "joined directory", function() return shown(widget, "YOUR GUILD"), function():Void {
                        // Local help needs no relay round trip.
                        // (callCount also counts provider log calls, so count relay commands and sends instead.)
                        var guildCommands = MockXscal.guildSystemCommandCount;
                        var sends = MockXscal.ordinarySendCount;
                        widget.handleSubmittedText("/guild help");
                        check("help view opens", widget._guildView == FcmGuildChat.VIEW_HELP);
                        check("help is shown", shown(widget, "GUILD COMMANDS"));
                        check("staff see the moderator commands", widget._canModerate && shown(widget, "MODERATORS")
                            && viewText(widget).indexOf("/guild mute | unmute <TAG>") >= 0);
                        widget.handleSubmittedText("c");
                        check("c returns to guild chat", widget._guildView == FcmGuildChat.VIEW_CHAT);

                        // A malformed or partial view is ignored without a chat row.
                        var recordsBefore = widget._records.length;
                        MockXscal.enqueueEvent({kind:"chat.message", id:MockXscal.scenarioEvents.length + 1, messageId:"guild-view-bad", channel:"system",
                            senderUserId:"system", senderDisplayName:"FCM", body:"FCMGUILDVIEW/1;{bad",
                            createdAt:FcmFeedPlan.utcTimestamp(Date.now()), targetUserId:""});
                        MockXscal.enqueueIncomingGuild("gm-after-bad", "Bob", "still here");
                        waitFor(provider, "after malformed view", function() return widget._records.length == recordsBefore + 1,
                                function():Void {
                            check("malformed view ignored", widget._records[widget._records.length - 1].body == "still here");
                            check("help is local", MockXscal.guildSystemCommandCount == guildCommands
                                && MockXscal.ordinarySendCount == sends);
                            observeAndMute(widget, provider, publicBefore);
                        });
                    });
                });
            });
        });
    }

    /** Staff see another guild's chat in General only, and `/guild mute` goes to the relay privately. */
    static function observeAndMute(widget:FCMChatWidget, provider:String, publicBefore:Int):Void {
        var unread = widget._guildUnread;
        var recordsBefore = widget._records.length;
        MockXscal.enqueueObservedGuild("gm-obs-1", "Eve", "EN", "enclave meeting");
        waitFor(provider, "observed row", function() return widget._records.length == recordsBefore + 1, function():Void {
            var row = widget._records[widget._records.length - 1];
            check("observed row stored for General", row.channel == FcmGuildChat.OBSERVED_SLUG
                && row.guildTag == "EN" && row.user == "Eve" && row.body == "enclave meeting");
            check("observed rows stay off the GUILD tab", FcmCommand.recordVisible("global", row.channel)
                && !FcmCommand.recordVisible("guild", row.channel));
            check("observed rows are never guild unread", widget._guildUnread == unread
                && widget._guildState == FcmGuildChat.STATE_MEMBER && widget._guildTag == "BOS");
            widget.handleSubmittedText("/guild mute EN");
            waitFor(provider, "mute", function() return MockXscal.guildObserverMuted.indexOf("EN") >= 0
                    && hasNotice(widget, "[EN] is muted in your General feed."), function():Void {
                check("mute sent to the relay", MockXscal.lastGuildSystemBody == "/guild mute EN");
                var delivered = MockXscal.observedGuildDelivered;
                MockXscal.enqueueObservedGuild("gm-obs-2", "Eve", "EN", "muted now");
                check("a muted guild is filtered by the relay", MockXscal.observedGuildDelivered == delivered);
                refreshAndLateRows(widget, provider, publicBefore);
            });
        });
    }

    /**
     * Interleaved view parts (two views, and two snapshots of one view) all complete; an
     * unchanged marker (someone else changed the guild) refreshes the open view.
     */
    static function refreshAndLateRows(widget:FCMChatWidget, provider:String, publicBefore:Int):Void {
        widget.handleSubmittedText("/guild settings");
        check("settings opens", widget._guildView == FcmGuildChat.VIEW_SETTINGS);
        waitFor(provider, "settings before interleave", function() return shown(widget, "MESSAGE OF THE DAY"), function():Void {
            MockXscal.enqueueInterleavedGuildViews("interleaved roster row", "interleaved settings row");
            waitFor(provider, "interleaved settings", function() return shown(widget, "interleaved settings row"), function():Void {
                var roster = widget._guildViewRows[FcmGuildChat.VIEW_ROSTER];
                check("the interleaved roster also completed", roster != null && roster.length == 2
                    && roster[1].text == "interleaved roster row");
                check("the newer settings snapshot replaced the older one", !shown(widget, "stale settings row"));

                // Past the refresh throttle, an unchanged marker asks for the open view again.
                widget._guildViewRequestedAt = -100000.0;
                var requests = MockXscal.guildViewRequestCount;
                MockXscal.enqueueGuildState(true, widget._guildTag, widget._guildName, widget._guildPending);
                waitFor(provider, "refresh on unchanged marker", function() return MockXscal.guildViewRequestCount == requests + 1
                        && MockXscal.lastGuildSystemBody == "/guild view settings", function():Void {
                    deferredRefreshAndLateRows(widget, provider, publicBefore);
                });
            });
        });
    }

    /**
     * Inside the refresh throttle further changes are deferred, not dropped: two markers make one
     * refresh about 3 s later. Then a guild row arriving after a not-a-member marker keeps it.
     */
    static function deferredRefreshAndLateRows(widget:FCMChatWidget, provider:String, publicBefore:Int):Void {
        var deferredFrom = MockXscal.guildViewRequestCount;
        var markedAt = flash.Lib.getTimer();
        widget._guildViewRequestedAt = markedAt;
        MockXscal.enqueueGuildState(true, widget._guildTag, widget._guildName, widget._guildPending);
        MockXscal.enqueueGuildState(true, widget._guildTag, widget._guildName, widget._guildPending);
        waitFor(provider, "deferred refresh", function() return MockXscal.guildViewRequestCount > deferredFrom, function():Void {
            check("the deferred refresh waited for the throttle", flash.Lib.getTimer() - markedAt >= 2000);
            check("two markers inside the throttle make one refresh", MockXscal.guildViewRequestCount == deferredFrom + 1
                && MockXscal.lastGuildSystemBody == "/guild view settings");
            MockXscal.enqueueGuildState(false);
            waitFor(provider, "kicked", function() return widget._guildState == FcmGuildChat.STATE_NONE, function():Void {
                var recordsBefore = widget._records.length;
                MockXscal.enqueueIncomingGuild("gm-late-1", "Bob", "sent before the kick");
                waitFor(provider, "late row", function() return widget._records.length == recordsBefore + 1, function():Void {
                    check("a late row keeps the not-a-member state", widget._guildState == FcmGuildChat.STATE_NONE
                        && StringTools.startsWith(subTabs(widget), "NOT IN A GUILD"));
                    noPublicTraffic(widget, publicBefore);
                    flash.Lib.trace("GUILD-SYSTEM PASS " + provider);
                });
            });
        });
    }

    public static function start(widget:FCMChatWidget, provider:String):Void {
        var attempts = 0;
        var ready = new haxe.Timer(200);
        ready.run = function():Void {
            try {
                if (++attempts > 60) throw "setup timed out";
                if (!widget._connected || widget._authState != "authenticated") return;
                ready.stop();
                run(widget, provider);
            } catch (error:Dynamic) {
                ready.stop();
                fail(provider, Std.string(error));
            }
        };
    }
}
