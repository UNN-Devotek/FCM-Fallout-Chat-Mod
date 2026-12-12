/**
 * Guild chip on the HUD feed: a relay record carrying `gt=`/`gc=` renders "[GUILD] " before the
 * supporter "[tag] " in the guild colour (solid TextFormat colour only), a record without it
 * renders byte-identically to the legacy row, the `g=` feedback key is never read as a guild,
 * and the user's own optimistic echo inherits the guild once an ACK has supplied it.
 */
@:access(FCMChatWidget)
class GuildTagScenario {
    static function check(label:String, ok:Bool):Void { if (!ok) throw label; }

    static var nextEventId:Int = 950000;

    static function incoming(widget:FCMChatWidget, messageId:String, body:String, carrier:String):Void {
        nextEventId++;
        widget.parseAndRenderEvents('{"success":true,"events":[{"id":' + nextEventId + ','
            + '"kind":"chat.message","channel":"global","messageId":"' + messageId + '",'
            + '"senderUserId":"sim-other-user","senderDisplayName":"Other76","body":"' + body + '",'
            + '"targetUserId":"' + carrier + '"}]}');
    }

    static function record(widget:FCMChatWidget, messageId:String):Dynamic {
        for (rec in widget._records) if (rec.messageId == messageId) return rec;
        throw "missing record " + messageId;
    }

    /** Build the row through the production renderer; the live feed stages rows in slices. */
    static function rowText(widget:FCMChatWidget, body:String):flash.text.TextField {
        for (rec in widget._records) if (rec.body == body) {
            var row = widget.buildFeedMessageRow(rec, 900);
            if (row == null || row.textField == null) throw "row build failed " + body;
            return row.textField;
        }
        throw "missing record " + body;
    }

    static function colorAt(tf:flash.text.TextField, index:Int):Int {
        return tf.getTextFormat(index, index + 1).color;
    }

    public static function start(widget:FCMChatWidget, provider:String):Void {
        var attempts:Int = 0;
        var ready = new haxe.Timer(250);
        ready.run = function():Void {
            try {
                if (++attempts > 80) throw "guild tag setup timed out";
                if (!widget._connected || widget._authState != "authenticated") return;
                if (widget._renderPending) return;
                ready.stop();
                var text:Int = widget._cfg.textColor;

                incoming(widget, "guild-on", "guild row",
                    "FCMHUD/1;m=guild-on;s=1;c=%23FD4DA6;gt=ABC;gc=%2300C8FF;t=VIP");
                incoming(widget, "guild-off", "plain row",
                    "FCMHUD/1;m=guild-off;s=1;c=%23FD4DA6;t=VIP");
                incoming(widget, "guild-feedback-key", "feedback row", "FCMHUD/1;m=guild-feedback-key;g=ABC");
                incoming(widget, "guild-invalid", "invalid row",
                    "FCMHUD/1;m=guild-invalid;gt=abc%5D;gc=%2300C8FF");

                var on = record(widget, "guild-on");
                check("guild tag stored", on.guildTag == "ABC" && on.guildColor == "#00C8FF");
                check("supporter tag unchanged", on.tag == "VIP" && on.supporterStar);
                var off = record(widget, "guild-off");
                check("absent guild stays empty", off.guildTag == null || off.guildTag == "");
                var feedback = record(widget, "guild-feedback-key");
                check("g= feedback is not a guild", feedback.guildTag == null || feedback.guildTag == "");
                var invalid = record(widget, "guild-invalid");
                check("invalid guild rejected", invalid.guildTag == null || invalid.guildTag == "");

                var onTf = rowText(widget, "guild row");
                var guildAt = onTf.text.indexOf("[ABC] ");
                var tagAt = onTf.text.indexOf("[VIP] ");
                var nameAt = onTf.text.indexOf("Other76");
                check("guild precedes supporter tag and name", guildAt >= 0 && guildAt < tagAt && tagAt < nameAt);
                check("guild chip uses guild colour", colorAt(onTf, guildAt) == 0x00C8FF
                    && colorAt(onTf, guildAt + 4) == 0x00C8FF);
                check("supporter tag keeps theme colour", colorAt(onTf, tagAt) == text);
                check("no StyleSheet on the row", onTf.styleSheet == null);
                check("no filters on the row", onTf.filters == null || onTf.filters.length == 0);

                var offTf = rowText(widget, "plain row");
                var moderation:String = widget._canModerate ? "[#" + "guild-off".substr(0, 8).toUpperCase() + "] " : "";
                var offTag:Int = offTf.text.indexOf("[VIP] ");
                var spaces:Int = offTf.text.indexOf("Other76") - (offTag + 6);
                var legacy = FcmFeedText.compose(FcmConfig.chanLabel(off.channel, widget._canModerate),
                    moderation, "VIP", "Other76", "plain row", spaces, "");
                check("no-guild row is byte-identical to the legacy composition", offTf.text == legacy.text);
                check("no-guild row has no guild chip", offTf.text.indexOf("[ABC]") < 0);
                check("no-guild tag keeps theme colour", colorAt(offTf, offTag) == text);
                check("feedback row has no chip", rowText(widget, "feedback row").text.indexOf("[ABC]") < 0);
                var invalidText:String = rowText(widget, "invalid row").text;
                check("invalid row has no chip", invalidText.indexOf("abc") < 0 && invalidText.indexOf("[ABC") < 0);

                // Own echo: the ACK teaches the widget its guild; the next optimistic row has it.
                var firstLocal = "guild-own-1";
                check("fixture outbox 1", widget._outbox.add(firstLocal, "global", "own first",
                    widget._outboxIdentity, "", flash.Lib.getTimer()));
                widget._outbox.attempted(firstLocal, flash.Lib.getTimer());
                widget.addOptimisticEcho("global", "own first", "", "", false, "", "sim-linked-user", firstLocal);
                check("ack applied", widget.updateOptimisticRecord(firstLocal, "guild-own-msg-1", "", false, "",
                    true, "", "XYZ9", "#FF8800"));
                var own = widget.ownCosmeticsForSend();
                check("own guild remembered", own.guildTag == "XYZ9" && own.guildColor == "#FF8800");
                var secondLocal = "guild-own-2";
                check("fixture outbox 2", widget._outbox.add(secondLocal, "global", "own second",
                    widget._outboxIdentity, "", flash.Lib.getTimer()));
                widget.addOptimisticEcho("global", "own second", "", own.tag, own.supporterStar, own.starColor,
                    "sim-linked-user", secondLocal, own.guildTag, own.guildColor);
                var echoTf = rowText(widget, "own second");
                var echoAt = echoTf.text.indexOf("[XYZ9] ");
                check("optimistic echo shows own guild", echoAt >= 0 && colorAt(echoTf, echoAt) == 0xFF8800);

                // Leaving a guild: an ACK with an explicit empty projection clears the chip.
                check("ack clears guild", widget.updateOptimisticRecord(secondLocal, "guild-own-msg-2", "", false,
                    "", true, "", "", ""));
                check("own guild cleared", widget.ownCosmeticsForSend().guildTag == "");

                flash.Lib.trace("GUILD-TAG PASS " + provider
                    + " order=guild-tag-name color=solid legacy=identical feedback=ignored echo=own");
            } catch (error:Dynamic) {
                ready.stop();
                flash.Lib.trace("GUILD-TAG FAIL " + provider + " " + Std.string(error));
            }
        };
    }
}
