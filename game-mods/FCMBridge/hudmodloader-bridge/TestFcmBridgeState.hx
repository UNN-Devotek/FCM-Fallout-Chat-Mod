class TestFcmBridgeState {
    static var checks = 0;
    static function check(value:Bool, label:String):Void { checks++; if (!value) throw label; }
    static function ready(data:Dynamic):Dynamic { return {isTest:false, dataReady:true, data:data}; }
    static var readers:Array<{state:FcmBridgeState, reader:FcmHudRosterReader}> = [];
    static function menu(state:FcmBridgeState, provider:Dynamic):Void {
        state.menu(FcmHudRosterReader.menu(provider));
    }
    static function observe(state:FcmBridgeState, key:String, provider:Dynamic, local:String, at:Float, pushed:Bool = false):Void {
        var reader = null;
        for (entry in readers) if (entry.state == state) reader = entry.reader;
        if (reader == null) { reader = new FcmHudRosterReader(); readers.push({state:state, reader:reader}); }
        if (state.rosterGate() != "") state.observe(new FcmHudRosterReader.FcmRosterObservation(key, at, state.rosterGate()));
        else state.observe(reader.provider(key, provider, local, at, pushed));
    }
    static function main():Void {
        var aliases = new FcmBridgeState(function() return "alias-world");
        menu(aliases, ready({menuStackA:[]}));
        observe(aliases, "PlayerListData", ready([
            {isLocalPlayer:true,displayName:"CharacterLabel"}, {displayName:"PrivatePeer"}
        ]), "AccountLabel", 1000, true);
        aliases.settle(1000);
        check(aliases.rosterSelfName(1000, "AccountLabel") == "CharacterLabel", "selected self row supplies the bridge label");
        check(aliases.rosterAliases(1000, "CharacterLabel", "AccountLabel").join("|") == "accountlabel",
            "only observed self/account names become aliases, never peer rows");
        check(aliases.rosterSource(1000) == "PlayerListData", "export diagnostic identifies the selected roster source");
        observe(aliases, "PlayerListData", ready([]), "AccountLabel", 2000, true);
        check(aliases.rosterAliases(2000, "AccountLabel", "AccountLabel").join("|") == "characterlabel",
            "an empty UI snapshot does not immediately discard a still-fresh self label");
        observe(aliases, "PlayerListData", ready([]), "AccountLabel", 30000);
        check(aliases.rosterAliases(31000, "AccountLabel", "AccountLabel").length == 0,
            "cached polling and empty pushes never renew retained self-label evidence");
        aliases.reset();
        check(aliases.rosterAliases(1001, "AccountLabel", "AccountLabel").length == 0,
            "a generation boundary blocks cached self aliases");
        check(FcmBridgeRead.retryDelay(1) == 2000 && FcmBridgeRead.retryDelay(2) == 4000
            && FcmBridgeRead.retryDelay(5) == 30000 && FcmBridgeRead.retryDelay(99) == 30000,
            "repeated source exceptions back off within a fixed ceiling");
        var diagnosticState = new FcmBridgeState(function() return "diagnostic-private-nonce");
        check(diagnosticState.diagnostics(0).indexOf("Menu - not observed") >= 0,
            "diagnostics distinguish a menu that has not been observed");
        menu(diagnosticState, {dataReady:true, isTest:true, data:{menuStackA:[]}});
        check(diagnosticState.diagnostics(0).indexOf("Menu - test provider") >= 0,
            "diagnostics explain rejected test menu providers");
        menu(diagnosticState, {dataReady:false, data:{menuStackA:[]}});
        check(diagnosticState.diagnostics(0).indexOf("Menu - not ready") >= 0,
            "diagnostics explain unready menu providers");
        menu(diagnosticState, ready({}));
        check(diagnosticState.diagnostics(0).indexOf("Menu - missing list") >= 0,
            "diagnostics distinguish a missing menu list");
        menu(diagnosticState, ready({menuStackA:[{menuName:"LoadingMenu"}]}));
        observe(diagnosticState, "MapMenuData", ready({MarkerData:[]}), "PrivateName", 0);
        check(diagnosticState.diagnostics(0).indexOf("Menu - loading") >= 0
            && diagnosticState.diagnostics(0).indexOf("Map - world gate") >= 0,
            "diagnostics identify startup loading without changing readiness");
        menu(diagnosticState, ready({menuStackA:[]}));
        observe(diagnosticState, "MapMenuData", ready({MarkerData:{length:4096}}), "PrivateName", 0);
        check(diagnosticState.diagnostics(0).indexOf("Map - invalid list") >= 0,
            "diagnostics explain rejected roster shapes");
        observe(diagnosticState, "MapMenuData", ready({MarkerData:[{markerType:"PlayerRemote",text:"PrivatePeer"}]}), "PrivateName", 10);
        check(diagnosticState.diagnostics(10).indexOf("Map - accepted") >= 0
            && diagnosticState.diagnostics(10).indexOf("Roster - fresh") >= 0,
            "accepted observation diagnostics are accurate");
        check(diagnosticState.diagnostics(30010).indexOf("Roster - expired") >= 0,
            "diagnostics do not renew freshness");
        check(diagnosticState.diagnostics(10).join(" ").indexOf("Private") < 0
            && diagnosticState.diagnostics(10).join(" ").indexOf("diagnostic-private") < 0,
            "diagnostics never include private data or nonce");
        diagnosticState.readProblem("MapMenuData", true);
        diagnosticState.readProblem("PublicTeamsData");
        check(diagnosticState.diagnostics(10).indexOf("Map - expired push") >= 0
            && diagnosticState.diagnostics(10).indexOf("Public teams - read failed") >= 0,
            "diagnostics distinguish expired pushes from throwing reads");
        diagnosticState.readException("MapMenuData", new FcmBridgeRead(), {errorID:1014, message:"PrivatePeer payload"});
        check(diagnosticState.diagnostics(10).indexOf("Map - getter E1014") >= 0,
            "getter errors retain only phase and numeric error ID");
        var processing = new FcmBridgeRead();
        processing.step = "processor entry";
        diagnosticState.readException("PublicTeamsData", processing, {errorID:1034, message:"PrivatePeer"});
        check(diagnosticState.diagnostics(10).indexOf("Public teams - processor entry E1034") >= 0,
            "processor-entry errors cannot masquerade as failed getters");
        check(FcmBridgeRead.errorCode({errorID:-1}) == "error"
            && FcmBridgeRead.errorCode({errorID:1.5}) == "error"
            && FcmBridgeRead.errorCode({errorID:100000}) == "error"
            && FcmBridgeRead.errorCode({errorID:"PrivatePeer"}) == "error"
            && FcmBridgeRead.errorCode("PrivatePeer") == "error",
            "invalid error IDs and free-text exceptions are never displayed");
        for (message in ["Class haxe.iterators::ArrayIterator could not be found.",
                "Error #1014: Class haxe.iterators::ArrayIterator could not be found."]) {
            check(FcmBridgeRead.missingClass({errorID:1014, message:message}) == "haxe.iterators::ArrayIterator",
                "E1014 exposes only the missing qualified class identifier");
        }
        for (message in ["PrivatePeer payload", "Class Private Peer could not be found.",
                "Class https://private.example could not be found.",
                "Class Array could not be found.\nPrivatePeer stack", "Class Array;PrivatePeer could not be found.",
                "Class Array,PrivatePeer could not be found.", "Class <PrivatePeer> could not be found.",
                "Class 12345 could not be found.", "Class " + StringTools.lpad("A", "A", 81) + " could not be found."]) {
            check(FcmBridgeRead.missingClass({errorID:1014, message:message}) == "not reported",
                "noncanonical text, delimiters, and overlong identifiers are not rendered");
        }
        check(FcmBridgeRead.missingClass({errorID:1009, message:"Class Array could not be found."}) == ""
            && FcmBridgeRead.missingClass({errorID:1014, message:{name:"PrivatePeer"}}) == "not reported",
            "class parsing neither coerces objects nor interprets other error codes");
        diagnosticState.readException("MapMenuData", processing,
            {errorID:1014, message:"Class FcmRoster could not be found."});
        check(diagnosticState.missingClass == "FcmRoster", "latest class diagnostic is cached");
        diagnosticState.reset();
        check(diagnosticState.missingClass == "not reported", "reset clears a prior missing class diagnostic");
        var nonce = 0;
        var state = new FcmBridgeState(function() return "nonce-" + ++nonce);
        menu(state, {data:{menuStackA:[]}, isTest:true, dataReady:true});
        observe(state, "PlayerListData", ready([]), "Self", 0);
        check(!state.fresh(0), "test provider is not world evidence");
        menu(state, ready({menuStackA:[]}));
        observe(state, "PlayerListData", {data:[], dataReady:false}, "Self", 0);
        check(!state.fresh(0), "unready arrays cannot seed rooms");
        var data = [{displayName:"Other<title>"}, {displayName:"Self", isLocal:true}, {displayName:"Other<title>"}];
        observe(state, "PlayerListData", ready(data), "Self", 10);
        state.settle(10);
        check(state.fresh(10) && state.names(10).join("|") == "Other", "roster normalized and bounded to unique peers");
        check(state.rosterSelfName(10, "AccountSelf") == "Self",
            "same-source local roster name overrides account handle for grouping evidence");
        check(!state.session.accept("FCMCTL/1/SERVER-READY:stale|r:old", 10), "stale room confirmation rejected");
        check(state.session.accept("FCMCTL/1/SERVER-READY:nonce-1|r:one", 10), "matching room confirmation accepted");
        menu(state, ready({menuStackA:[{menuName:"LoadingMenu"}]}));
        check(state.inWorld && state.session.room == "r:one" && state.session.requestId == "nonce-1",
            "same-server loading must retain the confirmed room and nonce");
        menu(state, ready({menuStackA:[]}));
        observe(state, "TeamMarkers", ready({Markers:[{displayName:"Other"}]}), "Self", 11);
        observe(state, "TeamMarkers", ready({Markers:[{displayName:"DifferentNearbyPeer"}]}), "Self", 11);
        state.settle(11);
        check(state.session.requestId == "nonce-1", "nearby list changes cannot reset a stable primary roster");
        menu(state, ready({menuStackA:[{menuName:"MainMenu"}]}));
        check(!state.fresh(11) && state.session.room == "", "main menu invalidates room immediately");
        menu(state, ready({menuStackA:[]}));
        observe(state, "PlayerListData", ready(data), "Self", 12);
        check(!state.fresh(12), "cached old-world provider cannot re-seed a new world");
        observe(state, "PlayerListData", ready(data), "Self", 13, true);
        state.settle(13);
        check(state.fresh(13), "fresh provider push can confirm an unchanged roster");
        var previous = state.session.requestId;
        observe(state, "TeamMarkers", ready({Markers:[{displayName:"StalePeer"}]}), "Self", 14);
        observe(state, "PlayerListData", ready([{displayName:"NewPeer"}]), "Self", 15);
        state.settle(15);
        check(state.session.requestId != previous && state.names(15).join("|") == "NewPeer", "disjoint roster resets other providers");
        check(!state.fresh(30015), "observations expire at 30 seconds");
        var connectedNonce = state.session.requestId;
        state.reconnect();
        check(state.session.requestId != connectedNonce && state.names(16).join("|") == "NewPeer", "transport reconnect preserves current-world observations with a fresh nonce");
        menu(state, ready({menuStackA:[{menuName:"LoadingMenu"}]}));
        state.settle(17);
        check(state.holding(17), "loading pauses controls without retiring a fresh world");
        observe(state, "PlayerListData", ready([{displayName:"DuringLoading"}]), "Self", 30014, true);
        check(state.names(30014).join("|") == "NewPeer", "loading callbacks cannot refresh stale world evidence");
        state.settle(30015);
        check(!state.holding(30015) && !state.fresh(30015) && state.session.room == "", "long loading expires instead of renewing old world");

        var travel = new FcmBridgeState(function() return "travel-" + ++nonce);
        menu(travel, ready({menuStackA:[{menuName:"LoadingMenu"}]}));
        observe(travel, "PlayerListData", ready(data), "Self", 0);
        check(!travel.inWorld && !travel.fresh(0), "initial loading cannot invent an in-world session");
        menu(travel, ready({menuStackA:[]}));
        var map = {MarkerData:[{markerType:"PlayerRemote", text:"PeerA"}, {markerType:"PlayerRemote", text:"PeerB"}]};
        observe(travel, "MapMenuData", ready(map), "Self", 100);
        observe(travel, "PlayerListData", ready(data), "Self", 100);
        travel.settle(100);
        var travelNonce = travel.session.requestId;
        check(travel.names(100).join("|") == "PeerA|PeerB", "map takes precedence over other lists");
        travel.session.accept("FCMCTL/1/SERVER-READY:" + travelNonce + "|r:travel", 100);
        observe(travel, "MapMenuData", ready({MarkerData:[]}), "Self", 200);
        travel.settle(200);
        check(travel.holding(200) && travel.session.requestId == travelNonce, "empty primary holds nonce even with stale auxiliary names");
        observe(travel, "MapMenuData", ready(map), "Self", 500);
        travel.settle(500);
        check(!travel.holding(500) && travel.session.requestId == travelNonce && travel.session.room == "r:travel", "same roster after empty preserves confirmation");
        observe(travel, "MapMenuData", ready({MarkerData:[{markerType:"PlayerRemote", text:"PeerB"}, {markerType:"PlayerRemote", text:"PeerC"}]}), "Self", 600);
        travel.settle(600);
        check(travel.session.requestId == travelNonce, "overlapping roster churn is not a world hop");
        observe(travel, "MapMenuData", ready({MarkerData:[]}), "Self", 700);
        travel.settle(700);
        observe(travel, "MapMenuData", ready({MarkerData:[]}), "Self", 30699);
        travel.settle(30699);
        check(travel.holding(30699), "repeated empty remains bounded to original grace");
        observe(travel, "MapMenuData", ready({MarkerData:[]}), "Self", 30700);
        travel.settle(30700);
        check(!travel.holding(30700) && travel.session.requestId != travelNonce && travel.session.room == "", "empty grace expires at exactly 30 seconds and retires old nonce");
        check(!travel.fresh(30700), "unchanged empty getter wrappers cannot establish a fresh solo world after expiry");
        observe(travel, "MapMenuData", ready({MarkerData:[]}), "Self", 30701, true);
        travel.settle(30701);
        check(travel.fresh(30701) && travel.names(30701).length == 0,
            "fresh solo push does not revive old player-list names");
        var publicTravel = new FcmBridgeState(function() return "public-" + ++nonce);
        menu(publicTravel, ready({menuStackA:[]}));
        observe(publicTravel, "MapMenuData", ready(map), "Self", 100);
        observe(publicTravel, "PublicTeamsData", ready({publicTeams:[{members:[
            {playerName:"PeerA"}, {playerName:"PeerB"}]}]}), "Self", 100);
        publicTravel.settle(100);
        var publicNonce = publicTravel.session.requestId;
        publicTravel.session.accept("FCMCTL/1/SERVER-READY:" + publicNonce + "|r:public", 100);
        observe(publicTravel, "MapMenuData", ready({MarkerData:[]}), "Self", 200);
        publicTravel.settle(200);
        check(!publicTravel.holding(200) && publicTravel.names(200).join("|") == "PeerA|PeerB"
            && publicTravel.session.requestId == publicNonce, "empty map must not hold or reset populated public-team membership");
        var collector = new FcmHudRosterReader();
        var isolated = new FcmBridgeState(function() return "copied-session");
        menu(isolated, ready({menuStackA:[]}));
        var nativeRows = [{displayName:"CopiedPeer"}];
        var copied = collector.provider("PlayerListData", ready(nativeRows), "Self", 100);
        isolated.observe(copied);
        copied.names[0] = "MutatedObservation";
        nativeRows[0].displayName = "MutatedNative";
        check(isolated.names(100).join("|") == "CopiedPeer", "policy retains neither native data nor caller-owned arrays");
        isolated.observe(collector.provider("PartyMenuList", ready([]), "Self", 0));
        check(isolated.observedAt == 100, "an older auxiliary cache cannot age a newer observation backwards");
        var stableRows = [{displayName:"StablePeer"}];
        isolated.observe(collector.provider("PlayerListData", ready(stableRows), "Self", 200));
        isolated.observe(collector.provider("PlayerListData", ready(stableRows), "Self", 30200));
        check(!isolated.fresh(30200), "polling unchanged native cache cannot keep world fresh forever");
        isolated.observe(collector.provider("PlayerListData", ready(stableRows), "Self", 30201, true));
        check(isolated.fresh(30201), "fresh validated push can renew unchanged membership");
        continuation();
        Sys.println("PASS FcmBridgeState: " + checks + " checks");
    }
    /** Samples as the live bridge does: reread the list and settle every two seconds. */
    static function sample(state:FcmBridgeState, provider:Dynamic, from:Float, until:Float):Void {
        var at = from;
        while (at <= until) {
            // The bridge reads the menu and every list before each settle.
            menu(state, ready({menuStackA:[]}));
            observe(state, "MapMenuData", provider, "Self", at); state.settle(at); at += 2000;
        }
    }
    static function continuation():Void {
        var worlds = 0;
        var map = ready({MarkerData:[{markerType:"PlayerRemote", text:"QuietPeer"}]});
        var none = ready({MarkerData:[]});
        var quiet = new FcmBridgeState(function() return "quiet-" + ++worlds);
        menu(quiet, ready({menuStackA:[]}));
        sample(quiet, map, 0, 30000);
        check(!quiet.fresh(30000), "a list only ever read from the cache still expires at 30 seconds");
        sample(quiet, map, 32000, 34000);
        check(!quiet.fresh(34000), "an unchanged cache still cannot re-seed a world after expiry");
        observe(quiet, "MapMenuData", map, "Self", 36000, true);
        quiet.settle(36000);
        var world = quiet.session.requestId;
        sample(quiet, map, 38000, 158000);
        check(quiet.fresh(158000) && !quiet.holding(158000) && quiet.names(158000).join("|") == "QuietPeer"
            && quiet.session.requestId == world, "a published list continues through two quiet minutes in one world");
        var held = quiet.evidenceAt(158000);
        check(158000 - held < 14000 && quiet.rosterSource(158000) == "MapMenuData",
            "continued evidence stays close to the latest settled sample");
        menu(quiet, ready({menuStackA:[{menuName:"LoadingMenu"}]}));
        quiet.settle(160000);
        check(quiet.holding(160000) && quiet.session.requestId == world, "a short load still holds the pre-load roster");
        menu(quiet, ready({menuStackA:[]}));
        sample(quiet, map, 162000, held + 28000);
        check(quiet.fresh(held + 28000) && quiet.evidenceAt(held + 28000) == held,
            "a loading screen stops continuation and leaves only the remaining window");
        sample(quiet, map, held + 30000, held + 34000);
        check(!quiet.fresh(held + 34000) && quiet.session.requestId != world,
            "an unchanged cache is not continued after a loading screen");
        observe(quiet, "MapMenuData", map, "Self", held + 36000, true);
        quiet.settle(held + 36000);
        sample(quiet, map, held + 38000, held + 98000);
        var beforeGap = quiet.evidenceAt(held + 98000);
        check(quiet.fresh(held + 98000) && held + 98000 - beforeGap < 14000, "a publication after the load continues again");
        sample(quiet, map, held + 110000, beforeGap + 28000);
        check(quiet.fresh(beforeGap + 28000) && quiet.evidenceAt(beforeGap + 28000) == beforeGap,
            "a gap in settled samples stops continuation because it may hide a loading screen");
        sample(quiet, map, beforeGap + 30000, beforeGap + 32000);
        check(!quiet.fresh(beforeGap + 32000), "evidence left by a sample gap expires at its original deadline");

        var emptied = new FcmBridgeState(function() return "emptied-" + ++worlds);
        menu(emptied, ready({menuStackA:[]}));
        observe(emptied, "MapMenuData", map, "Self", 0);
        observe(emptied, "MapMenuData", map, "Self", 1000, true);
        sample(emptied, map, 2000, 20000);
        var populated = emptied.session.requestId;
        observe(emptied, "MapMenuData", none, "Self", 21000, true);
        sample(emptied, none, 22000, 50000);
        check(emptied.holding(50000) && emptied.session.requestId == populated && emptied.evidenceAt(50000) == 21000,
            "an emptied roster is held for its grace period, not continued");
        sample(emptied, none, 52000, 56000);
        check(!emptied.fresh(56000) && emptied.session.requestId != populated,
            "an emptied roster cannot become a solo world without a new publication");
        observe(emptied, "MapMenuData", none, "Self", 58000, true);
        emptied.settle(58000);
        var solo = emptied.session.requestId;
        sample(emptied, none, 60000, 180000);
        check(emptied.fresh(180000) && !emptied.holding(180000) && emptied.names(180000).length == 0
            && emptied.session.requestId == solo, "a published solo world stays fresh while the player remains in it");
        emptied.restart();
        for (entry in readers) if (entry.state == emptied) entry.reader.clear();
        sample(emptied, none, 182000, 210000);
        check(emptied.fresh(210000) && emptied.evidenceAt(210000) == 182000,
            "after the reader restarts a cached list is a first sighting again and is not continued");

        // A sample confirms a list only if the menu and that list were read cleanly.
        var inWorldMenu = ready({menuStackA:[]});
        var notReady:Dynamic = {isTest:false, dataReady:false, data:null};
        var unread = new FcmBridgeState(function() return "unread-" + ++worlds);
        menu(unread, inWorldMenu);
        observe(unread, "MapMenuData", map, "Self", 0); unread.settle(0);
        observe(unread, "MapMenuData", map, "Self", 2000, true);
        sample(unread, map, 2000, 40000);
        var confirmed = unread.evidenceAt(40000);
        check(unread.fresh(40000) && 40000 - confirmed < 14000, "clean samples continue a published list");
        var at = 42000.0;
        while (at <= confirmed + 28000) {
            menu(unread, inWorldMenu); observe(unread, "MapMenuData", notReady, "Self", at); unread.settle(at); at += 2000;
        }
        check(unread.fresh(confirmed + 28000) && unread.evidenceAt(confirmed + 28000) == confirmed,
            "a list whose provider is not ready is not continued");
        while (at <= confirmed + 34000) {
            menu(unread, inWorldMenu); observe(unread, "MapMenuData", notReady, "Self", at); unread.settle(at); at += 2000;
        }
        check(!unread.fresh(confirmed + 34000), "an unreadable list expires at the deadline of its last clean sample");

        var menuless = new FcmBridgeState(function() return "menuless-" + ++worlds);
        menu(menuless, inWorldMenu);
        observe(menuless, "MapMenuData", map, "Self", 0); menuless.settle(0);
        observe(menuless, "MapMenuData", map, "Self", 2000, true);
        menuless.settle(2000);
        at = 4000.0;
        while (at <= 30000) {
            menuless.readProblem("MenuStackData", true);
            observe(menuless, "MapMenuData", map, "Self", at); menuless.settle(at); at += 2000;
        }
        check(menuless.fresh(30000) && menuless.evidenceAt(30000) == 2000,
            "a list is not continued while the menu cannot be read, even if the list still reads cleanly");
        menuless.readProblem("MenuStackData", true);
        observe(menuless, "MapMenuData", map, "Self", 34000); menuless.settle(34000);
        check(!menuless.fresh(34000), "an unread menu lets the evidence expire instead of holding the old world");

        var skipped = new FcmBridgeState(function() return "skipped-" + ++worlds);
        menu(skipped, inWorldMenu);
        observe(skipped, "MapMenuData", map, "Self", 0); skipped.settle(0);
        observe(skipped, "MapMenuData", map, "Self", 2000, true);
        sample(skipped, map, 2000, 12000);
        menu(skipped, inWorldMenu); skipped.settle(14000);
        check(skipped.evidenceAt(14000) == 2000, "a sample that did not read the list does not continue it");
        observe(skipped, "MapMenuData", map, "Self", 16000); skipped.settle(16000);
        check(skipped.evidenceAt(16000) == 2000, "a sample that did not read the menu does not continue the list");
        menu(skipped, inWorldMenu); observe(skipped, "MapMenuData", map, "Self", 18000);
        skipped.readProblem("MapMenuData"); skipped.settle(18000);
        check(skipped.evidenceAt(18000) == 2000, "a failed read after a clean one is not a sample");
        menu(skipped, inWorldMenu); observe(skipped, "MapMenuData", map, "Self", 20000);
        observe(skipped, "MapMenuData", notReady, "Self", 20000); skipped.settle(20000);
        check(skipped.evidenceAt(20000) == 2000, "a provider that stops being ready after a clean read is not a sample");
        menu(skipped, inWorldMenu); observe(skipped, "MapMenuData", map, "Self", 22000);
        skipped.readProblem("MenuStackData", true); skipped.settle(22000);
        check(skipped.evidenceAt(22000) == 2000, "a failed menu read after a clean one is not a sample");
        sample(skipped, map, 24000, 60000);
        check(skipped.fresh(60000) && 60000 - skipped.evidenceAt(60000) < 14000,
            "failed reads skip those samples and continuation resumes with the next clean one");

        // Only the selected roster list is continued.
        var near = ready({Markers:[{name:"NearbyPeer"}]});
        var nearby = new FcmBridgeState(function() return "nearby-" + ++worlds);
        menu(nearby, inWorldMenu);
        observe(nearby, "MapMenuData", map, "Self", 0);
        observe(nearby, "TeamMarkers", near, "Self", 0); nearby.settle(0);
        observe(nearby, "TeamMarkers", near, "Self", 2000, true);
        at = 2000.0;
        while (at <= 28000) {
            menu(nearby, inWorldMenu); observe(nearby, "MapMenuData", map, "Self", at);
            observe(nearby, "TeamMarkers", near, "Self", at); nearby.settle(at); at += 2000;
        }
        check(nearby.fresh(28000) && nearby.rosterSource(28000) == "MapMenuData", "the cached map roster is selected");
        while (at <= 34000) {
            menu(nearby, inWorldMenu); observe(nearby, "MapMenuData", map, "Self", at);
            observe(nearby, "TeamMarkers", near, "Self", at); nearby.settle(at); at += 2000;
        }
        check(!nearby.fresh(34000), "a published nearby list cannot keep a world alive after its unpublished roster expires");

        var teams = ready({publicTeams:[{members:[{playerName:"QuietPeer"}, {playerName:"TeamPeer"}]}]});
        var unselected = new FcmBridgeState(function() return "unselected-" + ++worlds);
        menu(unselected, inWorldMenu);
        observe(unselected, "MapMenuData", map, "Self", 0);
        observe(unselected, "PublicTeamsData", teams, "Self", 0); unselected.settle(0);
        observe(unselected, "MapMenuData", map, "Self", 2000, true);
        observe(unselected, "PublicTeamsData", teams, "Self", 2000, true);
        at = 2000.0;
        while (at <= 60000) {
            menu(unselected, inWorldMenu); observe(unselected, "MapMenuData", map, "Self", at);
            observe(unselected, "PublicTeamsData", teams, "Self", at); unselected.settle(at); at += 2000;
        }
        check(unselected.fresh(60000) && unselected.rosterSource(60000) == "MapMenuData"
            && unselected.names(60000).join("|") == "QuietPeer", "the selected map roster is continued");
        observe(unselected, "MapMenuData", none, "Self", 61000, true);
        menu(unselected, inWorldMenu); observe(unselected, "PublicTeamsData", teams, "Self", 62000); unselected.settle(62000);
        check(unselected.holding(62000) && unselected.names(62000).length == 0,
            "an unselected list keeps its own age and cannot stand in for an emptied roster a minute later");
    }
}
