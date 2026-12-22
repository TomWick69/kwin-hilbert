// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * EngineWindowEvents: reacts to windows that open, close, change or are moved with the mouse
 */
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { WindowFilter } from "../utils/WindowFilter.js";
import { Logger } from "./Logger.js";

const REJOIN_AFTER_FULLSCREEN_MS = 120; // Games toggle fullscreen quickly when they change video mode
const REJOIN_AFTER_IGNORED_MS = 500; // Titles often change a few times while an app starts
const CLOSE_BURST_MS = 50; // Windows that close within this time of each other are handled together
const DROP_SETTLE_MS = 20; // Lets the window reach its final size after the mouse button is released

export function applyEngineWindowEvents(HilbertEngine) {
    /** True if Hilbert may act on this window now. A closed window has no registry entry. */
    HilbertEngine.prototype._canManage = function(window) {
        return !this._destroyed && !this.isPaused && !!window && window.normalWindow && !!this.registry.getEntry(window);
    };

    HilbertEngine.prototype._connectWindow = function(window, signal, fn) {
        if (!signal || typeof signal.connect !== "function") return;
        signal.connect(fn);
        this._windowConns.get(window).push({ signal: signal, fn: fn });
    };

    HilbertEngine.prototype._disconnectWindow = function(window, signal, fn) {
        const conns = this._windowConns.get(window) || [];
        const index = conns.findIndex((conn) => conn.fn === fn);
        if (index === -1) return;
        conns.splice(index, 1);
        try { signal.disconnect(fn); } catch (e) {}
    };

    // --- Rules and state ---

    /**
     * Applies the window rules to a window. Only a rule result that changed has an effect, so a window
     * the user floated or tiled by hand stays that way, unless a rule newly says to ignore it.
     * @returns {boolean} True if the window joined or left the grid
     */
    HilbertEngine.prototype._applyRules = function(window) {
        const entry = this.registry.getEntry(window);
        const action = this.ruleEngine.evaluateWindow(window);
        if (!entry || action === entry.ruleAction) return false;
        entry.ruleAction = action;
        if (entry.userOverridden && action !== "ignore") return false;
        return this.registry.setState(window, action === "tile" ? "tiled" : (action === "float" ? "floating" : "ignored"));
    };

    /** Catches up with everything that may have changed for the open windows while Hilbert was not reacting. */
    HilbertEngine.prototype._resyncWindows = function() {
        const windows = this.registry.order.slice();
        for (let i = 0; i < windows.length; i++) {
            const window = windows[i];
            this._applyRules(window);
            if (this.registry.getState(window) === "tiled" && !window.fullScreen && WindowFilter.isSuspended(window)) {
                this.registry.releaseFromGrid(window);
            }
        }
    };

    // --- Signals ---

    HilbertEngine.prototype.connectWindowSignals = function(window) {
        if (this._windowConns.has(window)) return;
        this._windowConns.set(window, []);
        const on = (signal, fn) => this._connectWindow(window, signal, fn);
        const isTiled = () => this._canManage(window) && this.registry.getState(window) === "tiled";
        const retile = () => this._retileWindowDesktops(window);
        window._hilbertLastOutput = window.output ? window.output.name : "";
        window._hilbertWasMaximized = WorkspaceUtils.isMaximized(window);

        // The title, class or type decides which rules match
        const onIdentityChanged = () => {
            if (!this._canManage(window)) return;
            const apply = () => {
                if (this._canManage(window) && this._applyRules(window)) retile();
            };
            if (this.registry.getState(window) === "ignored" && this.ruleEngine.evaluateWindow(window) === "tile") {
                if (!this._hasWindowTimer(window, "rules")) {
                    this._setWindowTimer(window, "rules", REJOIN_AFTER_IGNORED_MS, apply);
                }
            } else {
                this._cancelWindowTimer(window, "rules");
                apply();
            }
        };
        on(window.captionChanged, onIdentityChanged);
        on(window.windowClassChanged, onIdentityChanged);
        on(window.desktopFileNameChanged, onIdentityChanged);
        on(window.windowRoleChanged, onIdentityChanged);
        on(window.transientChanged, onIdentityChanged);
        on(window.modalChanged, onIdentityChanged);

        on(window.fullScreenChanged, () => {
            this._cancelWindowTimer(window, "rejoin");
            const atOnce = window.fullScreen || window._hilbertRejoinAtOnce;
            window._hilbertRejoinAtOnce = false;
            if (!isTiled()) return;
            if (atOnce) retile();
            else this._setWindowTimer(window, "rejoin", REJOIN_AFTER_FULLSCREEN_MS, retile);
        });

        // Pinned above or below others: the window floats, but its place in the grid is kept
        const onPinnedChanged = () => {
            if (!isTiled() || window.fullScreen) return;
            if (WindowFilter.isSuspended(window)) this.registry.releaseFromGrid(window);
            else this.registry.rememberFloatingGeometry(window);
            retile();
        };
        on(window.keepAboveChanged, onPinnedChanged);
        on(window.keepBelowChanged, onPinnedChanged);

        on(window.maximizedAboutToChange, () => {
            window._hilbertMaxChangingUntil = Date.now() + 250;
            this._cancelWindowTimer(window, "niri-drift");
        });
        on(window.maximizedChanged, () => {
            const isMaximized = WorkspaceUtils.isMaximized(window);
            const wasMaximized = window._hilbertWasMaximized;
            window._hilbertWasMaximized = isMaximized;
            if (!isTiled()) return;
            if (!isMaximized && wasMaximized) {
                window._hilbertMaxChangingUntil = 0;
                retile();
            } else if (isMaximized && Date.now() < (window._hilbertSpawnUnmaxUntil || 0)) {
                // Many apps open maximized; while a window is new, its tile wins
                TileNodeUtils.untileWindow(window, true);
                retile();
            }
        });

        on(window.outputChanged, () => this._onWindowOutputChanged(window));
        const onPlaceChanged = () => {
            if (isTiled() && !this._isRetiling) this.retileScreen(WorkspaceUtils.getWindowOutput(window));
        };
        on(window.desktopsChanged, onPlaceChanged);
        on(window.activitiesChanged, onPlaceChanged);
        on(window.minimizedChanged, () => { if (isTiled()) retile(); });

        // Snapped with KWin's own shortcuts: put it back into the grid once KWin is done with it
        const onSnapped = () => {
            if (!isTiled() || this._isRetiling || !TileNodeUtils.isSnapped(window)) return;
            if (window._lastHilbertLayout && window._lastHilbertLayout !== "floating" && !window.move) this.retileAll();
        };
        on(window.tileChanged, onSnapped);
        on(window.quickTileModeChanged, onSnapped);

        on(window.interactiveMoveResizeStarted, () => {
            const fg = window.frameGeometry;
            window._hilbertDrag = {
                resize: !!window.resize,
                output: window.output ? window.output.name : "",
                rect: { x: fg.x, y: fg.y, width: fg.width, height: fg.height }
            };
        });
        on(window.interactiveMoveResizeFinished, () => {
            const drag = window._hilbertDrag;
            if (!drag) return;
            this._setWindowTimer(window, "drop", DROP_SETTLE_MS, () => {
                window._hilbertDrag = null;
                this._finishDrag(window, drag);
            });
        });

        on(window.frameGeometryChanged, () => {
            if (this._isRetiling || window._lastHilbertLayout !== "niri-scrollable" || window._hilbertDrag) return;
            this._correctNiriExternalDrift(window);
        });
    };

    HilbertEngine.prototype._onWindowOutputChanged = function(window) {
        const previous = window._hilbertLastOutput; // By name, because the monitor itself may be gone
        const output = window.output;
        window._hilbertLastOutput = output ? output.name : "";
        const entry = this.registry.getEntry(window);
        if (!entry || !output || this._destroyed || this._areScreensSettling()) return;
        if (window._hilbertDrag) return; // Handled when it is dropped
        entry.homeOutput = output.name;
        if (this._isRetiling || entry.state !== "tiled") return;
        if (previous !== output.name) this.retileScreen(WorkspaceUtils.findScreen(previous));
        this.retileScreen(output);
    };

    // --- Mouse moves and resizes ---

    HilbertEngine.prototype._finishDrag = function(window, drag) {
        const output = WorkspaceUtils.getWindowOutput(window);
        const entry = this.registry.getEntry(window);
        if (!entry || !output || this._destroyed || this._screensSettling) return;
        entry.homeOutput = output.name;
        const changedOutput = drag.output !== output.name;
        if (changedOutput) this.retileScreen(WorkspaceUtils.findScreen(drag.output));
        if (!this._canManage(window) || entry.state !== "tiled" || this.isWindowFloating(window)) return;

        if (!WorkspaceUtils.isMaximized(window) && !window.fullScreen) {
            const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
            const layout = this.layoutManager.getActiveLayout(surfaceId);
            const edges = GeometryUtils.getEdgeDeltas(drag.rect, window.frameGeometry);
            if (drag.resize) {
                layout.resizeByEdges(window, output, this.getWindowOrder(surfaceId), edges);
            } else if (edges.left !== 0 || edges.top !== 0) {
                if (this.configManager.getGeneralSettings().dragAction === 1) {
                    print(`[Hilbert] Drag action: floating '${WorkspaceUtils.getAppName(window)}'`);
                    this.registry.setState(window, "floating", { byUser: true, keepGeometry: true });
                } else if (!changedOutput) {
                    layout.dropWindow(window, output, this.getWindowOrder(surfaceId));
                }
            }
        }
        window._hilbertWasDragged = true; // Puts it back exactly, even after a drag by a few pixels
        this.retileScreen(output);
    };

    // --- Off-screen Niri windows ---

    /**
     * KWin pulls windows back when they are off-screen, e.g. after the work area changed. Puts a
     * window of a scrolled-out Niri column back to its target, but gives up after three attempts
     * in a row rather than fight over the position.
     */
    HilbertEngine.prototype._correctNiriExternalDrift = function(window) {
        const drifted = () => {
            const target = window._hilbertLastTargetRect;
            const fg = window.frameGeometry;
            if (!target || !fg || !this._canManage(window) || this._screensSettling) return false;
            // The user sent it to another monitor, which _onWindowOutputChanged is about to handle
            const output = WorkspaceUtils.getWindowOutput(window);
            if (output.name !== window._hilbertLastOutput) return false;
            if (window._lastHilbertLayout !== "niri-scrollable" || this.registry.getState(window) !== "tiled") return false;
            // Sent to a monitor that shows another desktop, so it has no place there yet, only the old one here
            if (output.name !== window._hilbertTargetOutput) return false;
            if (WindowFilter.isSuspended(window) || WorkspaceUtils.isMaximized(window)) return false;
            if (Date.now() < (window._hilbertMaxChangingUntil || 0)) return false;
            // A different size means that the app has not caught up yet, or that it is being resized
            if (Math.abs(fg.width - target.width) > 12 || Math.abs(fg.height - target.height) > 12) return false;
            return (Math.abs(fg.x - target.x) > 4 || Math.abs(fg.y - target.y) > 4) &&
                !GeometryUtils.containsRect(output.geometry, target);
        };
        if (!drifted()) return;

        const now = Date.now();
        const sequence = window._hilbertTargetSeq;
        if (window._niriDriftSeq !== sequence || now - (window._niriDriftLastMs || 0) > 250) {
            window._niriDriftSeq = sequence;
            window._niriDriftCount = 0;
        }
        if (window._niriDriftCount >= 3) return;
        window._niriDriftCount++;
        window._niriDriftLastMs = now;

        const putBack = () => {
            const target = window._hilbertLastTargetRect;
            const wasRetiling = !!this._isRetiling;
            this._isRetiling = true;
            window.frameGeometry = GeometryUtils.toQRect(target.x, target.y, target.width, target.height);
            this._isRetiling = wasRetiling;
        };
        putBack();
        if (drifted()) {
            this._setWindowTimer(window, "niri-drift", 16, () => { if (drifted()) putBack(); });
        }
    };

    // --- Windows opening and closing ---

    HilbertEngine.prototype.handleWindowAdded = function(window) {
        if (this._destroyed || !window || !window.normalWindow) return;

        const action = this.ruleEngine.evaluateWindow(window);
        this.registry.register(window, action);
        this.connectWindowSignals(window);
        // KWin activates a new window before it announces it, so windowActivated came too early to be noted
        if (workspace.activeWindow === window) this.registry.noteActivated(window);

        // While starting or paused, windows are only tracked
        if (this._isInitializing || this.isPaused || action === "ignore") return;
        if (action === "float") {
            print(`[Hilbert] Floating '${WorkspaceUtils.getAppName(window)}' because of the window rules`);
            TileNodeUtils.untileWindow(window);
            return;
        }
        if (WindowFilter.isSuspended(window)) return;

        // By the time it gets its tile, windows that opened after it may have the focus already
        window._hilbertOpenedFrom = this.registry.findLastFocused((other) => {
            return other !== window && this.registry.getState(other) === "tiled" && other.output === window.output;
        });
        const launchDelay = this.configManager.getGeneralSettings().morphingLaunchDelay;
        if (launchDelay <= 0) {
            this.tileWindow(window, true);
            return;
        }
        window._hilbertSpawnDelayActive = true;
        this._setWindowTimer(window, "spawn", launchDelay, () => {
            window._hilbertSpawnDelayActive = false;
            this.tileWindow(window, true);
        });
    };

    HilbertEngine.prototype.handleWindowRemoved = function(window) {
        if (this._destroyed || !window) return;
        this._clearWindowTimers(window);
        this._hiddenSpawnWindows.delete(window);
        const conns = this._windowConns.get(window) || [];
        for (let i = 0; i < conns.length; i++) {
            try { conns[i].signal.disconnect(conns[i].fn); } catch (e) {}
        }
        this._windowConns.delete(window);

        const wasTiled = this.registry.getState(window) === "tiled";
        const output = WorkspaceUtils.getWindowOutput(window);
        this.registry.unregister(window);
        this.layoutManager.forgetWindow(window);
        this.windowOrderMap.forEach((order) => {
            const index = order.indexOf(window);
            if (index !== -1) order.splice(index, 1);
        });

        // The lock screen is a window too. Nothing is laid out behind it, so catch up once it is gone.
        if (this._retileAfterUnlock) {
            this._retileAfterUnlock = false;
            this.retileAll();
        }
        if (!wasTiled) return;
        if (this.animationDuration > 0) {
            this.kwinSetTimeout(() => this._fillGap(output), this.animationDuration);
        } else {
            this._fillGap(output);
        }
    };

    /**
     * Lays out a monitor after a window closed. The first gap is filled at once. If more windows close right
     * after it, the others are resized only once more at the end, instead of once for every closed window.
     */
    HilbertEngine.prototype._fillGap = function(output) {
        const now = Date.now();
        const inBurst = now - this._lastCloseMs < CLOSE_BURST_MS;
        this._lastCloseMs = now;
        if (inBurst) this.retileAll();
        else this.retileScreen(output);
    };

    /** Moves a window into its tile and makes sure that it gets there. */
    HilbertEngine.prototype.tileWindow = function(window, isNewSpawn = false) {
        if (!this._canManage(window)) return;
        const rect = window.frameGeometry;
        const initial = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };

        window._hilbertSpawnUnmaxUntil = Date.now() + 700;
        TileNodeUtils.untileWindow(window, true);
        this._retileWindowDesktops(window);

        // No tile, because the window is on a hidden desktop or in the All Floating layout
        if (!window._hilbertCellRect) return;
        const target = window._hilbertLastTargetRect;
        const isMaximized = WorkspaceUtils.isMaximized(window);
        if (!isMaximized && GeometryUtils.isNear(window.frameGeometry, target, 1, 4)) return;

        if (isNewSpawn && (isMaximized || !GeometryUtils.isNear(window.frameGeometry, target, 12, 12))) {
            this._hideUntilPlaced(window, initial);
        }
        this._watchPlacement(window);
    };

    /** Keeps a new window invisible until it is in its tile, so it does not flash up at its old size. */
    HilbertEngine.prototype._hideUntilPlaced = function(window, initial) {
        if (this._hiddenSpawnWindows.has(window)) return;
        const opacity = window.opacity > 0 ? window.opacity : 1.0;
        let settling = false;
        let onGeometryChanged = null;

        const reveal = () => {
            if (!this._hiddenSpawnWindows.has(window)) return;
            this._hiddenSpawnWindows.delete(window);
            this._cancelWindowTimer(window, "reveal");
            this._cancelWindowTimer(window, "reveal-failsafe");
            this._disconnectWindow(window, window.frameGeometryChanged, onGeometryChanged);
            if (window.opacity < 0.01) window.opacity = opacity;
        };
        onGeometryChanged = () => {
            if (WorkspaceUtils.isMaximized(window)) return;
            const fg = window.frameGeometry;
            if (GeometryUtils.isNear(fg, window._hilbertLastTargetRect, 45, 45)) {
                reveal();
            } else if (!settling && !GeometryUtils.isNear(fg, initial, 8, 8)) {
                settling = true;
                this._setWindowTimer(window, "reveal", 30, reveal);
            }
        };

        this._hiddenSpawnWindows.set(window, opacity);
        window.opacity = 0;
        this._connectWindow(window, window.frameGeometryChanged, onGeometryChanged);
        this._setWindowTimer(window, "reveal-failsafe", 180, reveal);
    };

    /**
     * Checks that a window takes on the size of its tile. An app that keeps refusing gets the size
     * it insists on as its minimum, so that the layout makes room for it.
     */
    HilbertEngine.prototype._watchPlacement = function(window) {
        if (window._hilbertStopWatching) window._hilbertStopWatching();
        const settings = this.configManager.getGeneralSettings();
        let retries = 0;
        let stableTicks = 0;
        let lastWidth = -1;
        let lastHeight = -1;
        let onGeometryChanged = null;

        const stop = () => {
            window._hilbertStopWatching = null;
            this._cancelWindowTimer(window, "placement");
            this._disconnectWindow(window, window.frameGeometryChanged, onGeometryChanged);
        };
        const isPlaced = () => !WorkspaceUtils.isMaximized(window) &&
            GeometryUtils.isNear(window.frameGeometry, window._hilbertLastTargetRect, Infinity, 35);
        const nudge = () => {
            const target = window._hilbertLastTargetRect;
            if (GeometryUtils.isNear(window.frameGeometry, target, 1, 4)) return;
            window.frameGeometry = GeometryUtils.toQRect(target.x, target.y, target.width, target.height);
        };
        const learnMinimumSize = () => {
            const fg = window.frameGeometry;
            const target = window._hilbertLastTargetRect;
            const screen = WorkspaceUtils.getWindowOutput(window).geometry;
            let learned = false;
            if (fg.width > target.width + 20 && fg.width < screen.width - 60) {
                window._hilbertMinEffectiveWidth = fg.width;
                learned = true;
            }
            if (fg.height > target.height + 20 && fg.height < screen.height - 60) {
                window._hilbertMinEffectiveHeight = fg.height;
                learned = true;
            }
            if (learned) this._setWindowTimer(window, "learned-size", 30, () => this._retileWindowDesktops(window));
        };

        const check = () => {
            if (!this._canManage(window) || this.registry.getState(window) !== "tiled" || WindowFilter.isSuspended(window)) {
                stop();
                return;
            }
            const isMaximized = WorkspaceUtils.isMaximized(window);
            if (isMaximized) TileNodeUtils.untileWindow(window, true);
            if (isPlaced()) {
                nudge();
                learnMinimumSize();
                stop();
                return;
            }

            const fg = window.frameGeometry;
            const target = window._hilbertLastTargetRect;
            if (!isMaximized) {
                stableTicks = (fg.width === lastWidth && fg.height === lastHeight) ? stableTicks + 1 : 1;
                lastWidth = fg.width;
                lastHeight = fg.height;
            }
            const tooBig = fg.width > target.width + 20 || fg.height > target.height + 20;
            const refuses = !isMaximized && retries >= 2 && stableTicks >= 3 && tooBig;
            retries++;
            if (refuses || retries >= settings.watchdogMaxRetries) {
                if (!refuses) Logger.warn("Watchdog", `'${WorkspaceUtils.getAppName(window)}' refused the size of its tile. Making room for it.`);
                learnMinimumSize();
                stop();
                return;
            }
            if (retries === 1 || retries % 3 === 0) this._retileWindowDesktops(window);
            this._setWindowTimer(window, "placement", settings.watchdogRetryDelayMs, check);
        };
        onGeometryChanged = () => {
            if (!this._canManage(window) || !isPlaced()) return;
            nudge();
            stop();
        };

        window._hilbertStopWatching = stop;
        this._connectWindow(window, window.frameGeometryChanged, onGeometryChanged);
        this._setWindowTimer(window, "placement", Math.min(80, settings.watchdogRetryDelayMs), check);
    };
}
