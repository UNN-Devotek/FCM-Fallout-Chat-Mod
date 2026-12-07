class TestFcmBridgeExport {
    static var count = 0;
    static function check(ok:Bool, label:String):Void { count++; if (!ok) throw label; }
    static function storageDiagnostics():Void {
        FcmBridgeStorage.discover({}, "dev");
        check(FcmBridgeStorage.diagnostic == "no callable API", "absent API is distinct from rejected probe");
        for (sample in [
            {answer:"private invalid response", expected:"BRG_OBJ parse error"},
            {answer:'{"success":false}', expected:"BRG_OBJ rejected"},
            {answer:'{"success":true}', expected:"BRG_OBJ capabilities invalid"},
            {answer:'{"success":true,"capabilities":[]}', expected:"BRG_OBJ storage absent"},
            {answer:'{"success":true,"capabilities":["zfe-storage-v1"]}', expected:"BRG_OBJ ready"}
        ]) {
            FcmBridgeStorage.discover({BRG_OBJ:{call:function(_:String, _:String):String return sample.answer}}, "dev");
            check(FcmBridgeStorage.diagnostic == sample.expected, "probe phase is privacy-safe and precise");
        }
        FcmBridgeStorage.discover({BRG_OBJ:{call:function(_:String, _:String):String {
            throw {errorID:1014, message:"private credential and roster"};
        }}}, "dev");
        check(FcmBridgeStorage.diagnostic == "BRG_OBJ call E1014", "native exception exposes numeric code only");
        FcmBridgeStorage.discover({}, "dev");
        check(FcmBridgeStorage.diagnostic == "no callable API", "next discovery clears stale diagnostics");
    }
    static function legacyDiscovery():Void {
        var writes = 0;
        var probes = 0;
        var raw = {call:function(verb:String, payload:String):String {
            if (verb == "getRuntimeInfo") { probes++; return '{"success":true,"capabilities":["zfe-storage-v1"]}'; }
            check(verb == "writeStorage", "legacy fallback never enters native chat/auth");
            var args:Dynamic = haxe.Json.parse(payload);
            check(args.vendor == "FCMServerBridge" && args.path == "dev-state.json" && args.text == "{}",
                "legacy fallback preserves scoped storage arguments");
            writes++; return '{"success":true,"status":"saved"}';
        }};
        var scopes:Array<Dynamic> = [{BRG_OBJ:raw}, {parent:{BRG_OBJ:raw}}, {root:{BRG_OBJ:raw}}];
        for (scope in scopes) {
            var api = FcmBridgeStorage.discover(scope, "dev");
            check(api != null && api.provider == "zfe" && api.route == "BRG_OBJ", "BRG_OBJ-only storage is discovered on scope/parent/root");
            check(api.save("{}"), "legacy capability-checked storage can write");
        }
        check(writes == 3 && probes == 3, "each legacy scope is probed before its write");
        for (answer in ['{"success":true,"capabilities":[]}', '{"success":false,"capabilities":["zfe-storage-v1"]}',
                '{"success":true,"capabilities":"zfe-storage-v1"}', 'not json']) {
            var rejected = {call:function(verb:String, _:String):String {
                check(verb == "getRuntimeInfo", "rejected legacy API only receives capability probe"); return answer;
            }};
            check(FcmBridgeStorage.discover({BRG_OBJ:rejected}, "dev") == null, "unsupported/malformed legacy storage rejected");
        }
        check(FcmBridgeStorage.discover({BRG_OBJ:{call:function(_:String, _:String):String { throw "probe failure"; }}}, "dev") == null,
            "throwing legacy capability probe fails closed");
        var legacyCalls = 0;
        var unused = {call:function(_:String, _:String):String { legacyCalls++; return ""; }};
        check(FcmBridgeStorage.discover({BRG_OBJ:unused, parent:{__ZFE:raw}}, "dev") != null && legacyCalls == 0,
            "modern API on parent wins before local legacy fallback");
        var preferred = FcmBridgeStorage.discover({__SFCodeObj:{version:{runtime:"xScal"},modStorage:{
            register:function(_:String):Bool return true, save:function(_:String):Bool return true
        }}}, "dev");
        check(preferred != null && preferred.provider == "xscal", "single xScal provider is accepted");
        var conflict = FcmBridgeStorage.discover({BRG_OBJ:raw,__SFCodeObj:{version:{runtime:"xScal"},modStorage:{
            register:function(_:String):Bool return true, save:function(_:String):Bool return true
        }}}, "dev");
        check(conflict == null && FcmBridgeStorage.diagnostic == "provider conflict",
            "simultaneous ZFE and xScal providers fail closed");

    }
    static function main():Void {
        TestFcmBridgeNativePrototype.run();
        var timing = new FcmBridgeTiming();
        timing.poll(12.9); timing.poll(4);
        timing.encode(3); timing.save(18);
        check(timing.label() == "-perf:p4/12:e3/3:s18/18", "timing label reports bounded last/peak milliseconds");
        timing.save(Math.POSITIVE_INFINITY);
        check(timing.label().indexOf("s0/18") >= 0, "invalid timing cannot leak arbitrary values");
        timing.save(20000);
        check(timing.label().indexOf("s9999/9999") >= 0 && timing.label().length < 59,
            "timing label is bounded within build field");
        boundedResponses();
        storageDiagnostics();
        legacyDiscovery();
        coalescedXscalWrites();
        publishedWorldFence();
        identityObservation();
        quietWorld();
        holdAfterUnwrittenObservation();
        var state = new FcmBridgeState(function() return "world-1");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
        observation.names = ["Peer"];
        observation.revision = 1;
        state.observe(observation); state.settle(1000);
        var exporter = new FcmBridgeExport("movie-1", "dev");
        #if bridge_perf
        exporter.timing = timing;
        #end
        var documents:Array<Dynamic> = [];
        var succeed = true;
        var save = function(text:String):Bool { documents.push(haxe.Json.parse(text)); return succeed; };
        check(exporter.update(1000, state, "Self", "xscal", save), "initial snapshot written");
        check(documents[0].state == "active" && documents[0].observationAgeMs == 0, "active evidence age");
        #if bridge_nameplate_probe
        check(documents[0].build == FcmBridgeExport.BUILD + "-np:start:none:r0:a0:j0",
            "nameplate diagnostic uses only fixed labels and counters");
        exporter.nameplateProbe = "surface:E1014:r0:a0:j0";
        #elseif bridge_perf
        check(StringTools.startsWith(documents[0].build, FcmBridgeExport.BUILD + "-c5-perf:p") && documents[0].build.length <= 64,
            "diagnostic export keeps the strict schema and bounded build label");
        #else
        check(documents[0].build == FcmBridgeExport.BUILD, "normal export retains its exact build marker");
        #end
        check(!exporter.update(1500, state, "Self", "xscal", save), "writes rate limited");
        check(!exporter.update(5999, state, "Self", "xscal", save), "no unnecessary write");
        check(exporter.update(6000, state, "Self", "xscal", save), "five second heartbeat");
        #if bridge_nameplate_probe
        check(documents[1].build == FcmBridgeExport.BUILD + "-np:surface:E1014:r0:a0:j0"
            && Reflect.fields(documents[1]).length == 14, "nameplate probe preserves the single schema-1 export");
        #end
        check(documents[1].sequence == 2 && documents[1].observationSequence == 2
            && documents[1].observationAgeMs == 5000, "heartbeat does not refresh observation");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}}));
        exporter.update(7000, state, "Self", "xscal", save);
        check(documents[2].state == "holding" && documents[2].worldGeneration == "world-1", "loading holds generation");
        exporter.update(31000, state, "Self", "xscal", save);
        check(documents[3].state == "inactive" && documents[3].names.length == 0, "expiry emits no roster");
        check(documents[3].ownName == "", "inactive export removes private evidence");
        succeed = false;
        check(exporter.update(36000, state, "Self", "xscal", save) && !exporter.lastSuccess, "failed save tracked");
        check(!exporter.update(36500, state, "Self", "xscal", save), "failed writes still rate limited");
        succeed = true;
        check(exporter.update(37000, state, "Self", "xscal", save) && exporter.lastSuccess, "retry recovers");
        for (doc in documents) for (key in Reflect.fields(doc))
            check(["token", "password", "code", "room", "accountId"].indexOf(key) < 0, "export is not authentication");
        var registered = "";
        var stored = "";
        var api = FcmBridgeStorage.xscal({version:{runtime:"xScal"}, modStorage:{
            register:function(name:String):Bool { registered = name; return true; },
            save:function(text:String):Bool { stored = text; return true; }
        }}, "dev");
        check(api != null && registered == "fcmserverbridge-dev" && api.save("{}") && stored == "{}", "xScal direct storage contract");
        var namedName = "";
        var namedDocument = "";
        var namedApi = FcmBridgeStorage.xscal({version:{runtime:"xScal",value:"0.2.17"}, modStorage:{
            load:function(_:String):Dynamic return false,
            save:function(name:String, text:String):Bool { namedName = name; namedDocument = text; return true; }
        }}, "prod");
        check(namedApi != null && namedApi.route == "namedModStorage"
            && namedApi.save("{\"ok\":true}") && namedName == "fcmserverbridge-prod"
            && namedDocument == "{\"ok\":true}",
            "xScal 0.2.17 named storage works without a registration function");
        var oldRegistered = 0;
        var oldApi = FcmBridgeStorage.xscal({version:{runtime:"xScal",value:"0.2.16"}, modStorage:{
            register:function(_:String):Bool { oldRegistered++; return true; },
            load:function():Dynamic return false,
            save:function(_:String):Bool return true
        }}, "prod");
        check(oldApi != null && oldApi.route == "modStorage" && oldRegistered == 1,
            "xScal 0.2.16 retains legacy registered storage behavior");
        check(FcmBridgeStorage.xscal({modStorage:{}}, "dev") == null, "unidentified API rejected");
        check(FcmBridgeStorage.xscal({version:{runtime:"xScal"},modStorage:{register:function(_:String):Bool return false,save:function(_:String):Bool return true}}, "dev") == null,
            "failed registration rejected");
        var result = true;
        var zfe = FcmBridgeStorage.zfe({call:function(verb:String, payload:String):String {
            if (verb == "getRuntimeInfo") return '{"success":true,"capabilities":["zfe-storage-v1"]}';
            var args:Dynamic = haxe.Json.parse(payload);
            check(verb == "writeStorage" && args.vendor == "FCMServerBridge" && args.path == "prod-state.json", "ZFE scoped path");
            return result ? '{"success":true,"status":"saved"}' : '{"success":false}';
        }}, "prod");
        check(zfe != null && zfe.save("{}"), "ZFE storage success validated");
        result = false;
        check(!zfe.save("{}"), "ZFE failure respected");
        check(!api.save(StringTools.lpad("", "x", 8193)), "oversized payload never crosses native boundary");
        check(FcmBridgeStorage.zfe({call:function(_:String, _:String):String return '{"success":true,"capabilities":[]}'}, "dev") == null, "missing capability rejected");
        var elapsed = 1010.0;
        var timed = new FcmBridgeExport("movie-2", "dev", function() return elapsed);
        var timedState = new FcmBridgeState(function() return "timed-world");
        timedState.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        timedState.observe(observation); timedState.settle(1000);
        timed.update(1000, timedState, "Self", "zfe", save);
        check(!timed.update(2000, timedState, "Other", "zfe", save), "serialization/native time cannot compress write interval");
        elapsed = 2010;
        check(timed.update(2010, timedState, "Other", "zfe", save), "write budget measured from completion");
        var pending = new FcmBridgeExport("movie-3", "dev");
        pending.update(1000, state, "Self", "zfe", save, true);
        var oldSequence:Int = documents[documents.length - 1].observationSequence;
        state.reset();
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        observation.at = 2000; observation.revision++;
        state.observe(observation); state.settle(2000);
        pending.update(2000, state, "Self", "zfe", save);
        check(documents[documents.length - 1].observationSequence > oldSequence, "first active export advances past initial inactive sequence");
        observation.names = ["UnsettledPeer"]; observation.at = 3000; observation.revision++;
        state.observe(observation);
        pending.heartbeat(7000, "zfe", save);
        check(documents[documents.length - 1].names[0] == "Peer", "heartbeat only exports last settled copied batch");
        var selected = new FcmBridgeState(function() return "world-map");
        selected.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        var map = new FcmHudRosterReader.FcmRosterObservation("MapMenuData", 1000, "");
        map.names = ["MapPeer"]; map.revision = 1; selected.observe(map); selected.settle(1000);
        var selectedExport = new FcmBridgeExport("movie-map", "dev");
        selectedExport.update(1000, selected, "Self", "zfe", save);
        var selectedSequence = documents[documents.length - 1].observationSequence;
        var auxiliary = new FcmHudRosterReader.FcmRosterObservation("TeamMarkers", 21000, "");
        auxiliary.names = []; auxiliary.revision = 1; selected.observe(auxiliary); selected.settle(21000);
        selectedExport.update(21000, selected, "Self", "zfe", save);
        var selectedDocument = documents[documents.length - 1];
        check(selectedDocument.names[0] == "MapPeer" && selectedDocument.observationAgeMs == 20000,
            "fresh auxiliary data cannot renew selected older map evidence");
        check(selectedDocument.observationSequence == selectedSequence, "auxiliary heartbeat is not fresh primary observation");
        selected.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}}));
        selectedExport.update(31000, selected, "Self", "zfe", save);
        check(documents[documents.length - 1].state == "inactive", "loading cannot preserve map beyond actual observation expiry");
        Sys.println("PASS FcmBridgeExport: " + count + " checks");
    }
    static function inWorld(name:String):FcmBridgeState {
        var state = new FcmBridgeState(function() return name);
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        return state;
    }
    /** The game publishes once, then nothing changes for two minutes. */
    static function quietWorld():Void {
        for (provider in ["xscal", "zfe"]) {
            var state = inWorld("world-quiet");
            var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
            observation.names = ["Peer"]; observation.revision = 1;
            state.observe(observation); state.settle(1000);
            var exporter = new FcmBridgeExport("movie-quiet", "prod");
            var documents:Array<Dynamic> = [];
            var times:Array<Float> = [];
            var now = 1000.0;
            var save = function(text:String):Bool { documents.push(haxe.Json.parse(text)); times.push(now); return true; };
            exporter.update(now, state, "Self", provider, save);
            observation.at = 3000; observation.revision++;
            state.observe(observation);
            var inWorldMenu = FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}});
            for (step in 0...241) {
                now = 3000 + step * 500;
                if (step % 4 == 0) {
                    // One sample: the menu and the unchanged list are read, then settled.
                    state.menu(inWorldMenu); state.observe(observation);
                    state.settle(now); exporter.update(now, state, "Self", provider, save);
                }
                else exporter.heartbeat(now, provider, save);
            }
            var last = documents[documents.length - 1];
            check(times[times.length - 1] >= 118000 && last.state == "active" && last.names[0] == "Peer"
                && last.worldGeneration == "world-quiet", "a quiet world keeps exporting its published roster as active");
            var observations = 0;
            for (index in 2...documents.length) {
                check(documents[index].state == "active" && documents[index].observationAgeMs < 18000
                    && documents[index].observationSequence >= documents[index - 1].observationSequence,
                    "every quiet-world export stays active with a true age well inside the window");
                if (documents[index].observationSequence > documents[index - 1].observationSequence) observations++;
                if (provider == "xscal") check(times[index] - times[index - 1] >= 5000,
                    "continuation does not raise the xScal write rate");
            }
            // Each new observation costs the backend a full room assignment.
            check(observations >= 8 && observations <= 10, "a quiet world publishes a new observation about every 12 seconds");
            check(documents.length <= (provider == "xscal" ? 26 : 36), "continuation adds at most one write per observation");
            state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}}));
            var count = documents.length;
            for (step in 1...81) {
                now = 123000 + step * 500;
                if (step % 4 == 0) { state.settle(now); exporter.update(now, state, "Self", provider, save); }
                else exporter.heartbeat(now, provider, save);
            }
            check(documents[documents.length - 1].state == "inactive",
                "continuation never carries a roster through a long loading screen");
            for (index in count...documents.length) if (documents[index].state == "holding")
                check(documents[index].observationSequence == documents[index - 1].observationSequence,
                    "a holding export never introduces an observation sequence");
        }
    }
    /** xScal coalescing, the write budget or a failed save can leave the newest
     * observation unwritten when a loading screen begins. The overlay rejects a
     * holding document for an observation it never read as active. */
    static function holdAfterUnwrittenObservation():Void {
        var loading = FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}});
        var state = inWorld("world-hold");
        var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
        observation.names = ["Peer"]; observation.revision = 1;
        state.observe(observation); state.settle(1000);
        var exporter = new FcmBridgeExport("movie-hold", "prod");
        var documents:Array<Dynamic> = [];
        var succeed = true;
        var save = function(text:String):Bool { documents.push(haxe.Json.parse(text)); return succeed; };
        exporter.update(1000, state, "Self", "xscal", save);
        observation.at = 3000; observation.revision++;
        state.observe(observation); state.settle(3000);
        exporter.update(3000, state, "Self", "xscal", save);
        observation.at = 5000; observation.revision++;
        state.observe(observation); state.settle(5000);
        check(!exporter.update(5000, state, "Self", "xscal", save) && documents.length == 2,
            "the newest observation is coalesced and not yet written");
        state.menu(loading);
        check(exporter.update(7000, state, "Self", "xscal", save) && documents[2].state == "active"
            && documents[2].observationSequence > documents[1].observationSequence
            && documents[2].observationAgeMs == 2000 && documents[2].names[0] == "Peer",
            "the unwritten observation is published as active, with its true age, before holding");
        check(!exporter.update(7500, state, "Self", "xscal", save), "the holding write still respects the write budget");
        check(exporter.heartbeat(8000, "xscal", save) && documents[3].state == "holding"
            && documents[3].observationSequence == documents[2].observationSequence
            && documents[3].observationAgeMs == 3000, "holding then repeats the observation the overlay already read");
        var failing = inWorld("world-failed-save");
        observation.at = 1000; observation.revision++;
        failing.observe(observation); failing.settle(1000);
        var retry = new FcmBridgeExport("movie-failed-save", "prod");
        documents = [];
        retry.update(1000, failing, "Self", "zfe", save);
        succeed = false;
        observation.at = 3000; observation.revision++;
        failing.observe(observation); failing.settle(3000);
        check(retry.update(3000, failing, "Self", "zfe", save) && !retry.lastSuccess, "the newer observation fails to save");
        failing.menu(loading);
        check(retry.update(5000, failing, "Self", "zfe", save) && documents[2].state == "active" && !retry.lastSuccess,
            "a failed save is retried as active instead of being replaced by holding");
        succeed = true;
        check(retry.update(7000, failing, "Self", "zfe", save) && documents[3].state == "active"
            && documents[3].observationSequence > documents[0].observationSequence && retry.lastSuccess,
            "the observation is written once storage recovers");
        check(retry.update(9000, failing, "Self", "zfe", save) && documents[4].state == "holding"
            && documents[4].observationSequence == documents[3].observationSequence,
            "holding follows only after the active write succeeded");
    }
    static function identityObservation():Void {
        var state = new FcmBridgeState(function() return "world-identity");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
        observation.names = ["Peer"];
        observation.revision = 1;
        state.observe(observation); state.settle(1000);
        var exporter = new FcmBridgeExport("movie-identity", "dev");
        var documents:Array<Dynamic> = [];
        var save = function(text:String):Bool { documents.push(haxe.Json.parse(text)); return true; };
        exporter.update(1000, state, "AccountName", "xscal", save);
        exporter.update(6000, state, "CharacterName", "xscal", save);
        check(documents.length == 2 && documents[1].ownName == "CharacterName", "changed self label is published");
        check(documents[1].observationSequence > documents[0].observationSequence,
            "changed self label never reuses the preceding evidence sequence");
        check(documents[1].observationAgeMs == 5000,
            "self-label change cannot renew the underlying roster observation");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}}));
        exporter.update(11000, state, "", "xscal", save);
        check(documents[2].state == "holding" && documents[2].ownName == "CharacterName",
            "holding preserves the complete preceding observation including self label");
    }
    static function publishedWorldFence():Void {
        for (provider in ["zfe", "xscal"]) {
            var worlds = 0;
            var state = new FcmBridgeState(function() return "world-published-" + (++worlds));
            state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
            var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
            observation.names = ["Peer"]; observation.revision = 1;
            state.observe(observation); state.settle(1000);
            var exporter = new FcmBridgeExport("movie-published", "dev");
            var documents:Array<Dynamic> = [];
            var succeed = true;
            var save = function(text:String):Bool { documents.push(haxe.Json.parse(text)); return succeed; };
            check(exporter.publishedWorld == "" && !exporter.lastSuccess, "no cosmetic world before any successful export");
            check(exporter.update(1000, state, "Self", provider, save), "initial world export attempted");
            var firstWorld = state.session.requestId;
            check(exporter.lastSuccess && exporter.publishedWorld == firstWorld,
                "successful fresh export publishes its own world");
            observation.names = ["NewPeer"]; observation.at = 1250; observation.revision++;
            state.observe(observation); state.settle(1250);
            var nextWorld = state.session.requestId;
            check(nextWorld != firstWorld, "disjoint settled roster establishes a new world");
            check(!exporter.heartbeat(1250, provider, save) && exporter.publishedWorld == firstWorld,
                "live world change cannot authorize an unpublished heartbeat world");
            check(!exporter.update(1250, state, "Self", provider, save) && exporter.lastSuccess
                && exporter.publishedWorld == firstWorld && exporter.publishedWorld != nextWorld,
                "rate-deferred new sample preserves only the previous successful world");
            succeed = false;
            check(exporter.update(2000, state, "Self", provider, save) && !exporter.lastSuccess
                && documents[documents.length - 1].worldGeneration == nextWorld
                && exporter.publishedWorld == firstWorld,
                "failed new-world save neither authorizes nor relabels the previous export");
            check(!exporter.update(2250, state, "Self", provider, save) && !exporter.lastSuccess
                && exporter.publishedWorld == firstWorld, "failed save retry remains deferred and inactive");
            succeed = true;
            check(exporter.update(3000, state, "Self", provider, save) && exporter.lastSuccess
                && exporter.publishedWorld == nextWorld, "successful retry authorizes the new exported world");
            check(!exporter.update(3500, state, "Self", provider, save, true)
                && exporter.publishedWorld == nextWorld, "pending inactive sample cannot rewrite the successful export");
            check(exporter.update(4000, state, "Self", provider, save, true) && exporter.lastSuccess
                && exporter.publishedWorld == "", "successful inactive export retires cosmetic world authority");
            check(exporter.heartbeat(9000, provider, save) && exporter.publishedWorld == "",
                "inactive heartbeat cannot restore a retired cosmetic world");
        }
    }
    static function coalescedXscalWrites():Void {
        var state = new FcmBridgeState(function() return "world-coalesce");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        var observation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
        observation.names = ["Peer"];
        observation.revision = 1;
        state.observe(observation); state.settle(1000);
        var exporter = new FcmBridgeExport("movie-coalesce", "prod");
        var documents:Array<Dynamic> = [];
        var save = function(value:String):Bool { documents.push(haxe.Json.parse(value)); return true; };
        check(exporter.update(1000, state, "Self", "xscal", save), "first xScal export establishes baseline");
        observation.at = 3000; observation.revision++;
        state.observe(observation); state.settle(3000);
        check(exporter.update(3000, state, "Self", "xscal", save), "second fresh xScal export establishes live writer");
        observation.at = 5000; observation.revision++;
        state.observe(observation); state.settle(5000);
        check(!exporter.update(5000, state, "Self", "xscal", save), "unchanged xScal roster coalesces fresh observations");
        observation.at = 8000; observation.revision++;
        state.observe(observation); state.settle(8000);
        check(exporter.update(8000, state, "Self", "xscal", save), "xScal stable roster exports after five seconds");
        check(documents.length == 3 && documents[2].observationSequence > documents[1].observationSequence
            && documents[2].observationAgeMs == 0, "coalesced export carries the latest real observation");
        observation.names = ["Peer", "Other"]; observation.at = 10000; observation.revision++;
        state.observe(observation); state.settle(10000);
        check(exporter.update(10000, state, "Self", "xscal", save), "changed roster exports without five-second wait");
        state.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[{menuName:"LoadingMenu"}]}}));
        check(exporter.update(11000, state, "Self", "xscal", save)
            && documents[documents.length - 1].state == "holding", "raid loading exports holding immediately");
        var zfeState = new FcmBridgeState(function() return "world-zfe");
        zfeState.menu(FcmHudRosterReader.menu({dataReady:true,isTest:false,data:{menuStackA:[]}}));
        var zfeObservation = new FcmHudRosterReader.FcmRosterObservation("PlayerListData", 1000, "");
        zfeObservation.names = ["Peer"]; zfeObservation.revision = 1;
        zfeState.observe(zfeObservation); zfeState.settle(1000);
        var zfeExporter = new FcmBridgeExport("movie-zfe", "prod");
        var zfeWrites = 0;
        var zfeSave = function(_:String):Bool { zfeWrites++; return true; };
        zfeExporter.update(1000, zfeState, "Self", "zfe", zfeSave);
        zfeObservation.at = 3000; zfeObservation.revision++;
        zfeState.observe(zfeObservation); zfeState.settle(3000);
        check(zfeExporter.update(3000, zfeState, "Self", "zfe", zfeSave) && zfeWrites == 2,
            "ZFE retains fresh-observation export cadence");
    }
    static function boundedResponses():Void {
        var accepted = ' { "success" : true, "capabilities" : ["other", "zfe-storage-v1"], "extra":{"v":null} } ';
        var response:Dynamic = StringTools.rpad(accepted, " ", 262145);
        var acknowledgement:Dynamic = '{ "success":true, "status":"saved" }';
        var raw = {call:function(verb:String, _:String):Dynamic return verb == "getRuntimeInfo" ? response : acknowledgement};
        check(FcmBridgeStorage.zfe(raw, "dev") == null, "oversized runtime response rejected before decoding");
        response = accepted;
        var api = FcmBridgeStorage.zfe(raw, "dev");
        check(api != null && api.save("{}"), "formatted capability and save acknowledgement accepted");
        for (bad in ['{"success":true,"status":"saved"} trailing', '{"success":true,"status":"saved",}',
                '{"nested":{"success":true,"status":"saved"}}', '{"success":false,"status":"saved"}',
                '{"success":true,"status":"pending"}', StringTools.rpad(acknowledgement, " ", 262145)]) {
            acknowledgement = bad;
            check(!api.save("{}"), "malformed or nonterminal save acknowledgement rejected");
        }
        var deep = '"zfe-storage-v1"'; for (_ in 0...40) deep = '[' + deep + ']';
        response = '{"success":true,"capabilities":[' + deep + ']}';
        check(FcmBridgeStorage.zfe(raw, "dev") == null, "deep runtime response fails closed");
    }
}
