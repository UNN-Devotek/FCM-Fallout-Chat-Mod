import FcmGuildChat;

/** One snapshot of a view that has not finished arriving. */
private class PendingGuildView {
    public var snapshot:String;
    public var order:Int;
    public var parts:Array<Array<GuildViewRow>>;
    public var received:Int = 0;

    public function new(snapshot:String, order:Int, count:Int) {
        this.snapshot = snapshot;
        this.order = order;
        parts = [for (_ in 0...count) null];
    }
}

/**
 * Reassembles views sent in several parts. Each view and each snapshot is assembled on its own,
 * so parts of two views (ROSTER then SETTINGS paged quickly) or of two snapshots of the same
 * view (a refresh racing the player's own request) that arrive interleaved all complete. When a
 * snapshot completes, the snapshots of that view that started arriving earlier are dropped, so
 * an older copy can never replace a newer one.
 */
class FcmGuildViewAssembler {
    /** Unfinished snapshots kept per view; the oldest is dropped beyond this. */
    public static inline var MAX_PENDING_PER_VIEW:Int = 3;
    /** Retired snapshot ids remembered per view, so their late parts are ignored. */
    static inline var MAX_RETIRED_PER_VIEW:Int = 8;

    var pending:Map<Int, Array<PendingGuildView>> = new Map();
    var retired:Map<Int, Array<String>> = new Map();
    var nextOrder:Int = 0;

    public function new() {}

    /** The complete rows once every part of a snapshot has arrived, otherwise null. */
    public function accept(part:GuildViewPart):Array<GuildViewRow> {
        if (part == null) return null;
        var gone = retired.get(part.view);
        if (gone != null && gone.indexOf(part.snapshot) >= 0) return null;
        var entries = pending.get(part.view);
        if (entries == null) { entries = []; pending.set(part.view, entries); }
        var entry:PendingGuildView = null;
        for (candidate in entries) if (candidate.snapshot == part.snapshot) entry = candidate;
        if (entry != null && entry.parts.length != part.count) {
            removeEntry(entries, entry);
            entry = null;
        }
        if (entry == null) {
            entry = new PendingGuildView(part.snapshot, nextOrder++, part.count);
            entries.push(entry);
            while (entries.length > MAX_PENDING_PER_VIEW) retire(part.view, entries.shift().snapshot);
        }
        if (part.index < 0 || part.index >= entry.parts.length) return null;
        if (entry.parts[part.index] == null) entry.received++;
        entry.parts[part.index] = part.rows;
        if (entry.received < entry.parts.length) return null;
        removeEntry(entries, entry);
        retire(part.view, entry.snapshot);
        for (older in entries.copy()) {
            if (older.order < entry.order) {
                removeEntry(entries, older);
                retire(part.view, older.snapshot);
            }
        }
        var rows:Array<GuildViewRow> = [];
        for (chunk in entry.parts) for (row in chunk) rows.push(row);
        return rows;
    }

    /**
     * Array.remove compiles to Flash 19 removeAt at this SWF target, which Fallout's GFx lacks
     * (TypeError #1006 in game, so a multi-part view never completed). Splice instead.
     */
    static function removeEntry(entries:Array<PendingGuildView>, entry:PendingGuildView):Void {
        var index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
    }

    function retire(view:Int, snapshot:String):Void {
        var gone = retired.get(view);
        if (gone == null) { gone = []; retired.set(view, gone); }
        gone.push(snapshot);
        while (gone.length > MAX_RETIRED_PER_VIEW) gone.shift();
    }
}
