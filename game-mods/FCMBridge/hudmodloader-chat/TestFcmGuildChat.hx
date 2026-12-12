/**
 * Unit tests for FcmGuildChat. Run: haxe test-guild-chat.hxml
 */
import FcmGuildChat;
import FcmGuildChat.GuildViewRow;

class TestFcmGuildChat {
    static var failures:Int = 0;

    static function check(name:String, cond:Bool):Void {
        if (cond) Sys.println("ok   - " + name);
        else { Sys.println("FAIL - " + name); failures++; }
    }

    static function main():Void {
        var incoming = "FCMHUD/1;m=gm-1;gm=in;gn=Vault%20Dweller%3B76";
        var outgoing = "FCMHUD/1;m=gm-2;gm=out;gn=Me;gh=1";
        check("incoming direction", FcmGuildChat.direction(incoming) == "in");
        check("outgoing direction", FcmGuildChat.direction(outgoing) == "out");
        check("incoming carrier is a guild row", FcmGuildChat.isGuildMessage(incoming));
        check("sender name decoded", FcmGuildChat.sender(incoming) == "Vault Dweller;76");
        check("live row is not history", !FcmGuildChat.isHistory(incoming));
        check("backfilled row is history", FcmGuildChat.isHistory(outgoing));
        check("message id from m key", FcmConfig.hudTransportMessageId(outgoing) == "gm-2");

        for (wire in ["", null, "FCMHUD/1;m=abc", "FCMHUD/1;g=Sent%20to%20your%20guild.", "FCMHUD/1;gm=in;gn=Bob",
                "FCMHUD/1;m=x;gm=sideways;gn=Bob", "XFCMHUD/1;m=x;gm=in;gn=Bob", "FCMHUD/1;m=x;pm=in;pn=Bob"])
            check("not a guild carrier: " + wire, !FcmGuildChat.isGuildMessage(wire));
        check("a PM carrier is never a guild row", FcmGuildChat.direction("FCMHUD/1;m=x;pm=in;pn=Bob") == "");
        check("guild cosmetic keys are not guild-row keys", FcmGuildChat.direction("FCMHUD/1;m=x;gt=VT;gc=%23ffffff") == "");
        // The relay appends the sender's cosmetics after the guild keys (no guild chip on own rows).
        var styled = "FCMHUD/1;m=gm-3;gm=out;gn=Devotek;n=%23ff8800;s=1;c=%2300ccff;t=VIP";
        check("styled guild row keeps its guild keys", FcmGuildChat.isGuildMessage(styled)
            && FcmGuildChat.direction(styled) == "out" && FcmGuildChat.sender(styled) == "Devotek");
        check("styled guild row cosmetics", FcmConfig.hudTransportNameColor(styled) == "#ff8800"
            && FcmConfig.hudTransportHasStar(styled) && FcmConfig.hudTransportStarColor(styled) == "#00ccff"
            && FcmConfig.hudTransportTag(styled) == "VIP" && FcmConfig.hudTransportGuildTag(styled) == "");
        var observedStyled = "FCMHUD/1;m=gm-4;gm=obs;gn=Bob;gt=EN;n=%23ff8800;s=1";
        check("observed row label survives cosmetics", FcmGuildChat.observedLabel(observedStyled) == "EN"
            && FcmConfig.hudTransportHasStar(observedStyled));

        check("missing sender falls back", FcmGuildChat.sender("FCMHUD/1;m=x;gm=in") == "unknown");
        check("blank sender falls back", FcmGuildChat.sender("FCMHUD/1;m=x;gm=in;gn=%20%20") == "unknown");
        var long = [for (_ in 0...80) "a"].join("");
        check("sender bounded", FcmGuildChat.sender("FCMHUD/1;m=x;gm=in;gn=" + long).length == FcmGuildChat.MAX_NAME_LENGTH);
        check("sender newlines flattened", FcmGuildChat.sender("FCMHUD/1;m=x;gm=in;gn=a%0Ab").indexOf("\n") < 0);

        // Membership marker
        var member = "FCMHUD/1;gs=1;gst=VT;gsn=Vault%20Tec%3B%20Ops";
        check("member marker recognised", FcmGuildChat.isState(member));
        check("member state", FcmGuildChat.state(member) == FcmGuildChat.STATE_MEMBER);
        check("tag decoded", FcmGuildChat.stateTag(member) == "VT");
        check("name decoded", FcmGuildChat.stateName(member) == "Vault Tec; Ops");
        check("no-guild marker", FcmGuildChat.state("FCMHUD/1;gs=0") == FcmGuildChat.STATE_NONE);
        check("no-guild marker recognised", FcmGuildChat.isState("FCMHUD/1;gs=0"));
        check("other carriers are not markers", !FcmGuildChat.isState(incoming) && !FcmGuildChat.isState("FCMHUD/1;gs=2"));
        check("non-marker state is unknown", FcmGuildChat.state(incoming) == FcmGuildChat.STATE_UNKNOWN);
        check("tag bounded", FcmGuildChat.stateTag("FCMHUD/1;gs=1;gst=ABCDEFGHIJK").length == FcmGuildChat.MAX_TAG_LENGTH);

        // Header line
        check("header with tag", FcmGuildChat.headerLabel(FcmGuildChat.STATE_MEMBER, "VT", "Vault Tec") == "[VT] Vault Tec");
        check("header without tag", FcmGuildChat.headerLabel(FcmGuildChat.STATE_MEMBER, "", "Vault Tec") == "Vault Tec");
        check("header without name", FcmGuildChat.headerLabel(FcmGuildChat.STATE_MEMBER, "", "") == "YOUR GUILD");
        check("header not in a guild", FcmGuildChat.headerLabel(FcmGuildChat.STATE_NONE, "VT", "X") == "NOT IN A GUILD");
        check("header before a marker", FcmGuildChat.headerLabel(FcmGuildChat.STATE_UNKNOWN, "", "") == "GUILD CHAT");

        // Command normalization
        check("/c sends", FcmGuildChat.command("/c rally at the camp") == "/c rally at the camp");
        check(".c sends", FcmGuildChat.command(".c hi") == "/c hi");
        check("uppercase /C sends", FcmGuildChat.command("/C hi") == "/c hi");
        check("extra spaces collapse at the ends", FcmGuildChat.command("  /c   hi there  ") == "/c hi there");
        check("bare /c is not a send", FcmGuildChat.command("/c") == "");
        check("/c with only spaces is not a send", FcmGuildChat.command("/c    ") == "");
        check("bare c prose stays chat", FcmGuildChat.command("c u later") == "");
        check("/camp is not /c", FcmGuildChat.command("/camp is up") == "");
        check("/c? is not /c", FcmGuildChat.command("/c?x") == "");
        check("null input", FcmGuildChat.command(null) == "");

        // Unread
        check("live incoming adds unread", FcmGuildChat.nextUnread(0, true, false, false) == 1);
        check("own row never unread", FcmGuildChat.nextUnread(2, false, false, false) == 2);
        check("history never unread", FcmGuildChat.nextUnread(2, true, true, false) == 2);
        check("viewing the tab never unread", FcmGuildChat.nextUnread(2, true, false, true) == 2);
        check("unread capped", FcmGuildChat.nextUnread(99, true, false, false) == 99);
        check("tab label plain", FcmGuildChat.tabLabel(0) == "GUILD");
        check("tab label count", FcmGuildChat.tabLabel(3) == "GUILD (3)");
        check("tab label capped", FcmGuildChat.tabLabel(150) == "GUILD (99+)");

        // Pending count (gp)
        check("pending applications", FcmGuildChat.pending("FCMHUD/1;gs=1;gst=VT;gsn=V;gp=3") == 3);
        check("no pending key", FcmGuildChat.pending("FCMHUD/1;gs=0") == 0);
        check("pending capped", FcmGuildChat.pending("FCMHUD/1;gs=0;gp=500") == 99);
        check("bad pending ignored", FcmGuildChat.pending("FCMHUD/1;gs=0;gp=-4") == 0
            && FcmGuildChat.pending("FCMHUD/1;gs=0;gp=x") == 0);

        // Sub-views
        var member = FcmGuildChat.STATE_MEMBER, none = FcmGuildChat.STATE_NONE, unknown = FcmGuildChat.STATE_UNKNOWN;
        check("member views", FcmGuildChat.views(member).join(",") == "0,1,2,3");
        check("non-member sees the directory only", FcmGuildChat.views(none).join(",") == "3");
        check("older relay keeps chat only", FcmGuildChat.views(unknown).join(",") == "0");
        check("c opens chat for a member", FcmGuildChat.defaultView(member) == FcmGuildChat.VIEW_CHAT);
        check("c opens the directory without a guild", FcmGuildChat.defaultView(none) == FcmGuildChat.VIEW_DIRECTORY);
        check("views need a marker", !FcmGuildChat.relaySupportsViews(unknown) && FcmGuildChat.relaySupportsViews(none));
        check("applications badge on ROSTER", FcmGuildChat.viewTabLabel(FcmGuildChat.VIEW_ROSTER, member, 2) == "ROSTER (2)");
        check("no badge on SETTINGS", FcmGuildChat.viewTabLabel(FcmGuildChat.VIEW_SETTINGS, member, 2) == "SETTINGS");
        check("invites badge on DIRECTORY", FcmGuildChat.viewTabLabel(FcmGuildChat.VIEW_DIRECTORY, none, 1) == "DIRECTORY (1)");
        check("member header is the tag", FcmGuildChat.shortHeader(member, "VT", "Vault Tec") == "[VT]");
        check("long untagged name clipped", FcmGuildChat.shortHeader(member, "", "A Very Long Guild Name Indeed").length == 20);
        check("non-member header", FcmGuildChat.shortHeader(none, "", "") == "NOT IN A GUILD");

        // /guild commands
        check("guild command normalized", FcmGuildChat.guildCommand("  .Guild   join VT ") == "/guild join VT");
        check("bare /guild", FcmGuildChat.guildCommand("/guild") == "/guild");
        check("/guilds is not a guild command", FcmGuildChat.guildCommand("/guilds") == "");
        check("bare guild prose stays chat", FcmGuildChat.guildCommand("guild run tonight") == "");
        check("null guild command", FcmGuildChat.guildCommand(null) == "");
        check("verb lower-cased", FcmGuildChat.guildVerb("/guild APPLY VT hi") == "apply");
        check("help forms", FcmGuildChat.isHelp("/guild") && FcmGuildChat.isHelp("/guild help") && !FcmGuildChat.isHelp("/guild roster"));
        var roster = FcmGuildChat.viewRequest("/guild members");
        check("members opens ROSTER", roster.view == FcmGuildChat.VIEW_ROSTER && roster.query == "");
        var find = FcmGuildChat.viewRequest("/guild find vault tec");
        check("find opens DIRECTORY with text", find.view == FcmGuildChat.VIEW_DIRECTORY && find.query == "vault tec");
        var viewed = FcmGuildChat.viewRequest("/guild view settings ignored");
        check("view settings ignores text", viewed.view == FcmGuildChat.VIEW_SETTINGS && viewed.query == "");
        check("an action is not a view", FcmGuildChat.viewRequest("/guild join VT").view == -1);
        check("view command", FcmGuildChat.viewCommand(FcmGuildChat.VIEW_ROSTER, "x") == "/guild view roster");
        check("directory command keeps text", FcmGuildChat.viewCommand(FcmGuildChat.VIEW_DIRECTORY, " raid ") == "/guild view directory raid");

        // View events
        var body = 'FCMGUILDVIEW/1;{"v":"roster","s":"ab12cd34","i":0,"n":2,"r":[["h","MEMBERS 2/50 - 1 ONLINE"],["o","* Ada (you) - Guild Master"],["zz","odd kind"],[1,"bad"],"bad"]}';
        var part = FcmGuildChat.parseViewPart(body);
        check("view part parsed", part != null && part.view == FcmGuildChat.VIEW_ROSTER && part.snapshot == "ab12cd34"
            && part.index == 0 && part.count == 2);
        check("bad rows dropped, unknown kind becomes text", part != null && part.rows.length == 3 && part.rows[2].kind == "t");
        check("not a view event", FcmGuildChat.parseViewPart("hello") == null && !FcmGuildChat.isViewEvent(null));
        check("unknown view rejected", FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"chat","s":"a","i":0,"n":1,"r":[]}') == null);
        check("index out of range rejected", FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"a","i":2,"n":2,"r":[]}') == null);
        check("fractional index rejected", FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"a","i":0.5,"n":2,"r":[]}') == null);
        check("too many parts rejected", FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"a","i":0,"n":9,"r":[]}') == null);
        check("malformed json rejected", FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster"') == null);
        var longRow = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"settings","s":"a","i":0,"n":1,"r":[["t","' + StringTools.lpad("", "x", 300) + '"]]}');
        check("long row clipped", longRow != null && longRow.rows[0].text.length == FcmGuildChat.MAX_ROW_LENGTH);

        var assembler = new FcmGuildViewAssembler();
        var second = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"ab12cd34","i":1,"n":2,"r":[["d","Bob - Officer"]]}');
        check("second part alone is incomplete", assembler.accept(second) == null);
        var whole = assembler.accept(part);
        check("parts reassemble in order", whole != null && whole.length == 4 && whole[0].kind == "h" && whole[3].text == "Bob - Officer");
        var stale = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"old","i":0,"n":2,"r":[["t","stale"]]}');
        check("unfinished snapshot waits", assembler.accept(stale) == null);
        var fresh = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"new","i":0,"n":1,"r":[["t","fresh"]]}');
        var freshRows = assembler.accept(fresh);
        check("a newer snapshot replaces an unfinished one", freshRows != null && freshRows.length == 1 && freshRows[0].text == "fresh");
        check("duplicate part does not complete twice", assembler.accept(stale) == null && assembler.accept(stale) == null);
        var mixed = new FcmGuildViewAssembler();
        var rosterA = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"r1","i":0,"n":2,"r":[["t","r-a"]]}');
        var rosterB = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"r1","i":1,"n":2,"r":[["t","r-b"]]}');
        var settingsA = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"settings","s":"s1","i":0,"n":2,"r":[["t","s-a"]]}');
        var settingsB = FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"settings","s":"s1","i":1,"n":2,"r":[["t","s-b"]]}');
        check("interleaved views: first parts wait", mixed.accept(rosterA) == null && mixed.accept(settingsA) == null);
        var rosterDone = mixed.accept(rosterB);
        var settingsDone = mixed.accept(settingsB);
        check("interleaved views both complete", rosterDone != null && rosterDone.length == 2 && rosterDone[1].text == "r-b"
            && settingsDone != null && settingsDone.length == 2 && settingsDone[0].text == "s-a");
        var snap = function(id:String, i:Int, text:String)
            return FcmGuildChat.parseViewPart('FCMGUILDVIEW/1;{"v":"roster","s":"' + id + '","i":' + i + ',"n":2,"r":[["t","' + text + '"]]}');
        var same = new FcmGuildViewAssembler();
        check("two snapshots of one view: first parts wait", same.accept(snap("o", 0, "old-a")) == null && same.accept(snap("n", 0, "new-a")) == null);
        var oldDone = same.accept(snap("o", 1, "old-b"));
        var newDone = same.accept(snap("n", 1, "new-b"));
        check("interleaved snapshots of one view both complete, older first", oldDone != null && oldDone[1].text == "old-b"
            && newDone != null && newDone[0].text == "new-a" && newDone[1].text == "new-b");
        var newerFirst = new FcmGuildViewAssembler();
        newerFirst.accept(snap("o", 0, "old-a"));
        newerFirst.accept(snap("n", 0, "new-a"));
        check("newer snapshot completes", newerFirst.accept(snap("n", 1, "new-b")) != null);
        check("an older snapshot finishing later never replaces a newer one", newerFirst.accept(snap("o", 1, "old-b")) == null);
        var crowded = new FcmGuildViewAssembler();
        for (k in 0...(FcmGuildViewAssembler.MAX_PENDING_PER_VIEW + 1)) crowded.accept(snap("c" + k, 0, "x"));
        check("the oldest unfinished snapshot is dropped past the cap", crowded.accept(snap("c0", 1, "x")) == null
            && crowded.accept(snap("c1", 1, "x")) != null);
        check("refresh sends at once past the throttle", FcmGuildChat.refreshDelay(10000, 5000) == 0);
        check("refresh inside the throttle waits out the rest", FcmGuildChat.refreshDelay(6000, 5000) == 2000);
        check("a row proves membership before the first marker",
            FcmGuildChat.stateAfterRow(FcmGuildChat.STATE_UNKNOWN) == FcmGuildChat.STATE_MEMBER);
        check("a late row never overrides a not-a-member marker",
            FcmGuildChat.stateAfterRow(FcmGuildChat.STATE_NONE) == FcmGuildChat.STATE_NONE);
        check("help guide has every command group", FcmGuildChat.helpRows().length > 10
            && FcmGuildChat.helpRows()[0].text == "GUILD COMMANDS");
        var widest = 0;
        for (row in FcmGuildChat.helpRows(true)) if (row.text.length > widest) widest = row.text.length;
        check("no help line is long enough to wrap", widest <= FcmGuildChat.HELP_LINE_MAX);
        var helpText = function(rows:Array<GuildViewRow>) return [for (row in rows) row.text].join("\n");
        check("moderator section only for staff", helpText(FcmGuildChat.helpRows(false)).indexOf("MODERATORS") < 0
            && helpText(FcmGuildChat.helpRows(true)).indexOf("/guild mute | unmute <TAG>") >= 0);

        var observed = "FCMHUD/1;m=gm-9;gm=obs;gn=Bob;gt=VT";
        check("observed row recognised", FcmGuildChat.isObservedMessage(observed));
        check("observed row is not the player's guild chat", !FcmGuildChat.isGuildMessage(observed));
        check("observed label read", FcmGuildChat.observedLabel(observed) == "VT");
        check("observed label falls back", FcmGuildChat.observedLabel("FCMHUD/1;m=gm-9;gm=obs;gn=Bob") == "GUILD");
        check("observed row needs a message id", !FcmGuildChat.isObservedMessage("FCMHUD/1;gm=obs;gn=Bob;gt=VT"));
        check("observed rows show in General only", FcmCommand.channelVisible("global", FcmGuildChat.OBSERVED_SLUG)
            && !FcmCommand.channelVisible("guild", FcmGuildChat.OBSERVED_SLUG)
            && !FcmCommand.channelVisible("trade", FcmGuildChat.OBSERVED_SLUG));
        check("observed rows labelled Guild", FcmConfig.chanLabel(FcmGuildChat.OBSERVED_SLUG) == "Guild");

        if (failures > 0) {
            Sys.println(failures + " failure(s)");
            Sys.exit(1);
        }
        Sys.println("all FcmGuildChat tests passed");
    }
}
