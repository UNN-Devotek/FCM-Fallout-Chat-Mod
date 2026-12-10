import FcmGuildChat;

/** One view's unfinished snapshot. */
private class PendingGuildView {
    public var snapshot:String;
    public var parts:Array<Array<GuildViewRow>>;
    public var received:Int = 0;

    public function new(snapshot:String, count:Int) {
        this.snapshot = snapshot;
        parts = [for (_ in 0...count) null];
    }
}

/**
 * Reassembles views sent in several parts. Each view is assembled on its own, so parts of
 * two views that arrive interleaved (the player paged ROSTER then SETTINGS quickly) both
 * complete. Within one view a newer snapshot replaces an unfinished one.
 */
class FcmGuildViewAssembler {
    var pending:Map<Int, PendingGuildView> = new Map();

    public function new() {}

    /** The complete rows once every part of the view's snapshot has arrived, otherwise null. */
    public function accept(part:GuildViewPart):Array<GuildViewRow> {
        if (part == null) return null;
        var entry = pending.get(part.view);
        if (entry == null || entry.snapshot != part.snapshot || entry.parts.length != part.count) {
            entry = new PendingGuildView(part.snapshot, part.count);
            pending.set(part.view, entry);
        }
        if (entry.parts[part.index] == null) entry.received++;
        entry.parts[part.index] = part.rows;
        if (entry.received < entry.parts.length) return null;
        pending.remove(part.view);
        var rows:Array<GuildViewRow> = [];
        for (chunk in entry.parts) for (row in chunk) rows.push(row);
        return rows;
    }
}
