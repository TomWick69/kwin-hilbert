// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: All-Floating Layout Engine
 * ============================================================================
 * Untiles all windows on the current surface and positions newly floating
 * windows using bounded, progressive cascade offsets (including newly spawned
 * windows while already in Floating layout).
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class FloatingLayout extends LayoutEngine {
    constructor() {
        super("floating", "All Floating");
        this.cascadeIndices = new Map();
    }

    applyLayout(rootTile, windows, output, surfaceId = null) {
        const key = surfaceId || WorkspaceUtils.computeSurfaceId(output, typeof workspace !== "undefined" ? workspace.currentDesktop : null);
        if (!windows || windows.length === 0) {
            this.cascadeIndices.delete(key);
            return;
        }

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
            ? this.engine.configManager.getGeneralSettings() : {};
        const rawOffset = gen.floatingCascadeOffset;
        const cascadeOffset = (typeof rawOffset === "number" && isFinite(rawOffset) && rawOffset >= 0) ? rawOffset : 32;

        // If switching the whole surface into Floating, start cascade from 0;
        // if already in Floating and new windows spawn, continue progressive cascade index so new spawns don't stack identically.
        let anyAlreadyFloating = false;
        for (let i = 0; i < windows.length; i++) {
            if (windows[i] && windows[i]._lastHilbertLayout === "floating") {
                anyAlreadyFloating = true;
                break;
            }
        }

        let cascadeIdx = anyAlreadyFloating ? (this.cascadeIndices.get(key) || 0) : 0;

        for (let i = 0; i < windows.length; i++) {
            const window = windows[i];
            if (!window) continue;
            TileNodeUtils.untileWindow(window, false);
            delete window._hilbertCellRect;
            if (window._lastHilbertLayout !== "floating") {
                let savedGeo = null;
                try {
                    if (this.engine && this.engine.registry && this.engine.registry.windows) {
                        const entry = this.engine.registry.windows.get(window);
                        if (entry && entry.floatingGeometry) savedGeo = entry.floatingGeometry;
                    }
                } catch (e) {}
                GeometryUtils.centerAndOptimizeFloatingWindow(window, savedGeo, cascadeIdx * cascadeOffset);
                cascadeIdx++;
            }
        }

        this.cascadeIndices.set(key, cascadeIdx);
    }
}
