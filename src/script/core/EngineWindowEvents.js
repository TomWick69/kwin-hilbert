// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * EngineWindowEvents
 */
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
export function applyEngineWindowEvents(HilbertEngine) {
    HilbertEngine.prototype._getTiledWindowsForSurface = function(output, desktop, surfaceId) {
        const ordered = this.windowOrderMap ? this.windowOrderMap.get(surfaceId) : null;
        if (ordered && ordered.length > 0) {
            const windows = [];
            for (let i = 0; i < ordered.length; i++) {
                const w = ordered[i];
                if (!w || !w.normalWindow || w.minimized || this.closingWindows.has(w)) continue;
                const entry = this.registry.getEntry(w);
                if (entry && entry.state === "tiled") {
                    windows.push(w);
                }
            }
            return windows;
        }
        const allWin = WorkspaceUtils.getWorkspaceWindows();
        const windows = [];
        for (let i = 0; i < allWin.length; i++) {
            const w = allWin[i];
            if (w && w.normalWindow && !w.minimized && !this.closingWindows.has(w)) {
                const entry = this.registry.getEntry(w);
                if (entry && entry.state === "tiled") {
                    if (WorkspaceUtils.isWindowOnScreen(w, output) && WorkspaceUtils.isWindowOnDesktop(w, desktop)) {
                        windows.push(w);
                    }
                }
            }
        }
        return this.registry.sortWindows(windows, true);
    }

    HilbertEngine.prototype.connectWindowSignals = function(window) {
        if (!window || window._hilbertConnected) return;
        window._hilbertConnected = true;

        const self = this;
        const conns = [];
        const addWinConn = (sig, fn) => {
            if (!sig || typeof sig.connect !== "function") return;
            try {
                sig.connect(fn);
                conns.push({ signal: sig, fn: fn });
            } catch (e) {}
        };
        if (this._windowConns) this._windowConns.set(window, conns);

        const cancelGraceTimer = () => {
            if (window._hilbertGraceTimer) {
                self._untrackWindowTimer(window, window._hilbertGraceTimer);
                self.kwinClearTimeout(window._hilbertGraceTimer);
                window._hilbertGraceTimer = null;
            }
        };

        const checkReEvaluate = () => {
            if (self._destroyed || self.closingWindows.has(window) || !window.normalWindow) return;
            const entry = self.registry.getEntry(window);
            if (!entry) return;

            // If an app self-maximizes during startup (e.g. Electron/Chromium/LibreOffice restoring last maximized state), immediately unmaximize and retile it
            const maxMode = window.maximizeMode;
            if (entry.state === "tiled" && typeof maxMode === "number" && maxMode !== 0 && window._hilbertSpawnUnmaxUntil && Date.now() < window._hilbertSpawnUnmaxUntil) {
                TileNodeUtils.untileWindow(window, true);
                self._retileWindowDesktops(window);
                return;
            }

            const newAction = self.ruleEngine.evaluateWindow(window);
            const currentState = entry.state;
            const targetState = newAction === "tile" ? "tiled" : (newAction === "float" ? "floating" : "ignored");

            if (targetState === currentState) return;

            if (targetState === "ignored") {
                cancelGraceTimer();
                entry.ignoredDueToFullScreen = (currentState === "tiled" && !!window.fullScreen);
                self.registry.setState(window, "ignored");
                TileNodeUtils.untileWindow(window);
                self._retileWindowDesktops(window);
            } else if (targetState === "tiled") {
                if (currentState === "ignored") {
                    // Prevent duplicate stacked grace timers when multiple signals (e.g. captionChanged) fire
                    if (window._hilbertGraceTimer) return;
                    const fromFullScreen = !!(entry.ignoredDueToFullScreen && !window.fullScreen);
                    const graceMs = fromFullScreen ? 120 : 500;
                    window._hilbertGraceUntil = Date.now() + graceMs;
                    const h = self.kwinSetTimeout(() => {
                        self._untrackWindowTimer(window, h);
                        window._hilbertGraceTimer = null;
                        if (self._destroyed || !window || self.closingWindows.has(window) || !window.normalWindow) return;
                        const reAction = self.ruleEngine.evaluateWindow(window);
                        const currentEntry = self.registry.getEntry(window);
                        if (reAction === "tile" && currentEntry && currentEntry.state !== "tiled") {
                            currentEntry.ignoredDueToFullScreen = false;
                            self.registry.setState(window, "tiled");
                            self._retileWindowDesktops(window);
                        }
                    }, graceMs);
                    window._hilbertGraceTimer = self._trackWindowTimer(window, h);
                } else {
                    entry.ignoredDueToFullScreen = false;
                    self.registry.setState(window, "tiled");
                    self._retileWindowDesktops(window);
                }
            } else if (targetState === "floating") {
                cancelGraceTimer();
                entry.ignoredDueToFullScreen = false;
                self.registry.setState(window, "floating");
                TileNodeUtils.untileWindow(window);
                self._retileWindowDesktops(window);
            }
        };

        const onMaximizeAboutToChange = () => {
            if (self._destroyed) return;
            window._hilbertMaxChangingUntil = Date.now() + 250;
            if (window._niriDriftTimer) {
                self._untrackWindowTimer(window, window._niriDriftTimer);
                self.kwinClearTimeout(window._niriDriftTimer);
                window._niriDriftTimer = null;
            }
        };

        const onMaximizeChanged = () => {
            if (self._destroyed || self.closingWindows.has(window) || !window.normalWindow) return;
            const entry = self.registry.getEntry(window);
            if (!entry) return;

            const maxMode = window.maximizeMode;
            const isMax = (typeof maxMode === "number" && maxMode !== 0);
            const wasMax = !!window._hilbertWasMaximized;
            window._hilbertWasMaximized = isMax;

            if (isMax) {
                if (window._niriDriftTimer) {
                    self._untrackWindowTimer(window, window._niriDriftTimer);
                    self.kwinClearTimeout(window._niriDriftTimer);
                    window._niriDriftTimer = null;
                }
                // Only auto-unmaximize during the initial 3s spawn window (e.g. Electron/Chromium restoring maximized state)
                if (entry.state === "tiled" && window._hilbertSpawnUnmaxUntil && Date.now() < window._hilbertSpawnUnmaxUntil) {
                    TileNodeUtils.untileWindow(window, true);
                    self._retileWindowDesktops(window);
                }
                return;
            }

            // Transitioned from maximized -> unmaximized: retile so window smoothly re-enters its layout slot
            if (wasMax && entry.state === "tiled") {
                window._hilbertMaxChangingUntil = 0;
                self._retileWindowDesktops(window);
            }
        };

        addWinConn(window.resourceClassChanged, checkReEvaluate);
        addWinConn(window.captionChanged, checkReEvaluate);
        addWinConn(window.fullScreenChanged, checkReEvaluate);
        addWinConn(window.maximizedAboutToChange, onMaximizeAboutToChange);
        addWinConn(window.maximizeModeChanged, onMaximizeChanged);
        addWinConn(window.maximizedChanged, onMaximizeChanged);
        addWinConn(window.minimizedChanged, () => {
            if (!self._destroyed && !self.closingWindows.has(window)) {
                self._retileWindowDesktops(window);
            }
        });

        const onFinished = () => {
            if (self._destroyed || self._isRetiling || self.isPaused) return;

            // Clean resettable 20ms trailing debounce (waits for final geometry without double-timer lag)
            if (window._hilbertOnFinishedTimer) {
                self._untrackWindowTimer(window, window._hilbertOnFinishedTimer);
                self.kwinClearTimeout(window._hilbertOnFinishedTimer);
                window._hilbertOnFinishedTimer = null;
            }

            const h = self.kwinSetTimeout(() => {
                self._untrackWindowTimer(window, h);
                window._hilbertOnFinishedTimer = null;
                if (self._destroyed || self._isRetiling || self.isPaused || self.closingWindows.has(window)) return;

                if (self.registry.getState(window) === "floating") return; // Disable snapback for explicitly floating windows
                const output = window.output || workspace.activeScreen || workspace.screens[0];
                const currentDesktop = workspace.currentDesktop;
                const surfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
                if (self.layoutManager.getActiveLayoutId(surfaceId) === "floating") return; // Disable snapback for All Floating layout

                const sortedWin = self._getTiledWindowsForSurface(output, currentDesktop, surfaceId);
                const result = self.layoutManager.getActiveLayout(surfaceId).handleWindowInteractiveEvent(window, output, sortedWin, true);
                if (result && result.float) {
                    print(`[Hilbert] Mouse Drag Action triggered: Untiling and Floating window '${window.caption}'`);
                    self.registry.setState(window, "floating");
                    TileNodeUtils.untileWindow(window);
                }
                self._retileWindowDesktops(window);
            }, 20);
            window._hilbertOnFinishedTimer = self._trackWindowTimer(window, h);
        };

        addWinConn(window.interactiveMoveResizeFinished, onFinished);
        addWinConn(window.moveResizedChanged, () => {
            if (self._destroyed) return;
            if (window.resize || window.move || window.isInteractiveMoveResize) {
                window._hilbertResizing = true;
            } else if (window._hilbertResizing) {
                window._hilbertResizing = false;
                onFinished();
            }
        });

        // Fast-guarded interactive geometry listener: ZERO work for non-Niri non-resizing windows;
        // for Niri off-screen/peeking windows, corrects KWin's keepInArea(area, partial=true) 100px pull-back without ever fighting maximize or on-screen windows.
        addWinConn(window.frameGeometryChanged, () => {
            if (self._destroyed || self._isRetiling || self.isPaused) return;
            if (!window._hilbertResizing && !window.isInteractiveMoveResize && !window.interactiveMoveResizeStep) {
                if (window._lastHilbertLayout === "niri-scrollable" && !window._niriCorrecting) {
                    const tr = window._hilbertLastTargetRect;
                    const fg = window.frameGeometry;
                    if (tr && fg && (Math.abs(fg.x - tr.x) > 4 || Math.abs(fg.y - tr.y) > 4)) {
                        self._correctNiriExternalDrift(window, tr, fg);
                    }
                }
                return;
            }

            // Only update live split/column ratios during actual border resize (never during window drag/move!)
            if (!window.resize) return;

            const entry = self.registry.getEntry(window);
            if (!entry || entry.state !== "tiled") return;

            const output = window.output || workspace.activeScreen || workspace.screens[0];
            const currentDesktop = workspace.currentDesktop;
            const activeSurfaceId = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
            const activeLayoutId = self.layoutManager.getActiveLayoutId(activeSurfaceId);
            if (activeLayoutId === "floating") return;

            const activeLayout = self.layoutManager.getLayout(activeLayoutId);
            const sortedWin = activeLayoutId === "dwindle"
                ? null
                : self._getTiledWindowsForSurface(output, currentDesktop, activeSurfaceId);
            activeLayout.handleWindowInteractiveEvent(window, output, sortedWin, false);
        });
    }

    HilbertEngine.prototype._correctNiriExternalDrift = function(window, tr, fg) {
        if (!window || this._destroyed || this._isRetiling || this.isPaused || this.closingWindows.has(window)) return;
        const entry = this.registry.getEntry(window);
        if (!entry || entry.state !== "tiled") return;
        if (window.fullScreen || (typeof window.maximizeMode === "number" && window.maximizeMode !== 0)) return;
        if (window._hilbertMaxChangingUntil && Date.now() < window._hilbertMaxChangingUntil) return;

        // Only correct off-screen/peeking columns whose size ALREADY matches target (pure KWin keepInArea 100px pull-back).
        // Never interfere with on-screen windows or size changes (like user-triggered maximize/unmaximize).
        if (Math.abs(fg.width - tr.width) > 12 || Math.abs(fg.height - tr.height) > 12) return;

        const output = window.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        const outGeo = output ? output.geometry : null;
        if (outGeo) {
            const isOffscreenTarget = (tr.x < outGeo.x) || (tr.x + tr.width > outGeo.x + outGeo.width);
            if (!isOffscreenTarget) return;
        }

        const seq = window._hilbertTargetSeq || 0;
        if (window._niriDriftSeq !== seq) {
            window._niriDriftSeq = seq;
            window._niriDriftCount = 0;
        }
        if (window._niriDriftCount >= 3) return;
        window._niriDriftCount++;

        const applyPos = () => {
            if (this._destroyed || this.closingWindows.has(window) || window._lastHilbertLayout !== "niri-scrollable") return;
            if (window.fullScreen || (typeof window.maximizeMode === "number" && window.maximizeMode !== 0)) return;
            if (window._hilbertMaxChangingUntil && Date.now() < window._hilbertMaxChangingUntil) return;
            const curTr = window._hilbertLastTargetRect;
            const curFg = window.frameGeometry;
            if (!curTr || !curFg) return;
            if (Math.abs(curFg.width - curTr.width) > 12 || Math.abs(curFg.height - curTr.height) > 12) return;
            window._niriCorrecting = true;
            const prevRetiling = !!this._isRetiling;
            this._isRetiling = true;
            try {
                window.frameGeometry = GeometryUtils.toQRect(curTr.x, curTr.y, curTr.width, curTr.height);
            } catch (e) {} finally {
                this._isRetiling = prevRetiling;
                window._niriCorrecting = false;
            }
        };
        applyPos();
        // If KWin ignored a re-entrant frameGeometry write while inside checkWorkspacePosition, schedule one 16ms tick retry
        const afterFg = window.frameGeometry;
        if (afterFg && (Math.abs(afterFg.x - tr.x) > 4 || Math.abs(afterFg.y - tr.y) > 4) && !window._niriDriftTimer) {
            const self = this;
            const h = this.kwinSetTimeout(() => {
                self._untrackWindowTimer(window, h);
                window._niriDriftTimer = null;
                applyPos();
            }, 16);
            window._niriDriftTimer = this._trackWindowTimer(window, h);
        }
    }

    HilbertEngine.prototype.handleWindowAdded = function(window) {
        if (this._destroyed) return;
        if (!window || !window.normalWindow || window.specialWindow || window.lockScreen || window.splash || window.onScreenDisplay || window.popupWindow || window.dock || window.fullScreen) {
            this.registry.register(window, "ignored");
            this.connectWindowSignals(window);
            return;
        }

        const action = this.ruleEngine.evaluateWindow(window);
        if (action === "ignore") {
            this.registry.register(window, "ignored");
            this.connectWindowSignals(window);
            return;
        }

        if (action === "float") {
            print(`[Hilbert] Floating window matching rule: ${window.caption}`);
            this.registry.register(window, "floating");
            TileNodeUtils.untileWindow(window);
            return;
        }

        // Capture the focused window at spawn time so Hyprland Dwindle splits the right leaf even when opening multiple windows rapidly.
        // On KWin 6 Wayland, windowActivated can fire right before windowAdded, so fall back to previousActiveWindow when activeWindow is already this window.
        try {
            let spawnTarget = null;
            if (typeof workspace !== "undefined" && workspace.activeWindow && workspace.activeWindow !== window) {
                spawnTarget = workspace.activeWindow;
            } else if (this.registry && this.registry.lastActiveWindow && this.registry.lastActiveWindow !== window) {
                spawnTarget = this.registry.lastActiveWindow;
            } else if (this.registry && this.registry.previousActiveWindow && this.registry.previousActiveWindow !== window) {
                spawnTarget = this.registry.previousActiveWindow;
            }
            window._hilbertSpawnTarget = spawnTarget;
        } catch (e) {}

        // Register immediately so absoluteOrder always reflects exact chronological spawn order
        this.registry.register(window, "tiled");

        // During initial engine startup scan, only register & connect signals; _init() runs one batch retile.
        if (this._isInitializing) {
            this.connectWindowSignals(window);
            return;
        }

        // Instant Hyprland-style spawn tiling (default morphingLaunchDelay = 0):
        // Tile synchronously inside workspace.windowAdded (which fires BEFORE effects.windowAdded on KWin 6 Wayland)
        // so existing windows start sliding immediately and the new window never flashes at full-screen/pre-tile geometry.
        let launchDelay = 0;
        if (this.configManager && typeof this.configManager.getGeneralSettings === "function") {
            const gen = this.configManager.getGeneralSettings();
            if (typeof gen.morphingLaunchDelay === "number" && gen.morphingLaunchDelay > 0) {
                launchDelay = gen.morphingLaunchDelay;
            }
        }

        if (launchDelay <= 0) {
            this.tileWindow(window, true);
            return;
        }

        // Optional user-configured delay path (only if user explicitly sets Launch Delay > 0)
        let handled = false;
        let fallbackTimer = null;
        window._hilbertSpawnDelayActive = true;
        const handler = () => {
            if (handled || !window || this._destroyed) return;
            handled = true;
            if (fallbackTimer) {
                this._untrackWindowTimer(window, fallbackTimer);
                this.kwinClearTimeout(fallbackTimer);
                fallbackTimer = null;
            }
            try { if (window.windowShown) window.windowShown.disconnect(handler); } catch (e) {}
            const h = this.kwinSetTimeout(() => {
                this._untrackWindowTimer(window, h);
                if (window && !this._destroyed && !this.closingWindows.has(window)) {
                    delete window._hilbertSpawnDelayActive;
                    this.tileWindow(window, true);
                }
            }, launchDelay);
            this._trackWindowTimer(window, h);
        };

        try {
            if (typeof window.windowShown !== "undefined" && window.windowShown && typeof window.windowShown.connect === "function") {
                window.windowShown.connect(handler);
            }
        } catch (e) {}
        fallbackTimer = this._trackWindowTimer(window, this.kwinSetTimeout(handler, 20));
    }

    HilbertEngine.prototype.handleWindowRemoved = function(window) {
        if (!window || this._destroyed) return;
        this._clearWindowTimers(window);
        if (this._hiddenSpawnWindows) {
            this._hiddenSpawnWindows.delete(window);
        }
        if (this._windowConns && this._windowConns.has(window)) {
            const conns = this._windowConns.get(window);
            for (let i = 0; i < conns.length; i++) {
                try { conns[i].signal.disconnect(conns[i].fn); } catch (e) {}
            }
            this._windowConns.delete(window);
        }

        const entry = this.registry.getEntry(window);
        const wasTiled = !!(entry && entry.state === "tiled");
        this.registry.unregister(window);

        if (this.windowOrderMap) {
            for (const list of this.windowOrderMap.values()) {
                const idx = list.indexOf(window);
                if (idx !== -1) list.splice(idx, 1);
            }
        }

        // Closing an ignored or floating window does not alter tiled layout — skip pointless full-screen retile
        if (!wasTiled) {
            return;
        }

        this.closingWindows.add(window);
        const output = (window && window.output) ? window.output : (workspace.activeScreen || workspace.screens[0]);
        if (output) {
            const self = this;
            const delay = (typeof this.animationDuration === "number" && this.animationDuration > 0) ? this.animationDuration : 0;
            if (delay <= 0) {
                // Instant Hyprland-style close: expand remaining windows immediately while closing window fades/scales out
                this._retileWindowDesktops(window);
                this.kwinSetTimeout(() => {
                    self.closingWindows.delete(window);
                }, 300);
            } else {
                this.kwinSetTimeout(() => {
                    self.closingWindows.delete(window);
                    self._retileWindowDesktops(window);
                }, delay);
            }
        } else {
            this.closingWindows.delete(window);
        }
    }

    HilbertEngine.prototype.tileWindow = function(window, isNewSpawn = false) {
        if (!window) return;
        const origOpacity = (typeof window.opacity === "number" && window.opacity > 0.05) ? window.opacity : 1.0;
        const rawFg = window.frameGeometry;
        const initialFg = rawFg ? {
            x: rawFg.x,
            y: rawFg.y,
            width: rawFg.width,
            height: rawFg.height
        } : null;

        const existingEntry = this.registry.getEntry(window);
        if (!existingEntry || existingEntry.state !== "tiled") {
            this.registry.setState(window, "tiled");
        }
        this.connectWindowSignals(window);
        window._hilbertSpawnUnmaxUntil = Date.now() + 700;
        TileNodeUtils.untileWindow(window, true);
        const output = window.output || workspace.activeScreen || workspace.screens[0];
        let layoutId = "dwindle";
        if (output) {
            try {
                const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
                layoutId = this.layoutManager.getActiveLayoutId(surfaceId);
            } catch (e) {}
            this._retileWindowDesktops(window);
        }

        const curFg = window.frameGeometry;
        const targetRect = window._hilbertLastTargetRect;
        const isMax = (typeof window.maximizeMode === "number" && window.maximizeMode !== 0);

        // Zero-flash Wayland spawn coordination:
        // If this newly added tiled window still has an async Wayland xdg_toplevel.configure in flight
        // (its current frameGeometry still reflects its pre-tile full-screen/default size), hide it synchronously
        // BEFORE effects.windowAdded runs so it never flashes at the wrong size. Once the client commits its
        // tiled buffer (typically 10-40ms), restore opacity so hilbert_animations pops it in cleanly in place.
        if (isNewSpawn && layoutId !== "floating") {
            const needsAsyncResize = !!(
                targetRect && curFg && (
                    isMax ||
                    Math.abs(curFg.width - targetRect.width) > 12 ||
                    Math.abs(curFg.height - targetRect.height) > 12 ||
                    Math.abs(curFg.x - targetRect.x) > 12 ||
                    Math.abs(curFg.y - targetRect.y) > 12
                )
            );

            if (needsAsyncResize) {
                const self = this;
                let revealed = false;
                let settleTimer = null;
                let failsafeTimer = null;
                let revealSigFn = null;

                const revealWindow = () => {
                    if (revealed) return;
                    revealed = true;
                    if (settleTimer) {
                        self._untrackWindowTimer(window, settleTimer);
                        self.kwinClearTimeout(settleTimer);
                        settleTimer = null;
                    }
                    if (failsafeTimer) {
                        self._untrackWindowTimer(window, failsafeTimer);
                        self.kwinClearTimeout(failsafeTimer);
                        failsafeTimer = null;
                    }
                    if (revealSigFn && window && window.frameGeometryChanged) {
                        try { window.frameGeometryChanged.disconnect(revealSigFn); } catch (e) {}
                    }
                    if (self._hiddenSpawnWindows) {
                        self._hiddenSpawnWindows.delete(window);
                    }
                    if (self._destroyed || !window || self.closingWindows.has(window)) return;
                    try {
                        if (typeof window.opacity === "number" && window.opacity < 0.01) {
                            window.opacity = origOpacity;
                        }
                    } catch (e) {}
                };

                try {
                    window.opacity = 0;
                    if (this._hiddenSpawnWindows) {
                        this._hiddenSpawnWindows.set(window, origOpacity);
                    }

                    if (window.frameGeometryChanged && typeof window.frameGeometryChanged.connect === "function") {
                        revealSigFn = () => {
                            if (revealed || self._destroyed || !window) {
                                try { window.frameGeometryChanged.disconnect(revealSigFn); } catch (e) {}
                                return;
                            }
                            const fgNow = window.frameGeometry;
                            const trNow = window._hilbertLastTargetRect;
                            const stillMax = (typeof window.maximizeMode === "number" && window.maximizeMode !== 0);
                            if (!stillMax && fgNow && trNow &&
                                Math.abs(fgNow.width - trNow.width) <= 45 &&
                                Math.abs(fgNow.height - trNow.height) <= 45 &&
                                Math.abs(fgNow.x - trNow.x) <= 45 &&
                                Math.abs(fgNow.y - trNow.y) <= 45) {
                                revealWindow();
                            } else if (!stillMax && !settleTimer && fgNow && initialFg &&
                                (Math.abs(fgNow.width - initialFg.width) > 8 || Math.abs(fgNow.height - initialFg.height) > 8 ||
                                 Math.abs(fgNow.x - initialFg.x) > 8 || Math.abs(fgNow.y - initialFg.y) > 8)) {
                                // App committed a clamped/intermediate size; wait briefly for any second configure commit, then reveal.
                                settleTimer = self._trackWindowTimer(window, self.kwinSetTimeout(() => {
                                    settleTimer = null;
                                    if (!revealed) revealWindow();
                                }, 30));
                            }
                        };
                        window.frameGeometryChanged.connect(revealSigFn);
                        if (this._windowConns && this._windowConns.has(window)) {
                            this._windowConns.get(window).push({ signal: window.frameGeometryChanged, fn: revealSigFn });
                        }
                    }

                    // Absolute failsafe: never allow any stubborn app to stay invisible
                    failsafeTimer = this._trackWindowTimer(window, this.kwinSetTimeout(() => {
                        failsafeTimer = null;
                        if (!revealed) revealWindow();
                    }, 180));
                } catch (e) {
                    revealWindow();
                }
            }
        }

        // Fast-path: if geometry already matches synchronously and window is not maximized, skip watchdog overhead completely
        if (layoutId === "floating" || (
            !isMax && curFg && targetRect &&
            Math.abs(curFg.x - targetRect.x) <= 1 &&
            Math.abs(curFg.y - targetRect.y) <= 1 &&
            Math.abs(curFg.width - targetRect.width) <= 4 &&
            Math.abs(curFg.height - targetRect.height) <= 4
        )) {
            return;
        }

        // Wayland Startup Geometry Verification & Auto-Fallback Watchdog (Smart Listener + Fast MinSize Detection)
        const self = this;
        let retries = 0;
        const maxRetries = self.configManager.config.general.watchdogMaxRetries || 20;
        const retryDelayMs = self.configManager.config.general.watchdogRetryDelayMs || 100;
        let resolved = false;
        let sigFn = null;
        let pollTimer = null;
        let lastStableW = -1;
        let lastStableH = -1;
        let stableTicks = 0;

        const finishWatchdog = () => {
            resolved = true;
            if (pollTimer) {
                self._untrackWindowTimer(window, pollTimer);
                self.kwinClearTimeout(pollTimer);
                pollTimer = null;
            }
            if (sigFn && window && window.frameGeometryChanged) {
                try { window.frameGeometryChanged.disconnect(sigFn); } catch (e) {}
            }
            sigFn = null;
        };

        const applyNudgeIfNeeded = (fg, tr) => {
            // Avoid fighting terminal character-cell rounding (<= 4px w/h), while keeping x/y pixel-accurate
            if (Math.abs(fg.x - tr.x) > 1 || Math.abs(fg.y - tr.y) > 1 ||
                Math.abs(fg.width - tr.width) > 4 || Math.abs(fg.height - tr.height) > 4) {
                window.frameGeometry = GeometryUtils.toQRect(tr.x, tr.y, tr.width, tr.height);
            }
        };

        const applyEffectiveMinSizeAndRetile = (fg, tr) => {
            const out = window.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
            const maxSensibleW = (out && out.geometry && out.geometry.width > 200) ? (out.geometry.width - 60) : 1860;
            const maxSensibleH = (out && out.geometry && out.geometry.height > 200) ? (out.geometry.height - 60) : 1020;
            let minUpdated = false;
            if (fg && tr && fg.width > tr.width + 20 && fg.width < maxSensibleW) {
                window._hilbertMinEffectiveWidth = fg.width;
                minUpdated = true;
            }
            if (fg && tr && fg.height > tr.height + 20 && fg.height < maxSensibleH) {
                window._hilbertMinEffectiveHeight = fg.height;
                minUpdated = true;
            }
            if (minUpdated) {
                self._retileWindowDesktops(window);
            }
        };

        const checkGeometryAndRetry = () => {
            pollTimer = null;
            if (resolved || self._destroyed || !window || !window.normalWindow || self.closingWindows.has(window)) {
                finishWatchdog();
                return;
            }
            const entry = self.registry.getEntry(window);
            if (!entry || entry.state !== "tiled") {
                finishWatchdog();
                return;
            }

            if (window.fullScreen || (window._hilbertGraceUntil && window._hilbertGraceUntil > Date.now())) {
                finishWatchdog();
                return;
            }

            const maxM = window.maximizeMode;
            const currentlyMax = (typeof maxM === "number" && maxM !== 0);
            if (currentlyMax) {
                TileNodeUtils.untileWindow(window, true);
            }

            const fg = window.frameGeometry;
            const tr = window._hilbertLastTargetRect;

            if (!currentlyMax && fg && tr && Math.abs(fg.width - tr.width) <= 35 && Math.abs(fg.height - tr.height) <= 35) {
                applyNudgeIfNeeded(fg, tr);
                let minUpdated = false;
                if (fg.width > tr.width + 20) {
                    window._hilbertMinEffectiveWidth = fg.width;
                    minUpdated = true;
                }
                if (fg.height > tr.height + 20) {
                    window._hilbertMinEffectiveHeight = fg.height;
                    minUpdated = true;
                }
                finishWatchdog();
                if (minUpdated) {
                    const rh = self.kwinSetTimeout(() => {
                        self._untrackWindowTimer(window, rh);
                        self._retileWindowDesktops(window);
                    }, 30);
                    self._trackWindowTimer(window, rh);
                }
                return;
            }

            // Fast Wayland minimum-size refusal detection (~240ms instead of 2000ms + 10 retiles):
            // If unmaximized geometry is unchanged for 3 consecutive ticks after retiling and exceeds target by >20px, adapt immediately.
            if (!currentlyMax && fg && tr) {
                if (fg.width === lastStableW && fg.height === lastStableH) {
                    stableTicks++;
                } else {
                    lastStableW = fg.width;
                    lastStableH = fg.height;
                    stableTicks = 1;
                }
                if (retries >= 2 && stableTicks >= 3 && (fg.width > tr.width + 20 || fg.height > tr.height + 20)) {
                    finishWatchdog();
                    applyEffectiveMinSizeAndRetile(fg, tr);
                    return;
                }
            }

            retries++;
            if (retries < maxRetries) {
                if (retries === 1 || retries % 3 === 0) {
                    self._retileWindowDesktops(window);
                }
                pollTimer = self._trackWindowTimer(window, self.kwinSetTimeout(checkGeometryAndRetry, retryDelayMs));
            } else {
                finishWatchdog();
                if (typeof Logger !== "undefined") Logger.warn("Watchdog", `App '${window.caption}' refused tiled dimensions. Adjusting layout constraints.`);
                applyEffectiveMinSizeAndRetile(fg, tr);
            }
        };

        // Hook into signals for instant zero-latency verification when the app commits its geometry
        try {
            if (window.frameGeometryChanged && typeof window.frameGeometryChanged.connect === "function") {
                sigFn = () => {
                    if (resolved || self._destroyed) {
                        finishWatchdog();
                        return;
                    }
                    const fg = window.frameGeometry;
                    const tr = window._hilbertLastTargetRect;
                    const maxM = window.maximizeMode;
                    if (!(typeof maxM === "number" && maxM !== 0) && fg && tr &&
                        Math.abs(fg.width - tr.width) <= 35 && Math.abs(fg.height - tr.height) <= 35) {
                        applyNudgeIfNeeded(fg, tr);
                        finishWatchdog();
                    }
                };
                window.frameGeometryChanged.connect(sigFn);
                if (this._windowConns && this._windowConns.has(window)) {
                    this._windowConns.get(window).push({ signal: window.frameGeometryChanged, fn: sigFn });
                }
            }
        } catch (e) {}

        pollTimer = this._trackWindowTimer(window, this.kwinSetTimeout(checkGeometryAndRetry, Math.min(80, retryDelayMs)));
    }

}
