import FcmGuildChat;

/** Reassembles a view sent in several parts; a newer snapshot replaces an unfinished one. */
class FcmGuildViewAssembler {
    var snapshot:String = "";
    var view:Int = -1;
    var parts:Array<Array<GuildViewRow>> = [];
    var received:Int = 0;

    public function new() {}

    /** The complete rows once every part of the snapshot has arrived, otherwise null. */
    public function accept(part:GuildViewPart):Array<GuildViewRow> {
        if (part == null) return null;
        if (part.snapshot != snapshot || part.view != view || parts.length != part.count) {
            snapshot = part.snapshot;
            view = part.view;
            parts = [for (_ in 0...part.count) null];
            received = 0;
        }
        if (parts[part.index] == null) received++;
        parts[part.index] = part.rows;
        if (received < parts.length) return null;
        var rows:Array<GuildViewRow> = [];
        for (chunk in parts) for (row in chunk) rows.push(row);
        snapshot = "";
        view = -1;
        parts = [];
        received = 0;
        return rows;
    }
}
