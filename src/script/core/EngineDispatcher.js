// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";

export function applyEngineDispatcher(HilbertEngine) {
    HilbertEngine.prototype._retileWindowDesktops = function(window) {
        if (!window || this.isPaused || this._destroyed) return;
        const output = window.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
        if (!output) return;
        const curDesktop = workspace.currentDesktop;
        if (!curDesktop) return;
        if (WorkspaceUtils.isWindowOnDesktop(window, curDesktop) || !window.desktops || window.desktops.length === 0) {
            this.retileSurface(output, curDesktop);
        }
    };

    HilbertEngine.prototype.retileSurface = function(output, desktop, ignoreWin = null) {
        if (!output || !desktop || this._destroyed || this.isPaused) return;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);

        if (!this._isRetilingSurface) this._isRetilingSurface = new Set();
        if (!this._pendingRetileSurfaces) this._pendingRetileSurfaces = new Map();
        if (this._isRetilingSurface.has(surfaceId)) {
            this._pendingRetileSurfaces.set(surfaceId, { output: output, desktop: desktop, ignoreWin: ignoreWin });
            return;
        }
        this._isRetilingSurface.add(surfaceId);
        const prevRetiling = !!this._isRetiling;
        this._isRetiling = true;

        try {
            this._retileSurfaceInternal(output, desktop, ignoreWin);
        } catch (e) {
            print(`[Hilbert] CRASH in _retileSurfaceInternal: ${e}\n${e.stack}`);
        } finally {
            this._isRetiling = prevRetiling;
            this._isRetilingSurface.delete(surfaceId);

            // Correct any synchronous KWin keepInArea(100px) pull-back on offscreen Niri columns now that _isRetiling is cleared
            if (!prevRetiling && this._pendingNiriDriftWindows && this._pendingNiriDriftWindows.length > 0) {
                const drifted = this._pendingNiriDriftWindows;
                this._pendingNiriDriftWindows = [];
                for (let i = 0; i < drifted.length; i++) {
                    const w = drifted[i];
                    if (w && w._hilbertLastTargetRect && w.frameGeometry && typeof this._correctNiriExternalDrift === "function") {
                        this._correctNiriExternalDrift(w, w._hilbertLastTargetRect, w.frameGeometry);
                    }
                }
            }

            if (this._pendingRetileSurfaces && this._pendingRetileSurfaces.has(surfaceId)) {
                const pending = this._pendingRetileSurfaces.get(surfaceId);
                this._pendingRetileSurfaces.delete(surfaceId);
                const self = this;
                this.kwinSetTimeout(() => {
                    if (!self._destroyed) {
                        self.retileSurface(pending.output, pending.desktop, pending.ignoreWin);
                    }
                }, 16);
            }
        }
    };

    HilbertEngine.prototype.retileScreen = function(output, ignoreWin = null) {
        if (this.isPaused || this._destroyed) return;
        if (!output) {
            output = workspace.activeScreen || (workspace.screens && workspace.screens.length > 0 ? workspace.screens[0] : null);
        }
        if (!output) return;

        const curDesktop = workspace.currentDesktop;
        if (curDesktop) {
            this.retileSurface(output, curDesktop, ignoreWin);
        }
    };

    HilbertEngine.prototype.retileAll = function(ignoreWin = null) {
        if (this.isPaused || this._destroyed) return;
        // Always update latest ignoreWin so subsequent callers within the 16ms debounce window are never silently dropped
        this._pendingRetileAllIgnoreWin = ignoreWin;
        if (!this._retileDebounce) {
            this._retileDebounce = true;
            const self = this;
            this._retileDebounceTimer = this.kwinSetTimeout(() => {
                self._retileDebounceTimer = null;
                const latestIgnore = self._pendingRetileAllIgnoreWin;
                self._pendingRetileAllIgnoreWin = null;
                try {
                    const screens = workspace.screens;
                    if (!screens) return;
                    for (let i = 0; i < screens.length; i++) {
                        self.retileScreen(screens[i], latestIgnore);
                    }
                } finally {
                    self._retileDebounce = false;
                }
            }, 16);
        }
    };

    HilbertEngine.prototype.retileAllScreens = HilbertEngine.prototype.retileAll;

    HilbertEngine.prototype.forceRetileImmediate = function() {
        if (this.isPaused || this._destroyed) return;
        const screens = workspace.screens;
        if (!screens) return;
        for (let i = 0; i < screens.length; i++) {
            this.retileScreen(screens[i]);
        }
    };
}
