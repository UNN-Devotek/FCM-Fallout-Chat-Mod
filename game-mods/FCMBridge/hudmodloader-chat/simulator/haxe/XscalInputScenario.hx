/** Compiled widget flow against the exact xScal 0.2.18 JSON session shape. */
@:access(FCMChatWidget)
@:access(SharedHUDTools)
class XscalInputScenario {
    static function check(ok:Bool, label:String):Void if (!ok) throw label;

    public static function start(widget:FCMChatWidget, scenario:String):Void {
        var attempts = 0;
        var timer = new haxe.Timer(100);
        timer.run = function():Void {
            try {
                if (++attempts > 40) throw "xScal provider setup timed out";
                if (widget._api == null || ((scenario == "xscal-period-native"
                        || scenario == "xscal-home-rebind") && !widget._connected)) return;
                timer.stop();
                if (scenario == "xscal-period-native") {
                    periodNative(widget);
                    return;
                }
                if (scenario == "xscal-home-rebind") {
                    homeRebind(widget);
                    return;
                }
                if (scenario == "xscal-session-fallback") fallback(widget);
                else if (scenario == "xscal-shared-config") configuredShared(widget);
                else {
                    run(widget);
                    return;
                }
                flash.Lib.trace("XSCAL-SESSION-INPUT PASS " + scenario);
            } catch (error:Dynamic) {
                timer.stop();
                widget.shutdown();
                flash.Lib.trace("XSCAL-SESSION-INPUT FAIL " + Std.string(error));
            }
        };
    }

    static function run(widget:FCMChatWidget):Void {
        widget.openInput();
        check(widget._xscalSessionInput && widget._inputOpen && MockXscal.sessionBeginCount == 1,
            "xScal session opened");
        MockXscal.setSessionInput("hello!", "active");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(widget._inProgress == "hello!", "native text snapshot displayed");
        MockXscal.setSessionInput("hello", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(!widget._inputOpen && MockXscal.sessionEndCount == 1,
            "cancel ends without submission");
        check(widget._xscalCancelDiagnosticPending,
            "cancel arms one-shot post-cancel input diagnostic");
        widget.handleUserEvent("unmapped", true);
        check(!widget._xscalCancelDiagnosticPending,
            "first subsequent HUD event consumes diagnostic marker");
        widget.openInput();
        check(widget._xscalSessionInput && MockXscal.sessionBeginCount == 2,
            "reopen gets a new session");
        MockXscal.setSessionInput("hello", "submitted");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(!widget._inputOpen && MockXscal.sessionEndCount == 2,
            "submit ends exactly once");
        MockXscal.sessionInputBusy = true;
        widget.openInput();
        check(!widget._inputOpen && !SharedHUDTools.hasActiveEditor(),
            "busy native owner must not open SharedHUDTools");
        check(widget._promptTf != null
            && widget._promptTf.text.indexOf("xScal text input unavailable") >= 0,
            "busy native input is visible to the player");
        MockXscal.sessionInputBusy = false;
        widget.openInput();
        check(widget._xscalSessionInput && MockXscal.sessionBeginCount == 3,
            "third session opened");
        // EndInput's return is undocumented. Verify a dead old ID before reopening.
        MockXscal.sessionEndResult = "unexpected-return";
        var sentBefore = MockXscal.ordinarySendCount;
        MockXscal.setSessionInput("terminal message", "submitted");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(MockXscal.sessionEndCount == 3 && !widget._xscalSessionReleaseUncertain,
            "invalid-session probe confirms release despite unknown end result");
        widget.openInput();
        check(MockXscal.sessionBeginCount == 4 && widget._inputOpen,
            "confirmed release permits another session");
        MockXscal.sessionEndKeepsActive = true;
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(widget._xscalSessionReleaseUncertain && !widget._inputOpen,
            "active old session keeps input fail-closed");
        widget.openInput();
        check(MockXscal.sessionBeginCount == 4 && !widget._inputOpen,
            "unreleased session prevents a competing begin");
        haxe.Timer.delay(function():Void {
            try {
                check(MockXscal.ordinarySendCount >= sentBefore + 1,
                    "submitted snapshot dispatches despite unknown end response");
                widget.shutdown();
                flash.Lib.trace("XSCAL-SESSION-INPUT PASS xscal-session-input");
            } catch (error:Dynamic) {
                widget.shutdown();
                flash.Lib.trace("XSCAL-SESSION-INPUT FAIL " + Std.string(error));
            }
        }, 250);
    }

    static function fallback(widget:FCMChatWidget):Void {
        widget.openInput();
        check(widget._inputOpen && !widget._xscalSessionInput
            && SharedHUDTools.hasActiveEditor(), "old xScal retains SharedHUDTools");
        widget.shutdown();
        check(!SharedHUDTools.hasActiveEditor() && MockXscal.sessionEndCount == 0,
            "fallback editor cleans up without a native session");
    }

    static function configuredShared(widget:FCMChatWidget):Void {
        widget._cfg.xscalInputMode = "shared";
        MockXscal.sessionInputBusy = true;
        var before = MockXscal.sessionBeginAttempts;
        widget.openInput();
        check(widget._inputOpen && !widget._xscalSessionInput && SharedHUDTools.hasActiveEditor(),
            "configured shared editor opens despite unavailable native input");
        check(MockXscal.sessionBeginAttempts == before,
            "configured shared editor never calls xScal BeginInput");
        widget.shutdown();
        check(!SharedHUDTools.hasActiveEditor() && MockXscal.sessionEndCount == 0,
            "configured host editor releases without a native session");
    }

    /** Press and release the physical key through the 75 ms poll and the armed release watch. */
    static function tapKey(widget:FCMChatWidget, key:Int):Void {
        MockXscal.setVirtualKey(key, true);
        widget.runPhysicalNavigationSafely();
        MockXscal.setVirtualKey(key, false);
        widget.runPhysicalNavigationSafely();
        settle(widget);
    }

    static function settle(widget:FCMChatWidget):Void {
        for (_ in 0...FCMChatWidget.XSCAL_OPEN_SETTLE_READS) widget.runXscalOpenWatchSafely();
    }

    static function periodNative(widget:FCMChatWidget):Void {
        widget._cfg.openKey = "PERIOD";
        widget.stopPhysicalNavigation();
        widget.startPhysicalNavigation();
        check(widget._physicalOpenKey == 0xBE, "period maps to VK_OEM_PERIOD");
        // xScal swallows raw keyboard input for the whole session. A session begun on key-down
        // would hide the open key's release from Fallout and leave it held in the game.
        var attemptsBefore = MockXscal.sessionBeginAttempts;
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        check(!widget._inputOpen && MockXscal.sessionBeginAttempts == attemptsBefore
            && widget._xscalOpenOnReleaseKey == 0xBE,
            "key-down arms the xScal session without calling BeginInput");
        widget.runPhysicalNavigationSafely();
        check(MockXscal.sessionBeginAttempts == attemptsBefore,
            "a held open key never begins the session");
        check(widget._xscalOpenWatchTimer != null, "arming starts the per-frame release watch");
        widget.runXscalOpenWatchSafely();
        check(MockXscal.sessionBeginAttempts == attemptsBefore && widget._xscalOpenReleaseReads == 0,
            "the release watch waits while the key is held");
        MockXscal.setVirtualKey(0xBE, false);
        widget.runPhysicalNavigationSafely();
        check(!widget._inputOpen && MockXscal.sessionBeginAttempts == attemptsBefore,
            "the 75 ms poll leaves the armed release to the watch");
        // GetAsyncKeyState reports the release before Fallout's window thread pumps the break
        // code, so one up read must not begin the session.
        for (i in 1...FCMChatWidget.XSCAL_OPEN_SETTLE_READS) {
            widget.runXscalOpenWatchSafely();
            check(!widget._inputOpen && MockXscal.sessionBeginAttempts == attemptsBefore,
                "release read " + i + " does not begin the session yet");
        }
        // A press again before the release settles restarts the count.
        MockXscal.setVirtualKey(0xBE, true);
        widget.runXscalOpenWatchSafely();
        check(widget._xscalOpenReleaseReads == 0 && widget._xscalOpenOnReleaseKey == 0xBE,
            "a renewed press restarts the release count");
        MockXscal.setVirtualKey(0xBE, false);
        for (i in 1...FCMChatWidget.XSCAL_OPEN_SETTLE_READS) widget.runXscalOpenWatchSafely();
        check(!widget._inputOpen && MockXscal.sessionBeginAttempts == attemptsBefore,
            "the restarted count waits for the full settle");
        widget.runXscalOpenWatchSafely();
        check(widget._xscalSessionInput && widget._inputOpen
            && MockXscal.sessionBeginCount == 1 && widget._xscalOpenOnReleaseKey == 0
            && widget._xscalOpenWatchTimer == null,
            "a settled period release opens the xScal native session and stops the watch");
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(!widget._inputOpen && MockXscal.sessionEndCount == 1,
            "period session releases through xScal");
        widget._cfg.openKey = "VK_188";
        widget.stopPhysicalNavigation();
        widget.startPhysicalNavigation();
        check(widget._physicalOpenKey == 0xBC, "decimal VK token maps to comma");
        tapKey(widget, 0xBC);
        check(widget._xscalSessionInput && MockXscal.sessionBeginCount == 2,
            "decimal VK token opens the xScal native session");
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(!widget._inputOpen && MockXscal.sessionEndCount == 2,
            "decimal VK session releases through xScal");
        widget._cfg.openKey = "PERIOD";
        widget.stopPhysicalNavigation();
        widget.startPhysicalNavigation();
        MockXscal.sessionInputBusy = true;
        attemptsBefore = MockXscal.sessionBeginAttempts;
        tapKey(widget, 0xBE);
        check(!widget._inputOpen && MockXscal.sessionBeginAttempts == attemptsBefore + 1,
            "a busy provider refuses the release begin once");
        widget.runPhysicalNavigationSafely();
        check(MockXscal.sessionBeginAttempts == attemptsBefore + 1,
            "idle polls cannot retry BeginInput");
        // A fast tap: the 16 ms watch settles before the 75 ms poll reads the release.
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        MockXscal.setVirtualKey(0xBE, false);
        settle(widget);
        check(!widget._inputOpen && !widget._physicalOpenKeyDown
            && MockXscal.sessionBeginAttempts == attemptsBefore + 2,
            "a fast busy tap makes one attempt and records the release");
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(MockXscal.sessionBeginAttempts == attemptsBefore + 2,
            "the next poll after a fast busy tap does not retry");
        attemptsBefore++;
        MockXscal.sessionInputBusy = false;
        tapKey(widget, 0xBE);
        check(widget._xscalSessionInput && MockXscal.sessionBeginCount == 3
            && MockXscal.sessionBeginAttempts == attemptsBefore + 2,
            "the next open-key tap begins the native session");
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        check(!widget._inputOpen && MockXscal.sessionEndCount == 3,
            "second period session closes through xScal");
        // A named HUD action that opens on key-up consumes the armed press, so closing quickly
        // afterwards cannot be followed by a second open from the same press.
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        check(widget._xscalOpenOnReleaseKey == 0xBE, "press arms before the named action");
        widget.handleUserEvent("PERIOD", false);
        check(widget._inputOpen && widget._xscalOpenOnReleaseKey == 0
            && widget._xscalOpenWatchTimer == null, "named open action disarms the release watch");
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        var beginsAfterNamed = MockXscal.sessionBeginCount;
        MockXscal.setVirtualKey(0xBE, false);
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(!widget._inputOpen && MockXscal.sessionBeginCount == beginsAfterNamed,
            "a fast close after a named open does not reopen on release");
        // Rebinding or stopping navigation while armed stops the watch without opening.
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        check(widget._xscalOpenWatchTimer != null, "press arms before the rebind");
        widget.stopPhysicalNavigation();
        check(widget._xscalOpenWatchTimer == null && widget._xscalOpenOnReleaseKey == 0,
            "stopping navigation disarms the release watch");
        widget.startPhysicalNavigation();
        MockXscal.setVirtualKey(0xBE, false);
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(!widget._inputOpen && MockXscal.sessionBeginCount == beginsAfterNamed,
            "a release after the rebind does not open chat");
        // A press inside a blocked HUD mode must not open chat when released back in the HUD.
        MockGameData.setHudMode("ContainerMode");
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        check(!widget._inputOpen && widget._xscalOpenOnReleaseKey == 0,
            "a press in ContainerMode does not arm the session");
        MockGameData.setHudMode("All");
        MockXscal.setVirtualKey(0xBE, false);
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(!widget._inputOpen && MockXscal.sessionBeginCount == beginsAfterNamed,
            "releasing back in the HUD does not open chat");
        widget._cfg.xscalInputMode = "shared";
        MockXscal.setVirtualKey(0xBE, true);
        widget.runPhysicalNavigationSafely();
        check(widget._inputOpen && !widget._xscalSessionInput && SharedHUDTools.hasActiveEditor()
            && widget._xscalOpenOnReleaseKey == 0,
            "the host editor still opens on key-down");
        MockXscal.setVirtualKey(0xBE, false);
        widget.runPhysicalNavigationSafely();
        widget.shutdown();
        flash.Lib.trace("XSCAL-SESSION-INPUT PASS xscal-period-native");
    }

    static function homeRebind(widget:FCMChatWidget):Void {
        widget._cfg.openKey = "HOME";
        widget._cfg.hideKey = "END";
        widget.stopPhysicalNavigation();
        widget.startPhysicalNavigation();
        check(widget._physicalOpenKey == 0x24
            && MockXscal.registeredKeys().split(",").indexOf("45") < 0,
            "rebound profile registers Home without stale Insert");
        var before:Int = MockXscal.sessionBeginCount;
        MockXscal.setVirtualKey(0x2D, true);
        widget.runPhysicalNavigationSafely();
        widget.handleUserEvent("INSERT", false);
        widget.handleUserEvent("TeamChat", false);
        check(!widget._inputOpen && MockXscal.sessionBeginCount == before,
            "old Insert and TeamChat actions cannot reopen chat");
        MockXscal.setVirtualKey(0x2D, false);
        widget.runPhysicalNavigationSafely();
        MockXscal.setVirtualKey(0x24, true);
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(!widget._inputOpen && MockXscal.sessionBeginCount == before
            && widget._xscalOpenOnReleaseKey == 0x24, "held Home arms without BeginInput");
        MockXscal.setVirtualKey(0x24, false);
        widget.runPhysicalNavigationSafely();
        settle(widget);
        check(widget._inputOpen && MockXscal.sessionBeginCount == before + 1,
            "Home opens the native editor on release");
        MockXscal.setSessionInput("", "cancelled");
        widget.runXscalSessionInputSafely(widget._inputGeneration);
        MockXscal.setVirtualKey(0x23, true);
        widget.runPhysicalNavigationSafely();
        check(!widget._inputOpen && widget._hidden, "End hides after editor closes");
        widget.shutdown();
        flash.Lib.trace("XSCAL-SESSION-INPUT PASS xscal-home-rebind");
    }
}
