/**
 * Pure private-message (PM) helpers for the HUD widget.
 *
 * The relay delivers a PM as a private `system` event whose FCMHUD/1 carrier in
 * targetUserId holds the PM keys:
 *
 *   FCMHUD/1;m=<pm id>;pm=in|out;pn=<peer name>[;ph=1]
 *
 * `pm` is the direction from this player's side, `pn` the other player's chat
 * name and `ph=1` a backfilled history row. The relay adds `pmc=1` to the
 * HISTORY-DONE marker when it intercepts `/w` and `/re`; the widget sends PM
 * commands only after it has seen that marker. Keep this module free of Flash
 * imports so the CI interpreter tests can exercise it.
 */
class FcmPrivateMessage {
    public static inline var SLUG:String = "pm";
    public static inline var TAB_NAME:String = "PM";
    public static inline var MAX_PEER_LENGTH:Int = 64;
    public static inline var MAX_UNREAD:Int = 99;

    public static inline var TAB_SEND_HINT:String =
        "Text on the PM tab replies to your latest PM. Use /w <name> <message> to start one.";
    public static inline var NOT_READY_NOTICE:String =
        "Private messages are not available yet. Wait for chat to finish connecting.";

    /** "in", "out", or "" when the carrier is not a PM. */
    public static function direction(wire:String):String {
        var value = FcmConfig.hudTransportValue(wire, "pm");
        return value == "in" || value == "out" ? value : "";
    }

    /** True for a PM carrier: a direction plus a stable message id. */
    public static function isPrivateMessage(wire:String):Bool {
        return direction(wire).length > 0 && FcmConfig.hudTransportMessageId(wire).length > 0;
    }

    /** The other player's display name, trimmed, bounded and never empty. */
    public static function peer(wire:String):String {
        var name = StringTools.trim(FcmConfig.hudTransportValue(wire, "pn"));
        name = StringTools.replace(StringTools.replace(name, "\n", " "), "\r", " ");
        if (name.length > MAX_PEER_LENGTH) name = name.substr(0, MAX_PEER_LENGTH);
        return name.length > 0 ? name : "unknown";
    }

    /** Backfilled history rows never count as unread. */
    public static function isHistory(wire:String):Bool {
        return FcmConfig.hudTransportValue(wire, "ph") == "1";
    }

    /** The HISTORY-DONE marker of a relay that intercepts HUD PM commands. */
    public static function relaySupportsPrivateMessages(wire:String):Bool {
        return FcmConfig.hudTransportValue(wire, "pmc") == "1";
    }

    /**
     * Plain text typed on the PM tab (or after `/p`) replies to the latest PM conversation,
     * sent or received. The relay resolves the partner; "" for empty text.
     */
    public static function replyCommand(text:String):String {
        var body = text == null ? "" : StringTools.trim(text);
        return body.length > 0 ? "/re " + body : "";
    }

    /** Row user: incoming rows show the sender, outgoing rows "To <recipient>". */
    public static function rowUser(direction:String, peerName:String):String {
        return direction == "out" ? "To " + peerName : peerName;
    }

    /** One more unread PM only for a live incoming PM while the PM tab is not shown. */
    public static function nextUnread(current:Int, incoming:Bool, history:Bool, viewingPm:Bool):Int {
        if (!incoming || history || viewingPm) return current;
        return current >= MAX_UNREAD ? MAX_UNREAD : current + 1;
    }

    /** Tab label with the local unread count, e.g. "PM (3)". */
    public static function tabLabel(unread:Int):String {
        if (unread <= 0) return TAB_NAME;
        return TAB_NAME + " (" + (unread >= MAX_UNREAD ? "99+" : Std.string(unread)) + ")";
    }
}
