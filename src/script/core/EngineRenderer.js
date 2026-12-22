// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { WindowFilter } from "../utils/WindowFilter.js";

export function applyEngineRenderer(HilbertEngine) {
    /** Lays out the desktop a monitor is showing. Call retileScreen() instead, which guards against re-entry. */
    HilbertEngine.prototype._retileSurfaceInternal = function(output, desktop, surfaceId) {
        const found = WindowFilter.collectSurfaceWindows(output, desktop, this);
        if (!found) {
            this._retileAfterUnlock = true;
            return;
        }

        const registry = this.registry;
        const windows = registry.sortWindows(found.tiled);
        this.windowOrderMap.set(surfaceId, windows);

        const layoutId = this.layoutManager.getActiveLayoutId(surfaceId);
        let rootTile = null;
        if (windows.length > 0) {
            rootTile = this._getRootTile(output, desktop);
            const padding = this.configManager.getGapsForLayout(layoutId).innerHoriz;
            if (rootTile && rootTile.padding !== padding) rootTile.padding = padding;
        }
        if (layoutId !== "floating") {
            for (let i = 0; i < windows.length; i++) {
                if (windows[i]._lastHilbertLayout === "floating") registry.rememberFloatingGeometry(windows[i]);
            }
        }

        this.layoutManager.getLayout(layoutId).applyLayout(rootTile, windows, output, surfaceId, found.away);
        for (let i = 0; i < windows.length; i++) windows[i]._lastHilbertLayout = layoutId;
    };

    HilbertEngine.prototype._getRootTile = function(output, desktop) {
        try {
            return workspace.rootTile(output, desktop) || null;
        } catch (e) {
            return null;
        }
    };

    /** Windows laid out on a surface, in order. */
    HilbertEngine.prototype.getWindowOrder = function(surfaceId) {
        const order = this.windowOrderMap.get(surfaceId);
        return order ? order.slice() : [];
    };

    HilbertEngine.prototype.setWindowOrder = function(surfaceId, windows) {
        this.windowOrderMap.set(surfaceId, windows.slice());
        this.registry.applyOrder(windows);
    };
}
