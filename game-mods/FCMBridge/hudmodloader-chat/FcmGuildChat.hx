/**
 * Pure guild-chat helpers for the HUD widget's GUILD main tab.
 *
 * The relay delivers a guild row as a private `system` event whose FCMHUD/1 carrier
 * in targetUserId holds the guild keys:
 *
 *   FCMHUD/1;m=<guild message id>;gm=in|out;gn=<sender name>[;gh=1]
 *
 * `gm` is the direction from this player's side, `gn` the sender's chat name and
 * `gh=1` a backfilled history row. Owners, admins and moderators also receive other
 * guilds' chat, which shows in General only (never on the GUILD tab, never unread):
 *
 *   FCMHUD/1;m=<guild message id>;gm=obs;gn=<sender name>;gt=<guild tag or name>
 *
 * A moderator hides one guild with `/guild mute <TAG>` (`unmute`, `muted`); the relay
 * keeps that list. A membership marker says which guild (if any)
 * the player belongs to:
 *
 *   FCMHUD/1;gs=1;gst=<tag>;gsn=<guild name>[;gp=<n>]     or     FCMHUD/1;gs=0[;gp=<n>]
 *
 * `gp` counts what waits for this player: applications for an Officer or the Guild Master,
 * invites for a player in no guild.
 *
 * Guild chat is sent as `/c <message>` on the General transport; the relay runs it
 * through the shared guild send path and answers privately on `g=`. The rest of the guild
 * system (directory, roster, settings and every membership action) is `/guild <verb> ...`
 * on the same transport. The relay answers a view with one or more private events whose
 * body is
 *
 *   FCMGUILDVIEW/1;{"v":"roster","s":"<snapshot>","i":0,"n":2,"r":[["h","MEMBERS 3/50"],...]}
 *
 * Row kinds: h header, t text, a accent, o online, d dim, w warning. Keep this module
 * free of Flash imports so the CI interpreter tests can exercise it.
 */
class FcmGuildChat {
    public static inline var SLUG:String = "guild";
    /** Record channel for another guild's chat seen by staff: General only. */
    public static inline var OBSERVED_SLUG:String = "guildobs";
    public static inline var MAX_LABEL_LENGTH:Int = 32;
    public static inline var TAB_NAME:String = "GUILD";
    public static inline var MAX_NAME_LENGTH:Int = 64;
    public static inline var MAX_TAG_LENGTH:Int = 8;
    public static inline var MAX_UNREAD:Int = 99;

    /** Membership as last reported by the relay. UNKNOWN until a marker arrives (older relays never send one). */
    public static inline var STATE_UNKNOWN:Int = -1;
    public static inline var STATE_NONE:Int = 0;
    public static inline var STATE_MEMBER:Int = 1;

    /**
     * Membership after a guild row arrives. The relay sends rows only to members, so a row
     * proves membership while no marker has arrived; once a marker has, only markers change it.
     */
    public static function stateAfterRow(current:Int):Int {
        return current == STATE_UNKNOWN ? STATE_MEMBER : current;
    }

    /** Minimum gap between view refreshes the player did not ask for. */
    public static inline var VIEW_REFRESH_GAP_MS:Float = 3000;

    /** How long a refresh must wait after the last view request (0 = send now). */
    public static function refreshDelay(now:Float, lastRequestAt:Float):Float {
        var wait = lastRequestAt + VIEW_REFRESH_GAP_MS - now;
        return wait > 0 ? wait : 0;
    }

    public static inline var NOT_MEMBER_NOTICE:String =
        "You are not in a guild. Open the GUILD tab's DIRECTORY to join or create one.";
    public static inline var NO_RELAY_SUPPORT:String =
        "The guild directory and roster are not available on this server yet. Use the FCM overlay.";

    /** GUILD sub-views. HELP is local and has no tab. */
    public static inline var VIEW_CHAT:Int = 0;
    public static inline var VIEW_ROSTER:Int = 1;
    public static inline var VIEW_SETTINGS:Int = 2;
    public static inline var VIEW_DIRECTORY:Int = 3;
    public static inline var VIEW_HELP:Int = 4;
    public static var VIEW_NAMES:Array<String> = ["CHAT", "ROSTER", "SETTINGS", "DIRECTORY", "HELP"];
    public static var VIEW_SLUGS:Array<String> = ["chat", "roster", "settings", "directory", "help"];

    public static inline var VIEW_EVENT:String = "FCMGUILDVIEW/1;";
    public static inline var MAX_VIEW_PARTS:Int = 5;
    public static inline var MAX_VIEW_ROWS:Int = 160;
    public static inline var MAX_ROW_LENGTH:Int = 110;
    public static inline var MAX_HEADER_NAME:Int = 20;

    /** "in", "out", or "" when the carrier is not a guild row. */
    public static function direction(wire:String):String {
        var value = FcmConfig.hudTransportValue(wire, "gm");
        return value == "in" || value == "out" ? value : "";
    }

    /** True for a guild-row carrier: a direction plus a stable message id. */
    public static function isGuildMessage(wire:String):Bool {
        return direction(wire).length > 0 && FcmConfig.hudTransportMessageId(wire).length > 0;
    }

    /** True for another guild's row delivered to staff (`gm=obs`). */
    public static function isObservedMessage(wire:String):Bool {
        return FcmConfig.hudTransportValue(wire, "gm") == "obs" && FcmConfig.hudTransportMessageId(wire).length > 0;
    }

    /** The observed guild's tag (or name when it has none), bounded and never empty. */
    public static function observedLabel(wire:String):String {
        return bounded(FcmConfig.hudTransportValue(wire, "gt"), MAX_LABEL_LENGTH, "GUILD");
    }

    /** The sender's display name, trimmed, bounded and never empty. */
    public static function sender(wire:String):String {
        return bounded(FcmConfig.hudTransportValue(wire, "gn"), MAX_NAME_LENGTH, "unknown");
    }

    /** Backfilled history rows never count as unread. */
    public static function isHistory(wire:String):Bool {
        return FcmConfig.hudTransportValue(wire, "gh") == "1";
    }

    /** True for the relay's membership marker. */
    public static function isState(wire:String):Bool {
        var value = FcmConfig.hudTransportValue(wire, "gs");
        return value == "0" || value == "1";
    }

    /** STATE_MEMBER, STATE_NONE, or STATE_UNKNOWN for a carrier that is not a marker. */
    public static function state(wire:String):Int {
        var value = FcmConfig.hudTransportValue(wire, "gs");
        return value == "1" ? STATE_MEMBER : (value == "0" ? STATE_NONE : STATE_UNKNOWN);
    }

    public static function stateTag(wire:String):String {
        return bounded(FcmConfig.hudTransportValue(wire, "gst"), MAX_TAG_LENGTH, "");
    }

    public static function stateName(wire:String):String {
        return bounded(FcmConfig.hudTransportValue(wire, "gsn"), MAX_NAME_LENGTH, "");
    }

    /**
     * Normalize an explicit guild command to `/c <message>`, or "" for anything else.
     * Only `/c` and `.c` count: bare `c hello` is ordinary chat ("c u later"), and a bare
     * `c` alone selects the GUILD tab through the channel shortcuts.
     */
    public static function command(raw:String):String {
        if (raw == null) return "";
        var text = StringTools.trim(raw);
        if (text.length < 3) return "";
        var lead = text.charAt(0);
        if ((lead != "/" && lead != ".") || text.charAt(1).toLowerCase() != "c" || !StringTools.isSpace(text, 2)) return "";
        var body = StringTools.trim(text.substr(2));
        return body.length > 0 ? "/c " + body : "";
    }

    /** One more unread guild row only for a live incoming row while the GUILD tab is not shown. */
    public static function nextUnread(current:Int, incoming:Bool, history:Bool, viewingGuild:Bool):Int {
        if (!incoming || history || viewingGuild) return current;
        return current >= MAX_UNREAD ? MAX_UNREAD : current + 1;
    }

    /** Main tab label with the local unread count, e.g. "GUILD (3)". */
    public static function tabLabel(unread:Int):String {
        if (unread <= 0) return TAB_NAME;
        return TAB_NAME + " (" + (unread >= MAX_UNREAD ? "99+" : Std.string(unread)) + ")";
    }

    /** The GUILD tab's context line: the player's guild, or why there is none. */
    public static function headerLabel(state:Int, tag:String, name:String):String {
        if (state == STATE_NONE) return "NOT IN A GUILD";
        if (state != STATE_MEMBER) return "GUILD CHAT";
        var label = name != null && name.length > 0 ? name : "YOUR GUILD";
        return tag != null && tag.length > 0 ? "[" + tag + "] " + label : label;
    }

    /** Items waiting for the player (gp), 0..MAX_UNREAD. */
    public static function pending(wire:String):Int {
        var value = Std.parseInt(FcmConfig.hudTransportValue(wire, "gp"));
        if (value == null || value <= 0) return 0;
        return value > MAX_UNREAD ? MAX_UNREAD : value;
    }

    /** The sub-views a player can open: all four for a member, DIRECTORY alone otherwise, CHAT for an older relay. */
    public static function views(state:Int):Array<Int> {
        if (state == STATE_MEMBER) return [VIEW_CHAT, VIEW_ROSTER, VIEW_SETTINGS, VIEW_DIRECTORY];
        if (state == STATE_NONE) return [VIEW_DIRECTORY];
        return [VIEW_CHAT];
    }

    /** What `c` opens: guild chat for a member, the directory for a player in no guild. */
    public static function defaultView(state:Int):Int {
        return state == STATE_NONE ? VIEW_DIRECTORY : VIEW_CHAT;
    }

    /** The relay can answer `/guild` once it has sent a membership marker. */
    public static function relaySupportsViews(state:Int):Bool {
        return state == STATE_MEMBER || state == STATE_NONE;
    }

    /** The pending count belongs on ROSTER for a member (applications) and DIRECTORY otherwise (invites). */
    public static function pendingView(state:Int):Int {
        return state == STATE_MEMBER ? VIEW_ROSTER : VIEW_DIRECTORY;
    }

    public static function viewTabLabel(view:Int, state:Int, pendingCount:Int):String {
        var name = view >= 0 && view < VIEW_NAMES.length ? VIEW_NAMES[view] : "";
        if (pendingCount > 0 && view == pendingView(state))
            return name + " (" + (pendingCount >= MAX_UNREAD ? "99+" : Std.string(pendingCount)) + ")";
        return name;
    }

    /** The guild label clipped for the sub-tab row so the view tabs stay visible. */
    public static function shortHeader(state:Int, tag:String, name:String):String {
        if (state == STATE_MEMBER && tag != null && tag.length > 0) return "[" + tag + "]";
        var label = headerLabel(state, tag, name);
        return label.length > MAX_HEADER_NAME ? label.substr(0, MAX_HEADER_NAME - 3) + "..." : label;
    }

    /**
     * Normalize `/guild ...` or `.guild ...` to `/guild <rest>`; "" for anything else.
     * Bare `guild` stays ordinary chat.
     */
    public static function guildCommand(raw:String):String {
        if (raw == null) return "";
        var text = StringTools.trim(raw);
        if (text.length < 6) return "";
        var lead = text.charAt(0);
        if ((lead != "/" && lead != ".") || text.substr(1, 5).toLowerCase() != "guild") return "";
        if (text.length > 6 && !StringTools.isSpace(text, 6)) return "";
        var rest = StringTools.trim(text.substr(6));
        return rest.length > 0 ? "/guild " + rest : "/guild";
    }

    /** The verb of a normalized `/guild` command, lower case ("" for bare `/guild`). */
    public static function guildVerb(command:String):String {
        var rest = StringTools.trim(command.substr(6));
        var space = firstSpace(rest);
        return (space < 0 ? rest : rest.substr(0, space)).toLowerCase();
    }

    /** True for `/guild`, `/guild help` and `/guild ?`: the local command guide. */
    public static function isHelp(command:String):Bool {
        var verb = guildVerb(command);
        return command.length > 0 && (verb == "" || verb == "help" || verb == "?");
    }

    /**
     * A view switch: `/guild roster|members|settings|info|directory|list|find|search [text]`
     * or `/guild view <name> [text]`. Returns {view:-1} for any other command. Only the
     * directory takes search text.
     */
    public static function viewRequest(command:String):{view:Int, query:String} {
        var none = {view: -1, query: ""};
        if (command == null || !StringTools.startsWith(command, "/guild")) return none;
        var rest = StringTools.trim(command.substr(6));
        var space = firstSpace(rest);
        var verb = (space < 0 ? rest : rest.substr(0, space)).toLowerCase();
        var tail = space < 0 ? "" : StringTools.trim(rest.substr(space + 1));
        if (verb == "view") {
            var inner = firstSpace(tail);
            verb = (inner < 0 ? tail : tail.substr(0, inner)).toLowerCase();
            tail = inner < 0 ? "" : StringTools.trim(tail.substr(inner + 1));
        }
        var view = switch (verb) {
            case "roster" | "members": VIEW_ROSTER;
            case "settings" | "info": VIEW_SETTINGS;
            case "directory" | "list" | "find" | "search": VIEW_DIRECTORY;
            default: -1;
        }
        if (view < 0) return none;
        return {view: view, query: view == VIEW_DIRECTORY ? tail.substr(0, 40) : ""};
    }

    /** The relay request for one view. */
    public static function viewCommand(view:Int, query:String):String {
        var slug = view >= 0 && view < VIEW_SLUGS.length ? VIEW_SLUGS[view] : "directory";
        var q = query == null ? "" : StringTools.trim(query);
        return "/guild view " + slug + (view == VIEW_DIRECTORY && q.length > 0 ? " " + q : "");
    }

    public static function isViewEvent(body:String):Bool {
        return body != null && StringTools.startsWith(body, VIEW_EVENT);
    }

    public static function viewIndex(slug:String):Int {
        var index = VIEW_SLUGS.indexOf(slug);
        return index == VIEW_ROSTER || index == VIEW_SETTINGS || index == VIEW_DIRECTORY ? index : -1;
    }

    /**
     * One part of a relay view, or null when malformed. Rows are bounded and their kinds
     * restricted, so a hostile payload can only produce plain text.
     */
    public static function parseViewPart(body:String):GuildViewPart {
        if (!isViewEvent(body) || body.length > 4096) return null;
        var data:Dynamic = FcmJson.parse(body.substr(VIEW_EVENT.length));
        if (data == null) return null;
        var view = viewIndex(Std.string(Reflect.field(data, "v")));
        var snapshot = Reflect.field(data, "s");
        var index = Reflect.field(data, "i");
        var count = Reflect.field(data, "n");
        var rawRows:Dynamic = Reflect.field(data, "r");
        var i = wholeNumber(index);
        var n = wholeNumber(count);
        if (view < 0 || !Std.isOfType(snapshot, String) || !Std.isOfType(rawRows, Array)) return null;
        if (n < 1 || n > MAX_VIEW_PARTS || i < 0 || i >= n) return null;
        var rows:Array<GuildViewRow> = [];
        var list:Array<Dynamic> = rawRows;
        for (item in list) {
            if (rows.length >= MAX_VIEW_ROWS) break;
            if (!Std.isOfType(item, Array)) continue;
            var pair:Array<Dynamic> = item;
            if (pair.length < 2 || !Std.isOfType(pair[0], String) || !Std.isOfType(pair[1], String)) continue;
            var kind:String = pair[0];
            if ("htaodw".indexOf(kind) < 0 || kind.length != 1) kind = "t";
            rows.push({kind: kind, text: bounded(pair[1], MAX_ROW_LENGTH, "")});
        }
        var snap:String = snapshot;
        return {view: view, snapshot: snap.substr(0, 32), index: i, count: n, rows: rows};
    }

    /** Longest help line; keeps every command on one line at the default HUD width. */
    public static inline var HELP_LINE_MAX:Int = 40;

    /**
     * The command guide shown by `/guild help`. One short line per command group so no
     * command wraps; the MODERATORS section is shown to staff only.
     */
    public static function helpRows(moderator:Bool = false):Array<GuildViewRow> {
        var rows:Array<GuildViewRow> = [];
        var add = function(kind:String, text:String) rows.push({kind: kind, text: text});
        add("h", "GUILD COMMANDS");
        add("t", "c - open GUILD");
        add("t", "/c <message> - guild chat");
        add("t", "/guild roster | settings");
        add("t", "/guild directory");
        add("t", "/guild find <text>");
        add("h", "JOINING");
        add("t", "/guild join <TAG>");
        add("t", "/guild apply <TAG> [message]");
        add("t", "/guild withdraw <TAG>");
        add("t", "/guild accept | decline <TAG>");
        add("t", "/guild create <TAG> <name>");
        add("h", "OFFICERS");
        add("t", "/guild invite | kick <name>");
        add("t", "/guild approve | deny <name>");
        add("t", "/guild promote | demote <name>");
        add("t", "/guild transfer <name>");
        add("h", "SETTINGS");
        add("t", "/guild motd | desc <text|clear>");
        add("t", "/guild rename <name>");
        add("t", "/guild tag <TAG>");
        add("t", "/guild recruit open|apply|invite");
        add("t", "/guild cap <n> | color <colour>");
        add("t", "/guild leave | disband | claim");
        add("d", "Add confirm to leave, disband or claim.");
        if (moderator) {
            add("h", "MODERATORS");
            add("t", "/guild mute | unmute <TAG>");
            add("t", "/guild muted - list muted guilds");
            add("d", "Muted guilds leave your General feed.");
        }
        add("d", "Up/Down scroll. Page Up/Down: next tab.");
        return rows;
    }

    /** A JSON number that is a small whole number, otherwise -1. */
    static function wholeNumber(value:Dynamic):Int {
        if (!Std.isOfType(value, Float) && !Std.isOfType(value, Int)) return -1;
        var number:Float = value;
        if (!(number >= 0 && number <= 1000) || Math.floor(number) != number) return -1;
        return Std.int(number);
    }

    static function firstSpace(text:String):Int {
        for (i in 0...text.length) if (StringTools.isSpace(text, i)) return i;
        return -1;
    }

    static function bounded(raw:String, max:Int, fallback:String):String {
        var value = StringTools.trim(raw == null ? "" : raw);
        value = StringTools.replace(StringTools.replace(value, "\n", " "), "\r", " ");
        if (value.length > max) value = value.substr(0, max);
        return value.length > 0 ? value : fallback;
    }
}

typedef GuildViewRow = {kind:String, text:String};
typedef GuildViewPart = {view:Int, snapshot:String, index:Int, count:Int, rows:Array<GuildViewRow>};
