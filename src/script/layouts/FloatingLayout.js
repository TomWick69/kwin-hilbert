// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: All-Floating Layout Engine
 * ============================================================================
 * Disables tiling for all windows on the current monitor/workspace by setting
 * `window.tile = null`. Allows full unconstrained window dragging and resizing.
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class FloatingLayout extends LayoutEngine {
    constructor() {
        super("floating", "All Floating");
    }

    /**
     * @param {KWin.Tile} rootTile
     * @param {KWin.Window[]} windows
     * @param {KWin.Output} output
     */
    applyLayout(rootTile, windows, output) {
        if (!windows) return;
        let staggerCount = 0;
        for (const window of windows) {
            TileNodeUtils.untileWindow(window);
            if (window._lastHilbertLayout !== "floating") {
                let savedGeo = null;
                try {
                    if (this.engine && this.engine.registry && this.engine.registry.windows) {
                        const entry = this.engine.registry.windows.get(window);
                        if (entry && entry.floatingGeometry) savedGeo = entry.floatingGeometry;
                    }
                } catch (e) {}
                const cascadeOffset = this.engine && this.engine.configManager ? (this.engine.configManager.config.general.floatingCascadeOffset || 32) : 32;
                GeometryUtils.centerAndOptimizeFloatingWindow(window, savedGeo, staggerCount * cascadeOffset);
                staggerCount++;
            }
        }
    }
}
