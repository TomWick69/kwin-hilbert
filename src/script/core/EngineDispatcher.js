// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";

export function applyEngineDispatcher(HilbertEngine) {
    HilbertEngine.prototype._retileWindowDesktops = function(window) {
        if (!window || this.isPaused || this._destroyed) return;
        const output = window.output || workspace.activeScreen || workspace.screens[0];
        if (!output) return;
        const curDesktop = workspace.currentDesktop;
        if (!curDesktop) return;
        if (WorkspaceUtils.isWindowOnDesktop(window, curDesktop) || !window.desktops || window.desktops.length === 0) {
            this.retileSurface(output, curDesktop);
        }
    }

    HilbertEngine.prototype.retileSurface = function(output, desktop, ignoreWin = null) {
        if (!output || !desktop || this._destroyed) return;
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
    }

    HilbertEngine.prototype.retileScreen = function(output, ignoreWin = null) {
        if (!output) {
            output = workspace.activeScreen || (workspace.screens && workspace.screens.length > 0 ? workspace.screens[0] : null);
        }
        if (!output) return;

        // Only retile the active virtual desktop; background desktops retile instantaneously on currentDesktopChanged
        const curDesktop = workspace.currentDesktop;
        if (curDesktop) {
            this.retileSurface(output, curDesktop, ignoreWin);
        }
    }

    HilbertEngine.prototype.retileAll = function(ignoreWin = null) {
        if (this.isPaused || this._destroyed) return;
        if (!this._retileDebounce) {
            this._retileDebounce = true;
            const self = this;
            this._retileDebounceTimer = this.kwinSetTimeout(() => {
                self._retileDebounceTimer = null;
                try {
                    const screens = workspace.screens;
                    if (!screens) return;
                    for (let i = 0; i < screens.length; i++) {
                        self.retileScreen(screens[i], ignoreWin);
                    }
                } finally {
                    self._retileDebounce = false;
                }
            }, 16);
        }
    }

    HilbertEngine.prototype.retileAllScreens = HilbertEngine.prototype.retileAll;

    HilbertEngine.prototype.forceRetileImmediate = function() {
        if (this.isPaused || this._destroyed) return;
        const screens = workspace.screens;
        if (!screens) return;
        for (let i = 0; i < screens.length; i++) {
            this.retileScreen(screens[i]);
        }
    }
}
