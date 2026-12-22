// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";

const RETILE_DEBOUNCE_MS = 16;
const SCREEN_SETTLE_MS = 300; // Quiet time after a monitor change before windows are laid out
const SCREEN_RECHECK_MS = 150;
const SCREEN_RECHECKS = 5;

export function applyEngineDispatcher(HilbertEngine) {
    HilbertEngine.prototype._canRetile = function() {
        return !this._destroyed && !this.isPaused && !this._screensSettling;
    };

    /** Lays out the desktop shown on a monitor. */
    HilbertEngine.prototype.retileScreen = function(output) {
        if (!output || !this._canRetile()) return;
        const desktop = WorkspaceUtils.getCurrentDesktop(output);
        if (!desktop) return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);

        // Moving windows can trigger signals that ask for another retile of the same surface: do it afterwards
        if (this._retilingSurfaces.has(surfaceId)) {
            this.retileAll();
            return;
        }
        this._retilingSurfaces.add(surfaceId);
        const wasRetiling = !!this._isRetiling;
        this._isRetiling = true;
        try {
            this._retileSurfaceInternal(output, desktop, surfaceId);
        } catch (e) {
            print(`[Hilbert] CRASH in _retileSurfaceInternal: ${e}\n${e.stack}`);
        } finally {
            this._isRetiling = wasRetiling;
            this._retilingSurfaces.delete(surfaceId);
        }
        if (!wasRetiling) this._fixDriftedNiriWindows();
    };

    /** Moves off-screen Niri windows out again that KWin pulled back into view while they were being placed. */
    HilbertEngine.prototype._fixDriftedNiriWindows = function() {
        const drifted = this._pendingNiriDriftWindows;
        if (drifted.length === 0) return;
        this._pendingNiriDriftWindows = [];
        for (let i = 0; i < drifted.length; i++) this._correctNiriExternalDrift(drifted[i]);
    };

    /** Lays out the surface a window is on, if that surface is visible. */
    HilbertEngine.prototype._retileWindowDesktops = function(window) {
        const output = WorkspaceUtils.getWindowOutput(window);
        if (output && WorkspaceUtils.isWindowOnDesktop(window, WorkspaceUtils.getCurrentDesktop(output))) {
            this.retileScreen(output);
        }
    };

    HilbertEngine.prototype.forceRetileImmediate = function() {
        const screens = workspace.screens;
        for (let i = 0; i < screens.length; i++) this.retileScreen(screens[i]);
    };

    /** Lays out all monitors shortly. Calls in quick succession are merged into one. */
    HilbertEngine.prototype.retileAll = function() {
        if (this._retileTimer || !this._canRetile()) return;
        this._retileTimer = this.kwinSetTimeout(() => {
            this._retileTimer = null;
            this.forceRetileImmediate();
        }, RETILE_DEBOUNCE_MS);
    };

    // --- Monitor changes ---

    /**
     * True while KWin is still handing windows to their monitors after a monitor was added, removed or changed.
     * That happens step by step and partly asynchronously, so tiling in the middle of it would pin
     * windows to the wrong monitor.
     */
    HilbertEngine.prototype._areScreensSettling = function() {
        const signature = WorkspaceUtils.getScreenSignature();
        if (signature !== this._screenSignature) this._settleScreens();
        return this._screensSettling;
    };

    /** Holds all tiling until the monitors are quiet, then brings every window back to its own monitor. */
    HilbertEngine.prototype._settleScreens = function() {
        this._screenSignature = WorkspaceUtils.getScreenSignature();
        if (this.isPaused || this._destroyed) return;
        this._screensSettling = true;
        this.kwinClearTimeout(this._screenTimer);
        this._screenTimer = this.kwinSetTimeout(() => this._sendWindowsHome(SCREEN_RECHECKS), SCREEN_SETTLE_MS);
    };

    HilbertEngine.prototype._sendWindowsHome = function(checksLeft) {
        this._screenTimer = null;
        let moving = false;
        this.registry.windows.forEach((entry, window) => {
            const home = entry.state === "tiled" ? WorkspaceUtils.findScreen(entry.homeOutput) : null;
            if (!home || !window.output || window.output.name === home.name) return;
            if (checksLeft > 0) {
                workspace.sendClientToScreen(window, home);
                moving = true;
            } else {
                entry.homeOutput = window.output.name;
            }
        });
        if (moving) {
            this._screenTimer = this.kwinSetTimeout(() => this._sendWindowsHome(checksLeft - 1), SCREEN_RECHECK_MS);
            return;
        }
        this._screensSettling = false;
        this.forceRetileImmediate();
    };
}
