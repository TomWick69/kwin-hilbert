// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: All-Floating Layout Engine
 * ============================================================================
 * Places windows that arrive on the surface, and never touches them again.
 * A window that floated before returns to where it was; new ones are cascaded.
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { TileNodeUtils } from "../utils/TileNodeUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class FloatingLayout extends LayoutEngine {
    constructor() {
        super("floating", "All Floating");
        this.cascadeIndices = new Map(); // surfaceId -> number of windows cascaded so far
    }

    getSurfaceMaps() {
        return [this.cascadeIndices];
    }

    applyLayout(rootTile, windows, output, surfaceId, away = []) {
        const arrivals = windows.filter((window) => window._lastHilbertLayout !== this.id);
        if (arrivals.length === windows.length) this.cascadeIndices.delete(surfaceId);
        if (arrivals.length === 0) return;

        const cascadeOffset = this.getSettings().floatingCascadeOffset;
        let index = this.cascadeIndices.get(surfaceId) || 0;
        for (let i = 0; i < arrivals.length; i++) {
            const window = arrivals[i];
            const saved = this.engine.registry.getEntry(window).floatingGeometry;
            TileNodeUtils.untileWindow(window, false);
            GeometryUtils.centerAndOptimizeFloatingWindow(window, saved, output, index * cascadeOffset);
            if (!saved || !saved.placed) index++;
        }
        this.cascadeIndices.set(surfaceId, index);
    }
}
