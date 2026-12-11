/**
 * Unit tests for FcmPrivateMessage. Run: haxe test-private-message.hxml
 */
class TestFcmPrivateMessage {
    static var failures:Int = 0;

    static function check(name:String, cond:Bool):Void {
        if (cond) Sys.println("ok   - " + name);
        else { Sys.println("FAIL - " + name); failures++; }
    }

    static function main():Void {
        var incoming = "FCMHUD/1;m=pm-1;pm=in;pn=Vault%20Dweller%3B76";
        var outgoing = "FCMHUD/1;m=pm-2;pm=out;pn=Bob;ph=1";
        check("incoming direction", FcmPrivateMessage.direction(incoming) == "in");
        check("outgoing direction", FcmPrivateMessage.direction(outgoing) == "out");
        check("incoming carrier is a PM", FcmPrivateMessage.isPrivateMessage(incoming));
        check("peer name decoded", FcmPrivateMessage.peer(incoming) == "Vault Dweller;76");
        check("live row is not history", !FcmPrivateMessage.isHistory(incoming));
        check("backfilled row is history", FcmPrivateMessage.isHistory(outgoing));
        check("message id from m key", FcmConfig.hudTransportMessageId(outgoing) == "pm-2");

        for (wire in ["", null, "FCMHUD/1;m=abc", "FCMHUD/1;g=PM%20sent", "FCMHUD/1;pm=in;pn=Bob",
                "FCMHUD/1;m=x;pm=sideways;pn=Bob", "XFCMHUD/1;m=x;pm=in;pn=Bob", "FCMHUD/1;m=x;xpm=in"])
            check("not a PM carrier: " + wire, !FcmPrivateMessage.isPrivateMessage(wire));
        check("cosmetic keys are not PM keys", FcmPrivateMessage.direction("FCMHUD/1;m=x;n=%23ffffff;t=VIP") == "");

        check("missing peer name falls back", FcmPrivateMessage.peer("FCMHUD/1;m=x;pm=in") == "unknown");
        check("blank peer name falls back", FcmPrivateMessage.peer("FCMHUD/1;m=x;pm=in;pn=%20%20") == "unknown");
        var long = [for (_ in 0...80) "a"].join("");
        check("peer name bounded", FcmPrivateMessage.peer("FCMHUD/1;m=x;pm=in;pn=" + long).length == 64);
        check("peer name has no line breaks", FcmPrivateMessage.peer("FCMHUD/1;m=x;pm=in;pn=a%0Ab").indexOf("\n") < 0);

        check("incoming row shows the sender", FcmPrivateMessage.rowUser("in", "Bob") == "Bob");
        check("outgoing row shows the recipient", FcmPrivateMessage.rowUser("out", "Bob") == "To Bob");

        check("live incoming PM off the PM tab is unread", FcmPrivateMessage.nextUnread(0, true, false, false) == 1);
        check("outgoing PM never unread", FcmPrivateMessage.nextUnread(2, false, false, false) == 2);
        check("history PM never unread", FcmPrivateMessage.nextUnread(2, true, true, false) == 2);
        check("PM read while viewing the PM tab", FcmPrivateMessage.nextUnread(0, true, false, true) == 0);
        check("unread count is capped", FcmPrivateMessage.nextUnread(99, true, false, false) == 99);

        check("PM-tab text becomes a reply", FcmPrivateMessage.replyCommand("  hey there ") == "/re hey there");
        check("empty PM-tab text sends nothing", FcmPrivateMessage.replyCommand("   ") == ""
            && FcmPrivateMessage.replyCommand(null) == "");
        check("reply command is a relay PM command",
            FcmCommand.privateMessageCommand(FcmPrivateMessage.replyCommand("hi")) == "/re hi");

        check("tab label without unread", FcmPrivateMessage.tabLabel(0) == "PM");
        check("tab label with unread", FcmPrivateMessage.tabLabel(3) == "PM (3)");
        check("tab label caps unread", FcmPrivateMessage.tabLabel(99) == "PM (99+)");
        check("PM channel label", FcmConfig.chanLabel("pm") == "PM");
        var cfg = new FcmConfig();
        check("PM rows use the whisper colour", cfg.channelColor("pm") == cfg.chanColorPm
            && cfg.chanColorPm != cfg.channelColor("global"));

        if (failures > 0) {
            Sys.println(failures + " FcmPrivateMessage test(s) failed");
            Sys.exit(1);
        }
        Sys.println("All FcmPrivateMessage tests passed");
    }
}
