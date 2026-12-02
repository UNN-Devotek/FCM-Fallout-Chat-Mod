class TestFcmFeedText {
    static function check(ok:Bool, label:String):Void { if (!ok) throw label; }
    static function main():Void {
        var row = FcmFeedText.compose("General", "[#12345678] ", "VIP", "A<&B", "hello\r\nsecond <font> line", 3, " [queued]");
        check(row.text.substring(0, row.channelEnd) == "[General] ", "channel range");
        check(row.text.substring(row.channelEnd, row.moderationEnd) == "[#12345678] ", "moderator range");
        check(row.text.substring(row.moderationEnd, row.tagEnd) == "[VIP] ", "tag range");
        check(row.nameStart - row.tagEnd == 3, "star slot");
        check(row.text.substring(row.nameStart, row.nameEnd) == "A<&B", "name range excludes punctuation and markup interpretation");
        check(row.text.substring(row.nameEnd, row.statusStart) == ": hello\nsecond <font> line", "body range retains standard color through newline");
        check(row.text.substr(row.statusStart) == " [queued]", "status range");
        var plain = FcmFeedText.compose("", "", "", "Name", "", 0, "");
        check(plain.nameStart == 0 && plain.nameEnd == 4 && plain.text == "Name: ", "no optional prefixes");
        var long = FcmFeedText.compose("Trading", "", "", "Long name", "verylongunbrokenmessage", 0, "");
        check(long.text.substr(long.nameEnd) == ": verylongunbrokenmessage", "reflow doesn't alter character ranges");
        var guild = FcmFeedText.compose("General", "", "VIP", "Name", "hi", 2, "", "ABC");
        check(guild.text.substring(guild.moderationEnd, guild.guildEnd) == "[ABC] ", "guild range precedes tag");
        check(guild.text.substring(guild.guildEnd, guild.tagEnd) == "[VIP] ", "supporter tag follows guild");
        check(guild.nameStart - guild.tagEnd == 2, "star slot stays between tag and name");
        var noGuild = FcmFeedText.compose("General", "[#12345678] ", "VIP", "A<&B", "hello\r\nsecond <font> line", 3, " [queued]", "");
        check(noGuild.text == row.text && noGuild.tagEnd == row.tagEnd && noGuild.nameStart == row.nameStart,
            "absent guild is byte-identical to the legacy row");
        check(noGuild.guildEnd == noGuild.moderationEnd && row.guildEnd == row.moderationEnd, "empty guild range");
        trace("FcmFeedText tests passed");
    }
}
