import flash.external.ExternalInterface;
import flash.events.Event;
import flash.net.URLLoader;
import flash.net.URLRequest;
import flash.net.URLRequestMethod;

class MockXscal {
    public static var callCount(default, null):Int = 0;
    public static var pollCount(default, null):Int = 0;
    public static var historyDoneDeliveries(default, null):Int = 0;
    public static var serverControlCount(default, null):Int = 0;
    public static var leaveControlCount(default, null):Int = 0;
    public static var roomDiagnosticCount(default, null):Int = 0;
    public static var asyncCompletionDeliveries(default, null):Int = 0;
    public static var authReady:Bool = true;
    public static var authAdvertisesLayout:Bool = true;
    public static var layoutSendCount(default, null):Int = 0;
    public static var lastLayoutBody(default, null):String = "";
    public static var localLayoutLoadCount(default, null):Int = 0;
    public static var localLayoutSaveCount(default, null):Int = 0;
    public static var lastLocalLayoutDocument(default, null):String = "";
    static var localDocuments:Map<String, String> = new Map();
    public static var authPollCount(default, null):Int = 0;
    public static var connectCount(default, null):Int = 0;
    public static var ordinarySendCount(default, null):Int = 0;
    public static var lastChatBody(default, null):String = "";
    public static var giveawayMode:Bool = false;
    /** Simulated relay PM support: `/w` and `/re` answer privately and deliver PM events. */
    public static var pmMode:Bool = false;
    /** The relay's PM capability gate; PM events reach only widgets at or above it. */
    public static var pmGateVersion:String = "2.10.155";
    public static var lastClientVersion(default, null):String = "";
    public static var lastPmBody(default, null):String = "";
    public static var lastPmChannel(default, null):String = "";
    public static var pmCommandCount(default, null):Int = 0;
    public static var pmEventsDelivered(default, null):Int = 0;
    static var pmPartner:String = "";
    /** Simulated relay guild chat: `/c` answers privately and guild rows arrive as private events. */
    public static var guildMode:Bool = false;
    /** The relay's guild capability gate; guild events reach only widgets at or above it. */
    public static var guildGateVersion:String = "2.10.156";
    public static var lastGuildBody(default, null):String = "";
    public static var lastGuildChannel(default, null):String = "";
    public static var guildCommandCount(default, null):Int = 0;
    public static var guildEventsDelivered(default, null):Int = 0;
    /** Simulated relay guild system (`/guild ...`): membership, pending count and the commands seen. */
    public static var guildSystemMember:Bool = true;
    public static var guildSystemTag:String = "VT";
    public static var guildSystemName:String = "Vault Tec";
    public static var guildSystemPending:Int = 0;
    public static var guildSystemMotd:String = "Raid at 8";
    /** Applicants in arrival order; the first `guildSystemPending` not yet approved are listed. */
    static var GUILD_APPLICANT_POOL:Array<String> = ["Dee", "Eli", "Fay", "Gus", "Hal"];
    public static var guildSystemApproved:Array<String> = [];
    /** Staff identity (canMuteUser) and the guild tags this moderator muted on the relay. */
    public static var authCanModerate:Bool = false;
    public static var guildObserverMuted:Array<String> = [];
    public static var observedGuildDelivered(default, null):Int = 0;
    public static var lastGuildSystemBody(default, null):String = "";
    public static var guildSystemCommandCount(default, null):Int = 0;
    public static var guildViewRequestCount(default, null):Int = 0;
    public static var guildViewsDelivered(default, null):Int = 0;
    public static var eventMode:Bool = false;
    /** Ordinary sends containing this phrase get the relay's synchronous automod rejection. */
    public static var blockedPhrase:String = "";
    /** Relay link silently dead: sends get only the worker's local ACK, nothing comes back. */
    public static var silentRelay:Bool = false;
    /** Older relays/xScal builds do not advertise the retry-capable outbox. */
    public static var authCanRetry:Bool = true;
    public static var lastEventBody(default, null):String = "";
    public static var lastEventChannel(default, null):String = "";
    public static var lastGiveawayBody(default, null):String = "";
    public static var lastGiveawayChannel(default, null):String = "";
    public static var lastRosterBody(default, null):String = "";
    public static var lastRoomDiagnosticBody(default, null):String = "";
    public static var lastNameplateControl(default, null):String = "";
    public static var sessionInputEnabled:Bool = false;
    public static var sessionCaretEnabled:Bool = false;
    public static var hudReceipts:Bool = false;
    static var sessionCaretIndex:Dynamic = 0;
    static var sessionEncodedText:String = '""';
    public static var sessionInputBusy:Bool = false;
    public static var sessionEndResult:Dynamic = true;
    public static var sessionEndKeepsActive:Bool = false;
    public static var sessionBeginCount(default, null):Int = 0;
    public static var sessionBeginAttempts(default, null):Int = 0;
    public static var sessionEndCount(default, null):Int = 0;
    static var sessionId:Int = 0;
    static var sessionRevision:Int = 0;
    static var sessionText:String = "";
    static var sessionState:String = "active";
    static var pressed:Map<Int, Bool> = new Map();
    static var registered:Map<Int, Bool> = new Map();
    static var cursor:Int = 0;
    static var scenarioEvents:Array<Dynamic> = null;
    static var serverRooms:Map<String, String> = new Map();
    static var nextServerRoom:Int = 0;

    public static function resetEvents():Void {
        lastPmBody = ""; lastPmChannel = ""; pmCommandCount = 0; pmEventsDelivered = 0; pmPartner = "";
        lastGuildBody = ""; lastGuildChannel = ""; guildCommandCount = 0; guildEventsDelivered = 0;
        guildSystemMember = true; guildSystemTag = "VT"; guildSystemName = "Vault Tec"; guildSystemPending = 0;
        guildSystemMotd = "Raid at 8"; lastGuildSystemBody = ""; guildSystemCommandCount = 0;
        guildSystemApproved = []; authCanModerate = false; guildObserverMuted = []; observedGuildDelivered = 0;
        guildViewRequestCount = 0; guildViewsDelivered = 0;
        scenarioEvents = [];
        cursor = 0;
        pollCount = 0;
        callCount = 0;
        lastNameplateControl = "";
    }

    public static function resetLocalLayout():Void {
        localDocuments = new Map();
        localLayoutLoadCount = 0;
        localLayoutSaveCount = 0;
        lastLocalLayoutDocument = "";
    }

    public static function enqueueEvent(event:Dynamic):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        scenarioEvents.push(event);
    }

    /** Numeric dotted-version comparison, mirroring the relay's capability gate. */
    static function versionAtLeast(version:String, minimum:String):Bool {
        var a = version == null ? [] : version.split(".");
        var b = minimum.split(".");
        for (i in 0...Std.int(Math.max(a.length, b.length))) {
            var x = i < a.length ? Std.parseInt(a[i]) : 0;
            var y = i < b.length ? Std.parseInt(b[i]) : 0;
            if (x == null || y == null) return false;
            if (x != y) return x > y;
        }
        return true;
    }

    /** True when the connected widget passes the relay's PM capability gate. */
    public static function widgetReceivesPms():Bool {
        return versionAtLeast(lastClientVersion, pmGateVersion);
    }

    /** True when the connected widget passes the relay's guild capability gate. */
    public static function widgetReceivesGuild():Bool {
        return versionAtLeast(lastClientVersion, guildGateVersion);
    }

    /** One relay guild row as the real relay builds it (private system carrier). */
    /**
     * Supporter cosmetics the relay appends to a guild/PM carrier (same keys as public rows).
     * The simulated player has them, so their own guild rows carry them too.
     */
    public static inline var SUPPORTER_COSMETICS:String = ";n=%23ff8800;s=1;c=%2300ccff;t=VIP";

    static function guildEvent(id:Int, messageId:String, direction:String, sender:String, body:String,
            history:Bool, cosmetics:String = ""):Dynamic {
        return {kind:"chat.message", id:id, messageId:messageId, channel:"system",
            senderUserId:"system", senderDisplayName:"FCM", body:body,
            createdAt:FcmFeedPlan.utcTimestamp(Date.now()),
            targetUserId:"FCMHUD/1;m=" + StringTools.urlEncode(messageId) + ";gm=" + direction
                + ";gn=" + StringTools.urlEncode(sender) + (history ? ";gh=1" : "") + cosmetics};
    }

    /** The relay's membership marker; dropped for widgets below the guild gate. */
    public static function enqueueGuildState(member:Bool, tag:String = "", name:String = "", pending:Int = 0):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        if (!widgetReceivesGuild()) return;
        guildEventsDelivered++;
        guildSystemMember = member;
        if (member) { guildSystemTag = tag; guildSystemName = name; }
        guildSystemPending = pending;
        var id = scenarioEvents.length + 1;
        scenarioEvents.push({kind:"chat.message", id:id, messageId:"guild-state-" + id, channel:"system",
            senderUserId:"system", senderDisplayName:"FCM", body:"FCMCTL/1/GUILD-STATE",
            createdAt:FcmFeedPlan.utcTimestamp(Date.now()),
            targetUserId:(member
                ? "FCMHUD/1;gs=1;gst=" + StringTools.urlEncode(tag) + ";gsn=" + StringTools.urlEncode(name)
                : "FCMHUD/1;gs=0") + (pending > 0 ? ";gp=" + pending : "")});
    }

    static function jsonText(value:String):String {
        var out = new StringBuf();
        out.add('"');
        for (i in 0...value.length) {
            var c = value.charAt(i);
            if (c == '"' || c == "\\") out.add("\\" + c);
            else out.add(c);
        }
        out.add('"');
        return out.toString();
    }

    /** One relay guild view, split into `parts` events like the relay's size budget does. */
    public static function enqueueGuildView(view:String, rows:Array<Array<String>>, parts:Int = 1):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        if (!widgetReceivesGuild()) return;
        var snapshot = "sim" + (scenarioEvents.length + 1);
        var per = Std.int(Math.ceil(rows.length / parts));
        for (index in 0...parts) {
            var chunk = rows.slice(index * per, (index + 1) * per);
            var encoded = [for (row in chunk) "[" + jsonText(row[0]) + "," + jsonText(row[1]) + "]"];
            var body = "FCMGUILDVIEW/1;{\"v\":" + jsonText(view) + ",\"s\":" + jsonText(snapshot)
                + ",\"i\":" + index + ",\"n\":" + parts + ",\"r\":[" + encoded.join(",") + "]}";
            var id = scenarioEvents.length + 1;
            scenarioEvents.push({kind:"chat.message", id:id, messageId:"guild-view-" + id, channel:"system",
                senderUserId:"system", senderDisplayName:"FCM", body:body,
                createdAt:FcmFeedPlan.utcTimestamp(Date.now()), targetUserId:""});
        }
        guildViewsDelivered++;
    }

    /**
     * Two-part roster and settings views whose parts arrive interleaved, as when the relay
     * serves two quick view requests concurrently.
     */
    public static function enqueueInterleavedGuildViews(rosterText:String, settingsText:String):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        if (!widgetReceivesGuild()) return;
        // Two views, and an older and a newer snapshot of SETTINGS, with their parts mixed.
        var bodies = [
            ["roster", "il-r", "0", "MEMBERS"], ["settings", "il-old", "0", "SETTINGS"],
            ["settings", "il-s", "0", "SETTINGS"], ["roster", "il-r", "1", rosterText],
            ["settings", "il-old", "1", "stale settings row"], ["settings", "il-s", "1", settingsText],
        ];
        for (part in bodies) {
            var body = "FCMGUILDVIEW/1;{\"v\":" + jsonText(part[0]) + ",\"s\":" + jsonText(part[1])
                + ",\"i\":" + part[2] + ",\"n\":2,\"r\":[[\"t\"," + jsonText(part[3]) + "]]}";
            var id = scenarioEvents.length + 1;
            scenarioEvents.push({kind:"chat.message", id:id, messageId:"guild-view-" + id, channel:"system",
                senderUserId:"system", senderDisplayName:"FCM", body:body,
                createdAt:FcmFeedPlan.utcTimestamp(Date.now()), targetUserId:""});
        }
        guildViewsDelivered += 2;
    }

    static function enqueueGuildSystemView(view:String):Void {
        if (view == "roster") {
            var rows:Array<Array<String>> = [];
            var applicants = guildApplicants();
            if (applicants.length > 0) {
                rows.push(["h", "APPLICATIONS (" + applicants.length + ")"]);
                for (name in applicants) rows.push(["a", name + ": let me in"]);
                rows.push(["d", "/guild approve <name> | /guild deny <name>"]);
            }
            rows.push(["h", "MEMBERS 24/50 - 3 ONLINE"]);
            rows.push(["o", "* Simulator76 (you) - Guild Master"]);
            for (i in 0...23) rows.push([i < 2 ? "o" : "d", (i < 2 ? "* " : "  ") + "Member" + i + " - Member"]);
            rows.push(["d", "/guild invite <name> | /guild kick <name>"]);
            enqueueGuildView("roster", rows, 2);
        } else if (view == "settings") {
            enqueueGuildView("settings", [["h", "[" + guildSystemTag + "] " + guildSystemName],
                ["h", "MESSAGE OF THE DAY"], ["a", guildSystemMotd], ["h", "COMMANDS"], ["d", "/guild motd <text>"]]);
        } else {
            var rows:Array<Array<String>> = [];
            if (!guildSystemMember) {
                rows.push(["h", "INVITES (1)"]);
                rows.push(["a", "[EN] Enclave from Eve"]);
            }
            rows.push(["h", "GUILDS BY ACTIVITY"]);
            rows.push(["a", "[VT] Vault Tec  24/50  9 active  Apply" + (guildSystemMember ? "  YOUR GUILD" : "  APPLY")]);
            rows.push(["t", "[BOS] Brotherhood  4/50  2 active  Open" + (guildSystemMember ? "" : "  JOIN")]);
            enqueueGuildView("directory", rows);
        }
    }

    /** The applicants still waiting, named, so an approved player leaves the roster. */
    static function guildApplicants():Array<String> {
        var waiting = [for (name in GUILD_APPLICANT_POOL) if (guildSystemApproved.indexOf(name) < 0) name];
        return waiting.slice(0, guildSystemPending);
    }

    /** Another guild's row as the relay sends it to staff; dropped when muted or for non-staff. */
    public static function enqueueObservedGuild(messageId:String, from:String, tag:String, body:String):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        if (!widgetReceivesGuild() || !authCanModerate || guildObserverMuted.indexOf(tag) >= 0) return;
        observedGuildDelivered++;
        var id = scenarioEvents.length + 1;
        scenarioEvents.push({kind:"chat.message", id:id, messageId:messageId, channel:"system",
            senderUserId:"system", senderDisplayName:"FCM", body:body,
            createdAt:FcmFeedPlan.utcTimestamp(Date.now()),
            targetUserId:"FCMHUD/1;m=" + StringTools.urlEncode(messageId) + ";gm=obs;gn=" + StringTools.urlEncode(from)
                + ";gt=" + StringTools.urlEncode(tag)});
    }

    /** Mirror the relay's `/guild` handler: run the command, push views and the marker, answer on g=. */
    static function answerGuildSystem(body:String):String {
        lastGuildSystemBody = body;
        guildSystemCommandCount++;
        var rest = StringTools.trim(body.substr(6));
        var words = rest.split(" ");
        var verb = words[0].toLowerCase();
        if (verb == "view") {
            guildViewRequestCount++;
            enqueueGuildSystemView(words.length > 1 ? words[1] : "directory");
            return "";
        }
        if (verb == "join" && !guildSystemMember) {
            enqueueGuildState(true, "BOS", "Brotherhood", 0);
            enqueueGuildSystemView("directory");
            return "You joined [BOS] Brotherhood.";
        }
        if (verb == "leave" && guildSystemMember) {
            if (rest.toLowerCase() != "leave confirm") return "Type /guild leave confirm to leave " + guildSystemName + ".";
            guildSystemMember = false;
            enqueueGuildSystemView("directory");
            enqueueGuildState(false, "", "", 1);
            return "You left " + guildSystemName + ".";
        }
        if (verb == "motd" && guildSystemMember) {
            guildSystemMotd = StringTools.trim(rest.substr(4));
            enqueueGuildSystemView("settings");
            return "Message of the day saved.";
        }
        if (verb == "approve" && guildSystemMember && guildSystemPending > 0) {
            var applicants = guildApplicants();
            var wanted = words.length > 1 ? words[1].toLowerCase() : "";
            var name = applicants[0];
            for (candidate in applicants) if (candidate.toLowerCase() == wanted) name = candidate;
            guildSystemApproved.push(name);
            enqueueGuildState(true, guildSystemTag, guildSystemName, guildSystemPending - 1);
            enqueueGuildSystemView("roster");
            return name + " joined the guild.";
        }
        if (verb == "mute" || verb == "unmute" || verb == "muted") {
            if (!authCanModerate) return "Only moderators can mute guild chats.";
            if (verb == "muted") return guildObserverMuted.length == 0 ? "No guild chats are muted."
                : "Muted: " + [for (tag in guildObserverMuted) "[" + tag + "]"].join(", ");
            var tag = words.length > 1 ? words[1].toUpperCase() : "";
            if (tag.length == 0) return "Usage: /guild " + verb + " <TAG>";
            guildObserverMuted.remove(tag);
            if (verb == "mute") guildObserverMuted.push(tag);
            return "[" + tag + "] " + (verb == "mute" ? "is muted in your General feed." : "shows in your General feed again.");
        }
        return "Unknown guild command \"" + verb + "\". Guild commands: /guild help";
    }

    /** Deliver a guild row from another member; the relay gate drops it for older widgets. */
    public static function enqueueIncomingGuild(messageId:String, from:String, body:String,
            history:Bool = false, cosmetics:String = ""):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        if (!widgetReceivesGuild()) return;
        guildEventsDelivered++;
        scenarioEvents.push(guildEvent(scenarioEvents.length + 1, messageId, "in", from, body, history, cosmetics));
    }

    /** One relay PM event as the real relay builds it (private system carrier). */
    static function pmEvent(id:Int, messageId:String, direction:String, peer:String, body:String,
            history:Bool, cosmetics:String = ""):Dynamic {
        return {kind:"chat.message", id:id, messageId:messageId, channel:"system",
            senderUserId:"system", senderDisplayName:"FCM", body:body,
            createdAt:FcmFeedPlan.utcTimestamp(Date.now()),
            targetUserId:"FCMHUD/1;m=" + StringTools.urlEncode(messageId) + ";pm=" + direction
                + ";pn=" + StringTools.urlEncode(peer) + (history ? ";ph=1" : "") + cosmetics};
    }

    /** Deliver a PM from another player; the relay gate drops it for older widgets. */
    public static function enqueueIncomingPm(messageId:String, from:String, body:String,
            history:Bool = false, cosmetics:String = ""):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        pmPartner = from;
        if (!widgetReceivesPms()) return;
        pmEventsDelivered++;
        scenarioEvents.push(pmEvent(scenarioEvents.length + 1, messageId, "in", from, body, history, cosmetics));
    }

    public static function enqueueServerHistory(room:String):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        scenarioEvents.push({kind:"chat.message", id:scenarioEvents.length + 1,
            messageId:"server:" + room + ":fast-travel-fixture", channel:"server",
            senderUserId:"sim-peer", senderDisplayName:"HarnessPeer",
            body:"Retained through same-server fast travel", targetUserId:""});
    }

    public static function enqueueServerReady(requestId:String, room:String):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        scenarioEvents.push({kind:"chat.message", id:scenarioEvents.length + 1,
            messageId:"sim-retained-ready", channel:"system", senderUserId:"system", senderDisplayName:"FCM",
            body:"FCMCTL/1/SERVER-READY:" + requestId + "|" + room, targetUserId:""});
    }

    public static function enqueueRetainedHistory(marker:String, id:Int):Void {
        if (scenarioEvents == null) scenarioEvents = [];
        var messageId = "server:r:00000000-0000-4000-8000-000000000001:" + id;
        scenarioEvents.push({kind:"chat.message", id:scenarioEvents.length + 1,
            messageId:messageId, channel:"server", senderUserId:"sim-peer", senderDisplayName:"HarnessPeer",
            body:"Authorized retained history", targetUserId:"FCMHUD/1;m=" + StringTools.urlEncode(messageId)
                + (marker.length > 0 ? ";h=" + StringTools.urlEncode(marker) : "")});
    }

    public static function loadScenario(url:String):Void {
        var loader = new URLLoader();
        loader.addEventListener(Event.COMPLETE, function(_:Event):Void {
            try {
                var parsed:Dynamic = haxe.Json.parse(Std.string(loader.data));
                var incoming:Dynamic = Reflect.field(parsed, "events");
                if (Std.isOfType(incoming, Array)) {
                    scenarioEvents = cast incoming;
                    scenarioEvents.push({kind:"chat.message", id:scenarioEvents.length + 1,
                        messageId:"sim-history-done", channel:"system", senderUserId:"system",
                        senderDisplayName:"FCM", body:"FCMCTL/1/HISTORY-DONE", targetUserId:""});
                    cursor = 0;
                    pollCount = 0;
                    historyDoneDeliveries = 0;
                    SimLog.emit("HOSTED DEV snapshot loaded events=" + scenarioEvents.length);
                }
            } catch (_:Dynamic) {
                SimLog.emit("HOSTED DEV snapshot rejected");
            }
        });
        try loader.load(new URLRequest(url)) catch (_:Dynamic) {}
    }

    public static function root():Dynamic {
        var chat:Dynamic = {};
        Reflect.setField(chat, "getRuntimeInfo", function():String {
            return response({success:true, runtime:"xScal Chat", version:"sim-1", protocol:1,
                mode:"simulated", capabilities:["xscal-chat-interface"]});
        });
        Reflect.setField(chat, "connect", function(args:Dynamic):String {
            connectCount++;
            try {
                var parsed:Dynamic = Std.isOfType(args, String) ? haxe.Json.parse(args) : args;
                var version:Dynamic = parsed == null ? null : Reflect.field(parsed, "clientVersion");
                if (version != null) lastClientVersion = Std.string(version);
            } catch (_:Dynamic) {}
            SimLog.emit("CHAT connect accepted");
            if (!authReady) return response({success:true, status:"connecting", code:"connecting"});
            return response({success:true, status:"authenticated", code:"connected"});
        });
        Reflect.setField(chat, "getAuthState", function(_:Dynamic):String {
            authPollCount++;
            if (!authReady) return response({success:true, state:"connecting", status:"connecting"});
            var state:Dynamic = {success:true, state:"authenticated", status:"authenticated",
                userId:"sim-relay-user", linkedUserId:"sim-linked-user", canRetryHudSend:authCanRetry,
                canSendRoomDiagnostics:true};
            if (authAdvertisesLayout) Reflect.setField(state, "canSaveHudLayout", true);
            if (authCanModerate) Reflect.setField(state, "canMuteUser", true);
            return response(state);
        });
        Reflect.setField(chat, "getConnectionState", function():String {
            return response({success:true, state:"authenticated", status:"authenticated"});
        });
        Reflect.setField(chat, "pollEvents", function(args:Dynamic):String {
            callCount++;
            pollCount++;
            SimLog.emit("CHAT poll cursor=" + cursor);
            if (scenarioEvents == null) {
                scenarioEvents = [];
                for (index in 0...40) scenarioEvents.push({kind:"chat.message", id:index + 1,
                    messageId:"sim-history-" + index, channel:index % 2 == 0 ? "global" : "trade",
                    senderUserId:"sim-user-1", senderDisplayName:"VaultTester",
                    body:"Deterministic history row " + index, targetUserId:""});
                scenarioEvents.push({kind:"chat.message", id:41, messageId:"sim-history-done",
                    channel:"system", senderUserId:"system", senderDisplayName:"FCM",
                    body:"FCMCTL/1/HISTORY-DONE", targetUserId:""});
            }
            if (scenarioEvents != null) {
                var max:Int = args == null ? 16 : Std.int(Reflect.field(args, "max"));
                if (max < 1) max = 1;
                if (max > 16) max = 16;
                var start:Int = args == null ? cursor : Std.int(Reflect.field(args, "cursor"));
                if (start < 0 || start > scenarioEvents.length) start = cursor;
                var end:Int = Std.int(Math.min(scenarioEvents.length, start + max));
                var hosted = scenarioEvents.slice(start, end);
                for (event in hosted) {
                    if (Reflect.field(event, "body") == "FCMCTL/1/HISTORY-DONE") historyDoneDeliveries++;
                    var kind:String = Std.string(Reflect.field(event, "kind"));
                    if (kind == "chat.send.accepted" || kind == "chat.send.failed") {
                        asyncCompletionDeliveries++;
                        MockZfe.traceCompletion(kind);
                        SimLog.emit("ZFE completion delivered kind=" + kind);
                    }
                }
                cursor = end;
                return response({success:true, cursor:cursor, events:hosted});
            }
            return response({success:true, cursor:cursor, events:[]});
        });
        Reflect.setField(chat, "sendMessage", function(args:Dynamic):String {
            callCount++;
            var body:String = args == null ? "" : Std.string(Reflect.field(args, "body"));
            var channel:String = args == null ? "global" : Std.string(Reflect.field(args, "channel"));
            var messageId:String = "sim-send-" + callCount;
            SimLog.emit("CHAT send len=" + body.length);
            if (scenarioEvents == null) scenarioEvents = [];
            if (giveawayMode && StringTools.startsWith(body, "/giveaway")) {
                lastGiveawayBody = body;
                lastGiveawayChannel = channel;
                var feedback = StringTools.startsWith(body, "/giveaway join OWN123")
                    ? "You can't enter your own giveaway."
                    : StringTools.startsWith(body, "/giveaway join ABC234")
                        ? "You've entered giveaway [ABC234]! Total entries: 1."
                        : "Giveaway started";
                return response({success:true, messageId:messageId,
                    targetUserId:"FCMHUD/1;g=" + StringTools.urlEncode(feedback)});
            }
            if (guildMode && FcmGuildChat.guildCommand(body) == body && widgetReceivesGuild()) {
                var guildFeedback = answerGuildSystem(body);
                return response({success:true, messageId:messageId,
                    targetUserId:guildFeedback.length > 0
                        ? "FCMHUD/1;g=" + StringTools.urlEncode(guildFeedback) : "FCMHUD/1"});
            }
            if (guildMode && FcmGuildChat.command(body) == body) {
                // Mirror the relay: send through guild chat, deliver the outgoing row with the sender's
                // cosmetics and answer success with an empty carrier (no notice).
                lastGuildBody = body;
                lastGuildChannel = channel;
                guildCommandCount++;
                if (widgetReceivesGuild()) {
                    guildEventsDelivered++;
                    scenarioEvents.push(guildEvent(scenarioEvents.length + 1, "gm-" + messageId, "out",
                        "Simulator76", StringTools.trim(body.substr(2)), false, SUPPORTER_COSMETICS));
                }
                return response({success:true, messageId:"gm-" + messageId, targetUserId:"FCMHUD/1"});
            }
            if (pmMode && FcmCommand.privateMessageCommand(body) == body) {
                // Mirror the relay: resolve the name, deliver the outgoing row; only a refusal is
                // answered on g= (a sent PM's row is its confirmation).
                lastPmBody = body;
                lastPmChannel = channel;
                pmCommandCount++;
                var reply = StringTools.startsWith(body, "/re");
                var text = StringTools.trim(body.substr(reply ? 3 : 2));
                var peer = "";
                var feedback = "";
                if (reply) {
                    if (pmPartner.length == 0) feedback = "No one to reply to yet.";
                    else peer = pmPartner;
                } else {
                    var space = text.indexOf(" ");
                    var name = space > 0 ? text.substr(0, space) : "";
                    text = space > 0 ? StringTools.trim(text.substr(space + 1)) : "";
                    if (name.length == 0 || text.length == 0) feedback = "Usage: /w <name> <message>";
                    else if (name.toLowerCase() == "nobody76") feedback = "No FCM player named " + name + ".";
                    else peer = name;
                }
                if (peer.length > 0) {
                    pmPartner = peer;
                    if (widgetReceivesPms()) {
                        pmEventsDelivered++;
                        scenarioEvents.push(pmEvent(scenarioEvents.length + 1, "pm-" + messageId, "out",
                            peer, text, false));
                    }
                }
                return response({success:true, messageId:peer.length > 0 ? "pm-" + messageId : messageId,
                    targetUserId:feedback.length > 0 ? "FCMHUD/1;g=" + StringTools.urlEncode(feedback) : "FCMHUD/1"});
            }
            if (eventMode && FcmEventCommands.command(body).length > 0) {
                lastEventBody = body;
                lastEventChannel = channel;
                scenarioEvents.push({kind:"chat.message", id:scenarioEvents.length + 1,
                    messageId:messageId, channel:"events", senderUserId:"sim-linked-user",
                    senderDisplayName:"Simulator76", body:"Scorched Earth event on this server.",
                    targetUserId:""});
                return response({success:true, messageId:messageId,
                    targetUserId:"FCMHUD/1;g=Event%20announced%20in%20Events."});
            }
            if (channel == "server" && StringTools.startsWith(body, "FCMCTL/1/")) {
                if (StringTools.startsWith(body, FcmNameplates.CONTROL)) lastNameplateControl = body;
                if (StringTools.startsWith(body, "FCMCTL/1/LAYOUT/")) {
                    layoutSendCount++;
                    lastLayoutBody = body;
                    return response({success:true, messageId:messageId, targetUserId:""});
                }
                if (StringTools.startsWith(body, "FCMCTL/1/DIAG:")) {
                    roomDiagnosticCount++;
                    lastRoomDiagnosticBody = body;
                } else serverControlCount++;
                if (body == "FCMCTL/1/LEAVE") leaveControlCount++;
                if (StringTools.startsWith(body, "FCMCTL/1/ROSTER:") && !silentRelay) {
                    lastRosterBody = body;
                    var target:String = Std.string(Reflect.field(args, "targetUserId"));
                    var separator:Int = target.indexOf(";");
                    var requestId:String = separator >= 0 ? target.substr(separator + 1) : "";
                    if (!serverRooms.exists(requestId)) serverRooms.set(requestId, "r:sim-room-" + (++nextServerRoom));
                    var room:String = serverRooms.get(requestId);
                    var controlId:Int = scenarioEvents.length + 1;
                    scenarioEvents.push({kind:"chat.message", id:controlId,
                        messageId:"sim-server-ready-" + controlId, channel:"system",
                        senderUserId:"system", senderDisplayName:"FCM",
                        body:"FCMCTL/1/SERVER-READY:" + requestId + "|" + room, targetUserId:""});
                }
                return response({success:true, messageId:messageId, targetUserId:""});
            }
            if (blockedPhrase.length > 0 && body.indexOf(blockedPhrase) >= 0) {
                lastChatBody = body;
                return response({success:false, error:{code:"message_blocked",
                    message:"Message blocked by the chat filter"}});
            }
            ordinarySendCount++;
            lastChatBody = body;
            // The 2026-11-16 field log: a 49-byte local ACK with no message ID.
            if (silentRelay) return response({success:true, status:"queued"});
            var nextId:Int = scenarioEvents.length + 1;
            scenarioEvents.push({kind:"chat.message", id:nextId, messageId:messageId,
                channel:channel, senderUserId:"sim-linked-user", senderDisplayName:"Simulator76",
                body:body, targetUserId:""});
            if (hudReceipts) {
                var target = Std.string(Reflect.field(args, "targetUserId"));
                if (StringTools.startsWith(target, "FCMOUT/1;")) for (part in target.split(";")) {
                    if (!StringTools.startsWith(part, "i=")) continue;
                    // Match the real relay's durable private receipt so a caret
                    // test does not turn an unacknowledged send into a retry test.
                    var receipt = response({success:true,messageId:messageId,
                        targetUserId:"FCMHUD/1;q=" + part.substr(2) + ";m=" + StringTools.urlEncode(messageId)});
                    scenarioEvents.push({kind:"chat.message",id:scenarioEvents.length + 1,
                        messageId:"sim-ack-" + nextId,channel:"system",senderUserId:"system",
                        senderDisplayName:"FCM",body:"FCMACK/1;" + StringTools.urlEncode(receipt),targetUserId:""});
                    break;
                }
            }
            if (channel != "server") sendHostedDev(channel, body);
            return response({success:true, messageId:messageId, targetUserId:""});
        });
        Reflect.setField(chat, "reportMessage", function(_:Dynamic):String {
            callCount++;
            return response({success:true, reportId:"sim-report-" + callCount});
        });
        Reflect.setField(chat, "disconnect", function():String return response({success:true}));
        Reflect.setField(chat, "clearChatAuth", function():String return response({success:true}));

        var root:Dynamic = {chatInterface:chat, version:{runtime:"xScal",value:"0.2.20"}};
        Reflect.setField(root, "modStorage", {
            load:function(name:String):Dynamic {
                localLayoutLoadCount++;
                return localDocuments.exists(name) ? localDocuments.get(name) : false;
            },
            save:function(name:String, document:String):Bool {
                if (name != FcmXscalLayoutStorage.NAME) return false;
                try { haxe.Json.parse(document); } catch (_:Dynamic) { return false; }
                localLayoutSaveCount++;
                lastLocalLayoutDocument = document;
                localDocuments.set(name, document);
                return true;
            }
        });
        Reflect.setField(root, "call", function(name:String, value:Dynamic = null):Dynamic {
            callCount++;
            if (name == "GetXSRuntimeInfo") return response({runtime:"xScal", version:"sim-1", platform:"Simulator"});
            if (name == "log") { SimLog.emit(Std.string(value)); return true; }
            if (name == "Input.BeginInput") {
                sessionBeginAttempts++;
                if (!sessionInputEnabled) return false;
                if (sessionInputBusy || sessionId != 0)
                    return response({success:false,error:"input_unavailable"});
                sessionId = ++sessionBeginCount;
                sessionRevision = 0;
                sessionText = "";
                sessionCaretIndex = 0;
                sessionEncodedText = '""';
                sessionState = "active";
                return response({success:true,sessionId:sessionId,revision:0,text:"",state:"active"});
            }
            if (name == "Input.PollInput") {
                if (!sessionInputEnabled || sessionId == 0 || Std.int(value) != sessionId)
                    return response({success:false,error:"invalid_session"});
                var snapshot:Dynamic = {success:true,sessionId:sessionId,revision:sessionRevision,
                    text:sessionText,state:sessionState};
                if (sessionCaretEnabled && sessionCaretIndex != null)
                    Reflect.setField(snapshot, "caretIndex", sessionCaretIndex);
                if (sessionCaretEnabled) {
                    // Haxe's Flash JSON printer writes surrogate halves as
                    // separate UTF-8 sequences. Keep the supplied ASCII JSON
                    // string intact at this mock provider boundary.
                    Reflect.deleteField(snapshot, "text");
                    var header = response(snapshot);
                    return header.substr(0, header.length - 1) + ',"text":' + sessionEncodedText + '}';
                }
                return response(snapshot);
            }
            if (name == "Input.EndInput") {
                if (sessionId == 0 || Std.int(value) != sessionId) return false;
                sessionEndCount++;
                if (!sessionEndKeepsActive) sessionId = 0;
                return sessionEndResult;
            }
            if (name == "Input.RegisterKey") {
                var registerKey:Int = Std.int(value);
                registered.set(registerKey, true);
                return true;
            }
            if (name == "Input.UnregisterKey") {
                var unregisterKey:Int = Std.int(value);
                var existed:Bool = registered.exists(unregisterKey);
                registered.remove(unregisterKey);
                pressed.remove(unregisterKey);
                return existed;
            }
            if (name == "Input.ClearKeys") {
                registered = new Map();
                pressed = new Map();
                return true;
            }
            if (name == "Input.IsKeyPressed") {
                var key:Int = Std.int(value);
                return pressed.exists(key) && pressed.get(key) == true;
            }
            return false;
        });
        return root;
    }

    public static function setPressed(action:String, down:Bool):Void {
        var key = switch (action.toLowerCase()) {
            case "up": 0x26; case "down": 0x28; case "nextpage": 0x22;
            case "prevpage": 0x21; case "insert": 0x2D; case "delete": 0x2E;
            default: 0;
        };
        if (key > 0) pressed.set(key, down);
    }

    public static function setSessionInput(text:String, state:String):Void {
        sessionText = text;
        sessionState = state;
        sessionRevision++;
    }

    public static function setNativeInput(text:String, index:Dynamic, state:String, encodedText:String):Void {
        if (text != sessionText || state != sessionState) setSessionInput(text, state);
        sessionCaretIndex = index; // Cursor movement alone does not change the native text revision.
        sessionEncodedText = encodedText;
    }

    public static function setVirtualKey(key:Int, down:Bool):Void {
        if (key >= 1 && key <= 255) pressed.set(key, down);
    }

    public static function registeredKeys():String {
        var keys:Array<Int> = [];
        for (key in registered.keys()) keys.push(key);
        keys.sort(function(a:Int, b:Int):Int return a - b);
        return keys.join(",");
    }

    static function sendHostedDev(channel:String, body:String):Void {
        if (ExternalInterface.available) {
            try {
                ExternalInterface.call("fcmHostedDevSend", channel, body);
            } catch (_:Dynamic) {}
            return;
        }
        var request = new URLRequest("/__fcm/hosted-dev/send");
        request.method = URLRequestMethod.POST;
        request.contentType = "application/json";
        request.data = haxe.Json.stringify({channel:channel, body:body});
        var loader = new URLLoader();
        try loader.load(request) catch (_:Dynamic) {}
    }

    static function response(value:Dynamic):String return haxe.Json.stringify(value);
}

class SimLog {
    public static var count(default, null):Int = 0;
    public static var last(default, null):String = "";
    public static var recent:Array<String> = [];
    public static function emit(value:String):Void {
        count++;
        var clean = value == null ? "" : value.split("\n").join(" ");
        if (clean.length > 500) clean = clean.substr(0, 500);
        // Ruffle paints Haxe diagnostic output over the movie. Retain bounded
        // diagnostics in memory and forward them when ExternalInterface is
        // available, but never contaminate the HUD's rendered surface.
        last = clean;
        recent.push(clean);
        if (recent.length > 32) recent.shift();
        if (ExternalInterface.available) {
            try ExternalInterface.call("fcmSimLog", clean) catch (_:Dynamic) {}
        }
    }
}
