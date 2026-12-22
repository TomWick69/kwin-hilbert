// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert Base Layout Engine Interface
 * ============================================================================
 * All Hilbert layout engines (Dwindle, Niri Scrollable, Master-Stack, Floating)
 * extend this abstract base class.
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export class LayoutEngine {
    /**
     * @param {string} id Unique layout identifier (e.g., "dwindle", "niri-scrollable")
     * @param {string} name Human-readable layout display name
     */
    constructor(id, name) {
        this.id = id;
        this.name = name;
        this.engine = null; // Set by LayoutManager.registerLayout()
    }

    // --- Shared helpers ---

    getSettings() {
        return this.engine.configManager.getGeneralSettings();
    }

    getGaps() {
        return this.engine.configManager.getGapsForLayout(this.id);
    }

    /** Usable monitor area inside the outer gaps. */
    getSafeArea(output, sampleWindow = null) {
        return GeometryUtils.computeSafeArea(WorkspaceUtils.getUsableArea(output, sampleWindow), this.getGaps());
    }

    // --- Layout interface ---

    /**
     * Positions the windows of one surface (monitor + desktop).
     * @param {KWin.Tile} rootTile Root C++ Tile canvas for the output
     * @param {KWin.Window[]} windows Visible tiled windows, in order
     * @param {KWin.Output} output Physical monitor output
     * @param {string} surfaceId Key for the state kept for this surface
     * @param {KWin.Window[]} away Windows that are not visible now but keep their place (see WindowFilter)
     */
    applyLayout(rootTile, windows, output, surfaceId, away) {
        throw new Error(`[LayoutEngine] applyLayout() must be implemented by subclass ${this.name}`);
    }

    /**
     * The user resized a tiled window with the mouse.
     * @param {{left: number, top: number, right: number, bottom: number}} edges How far each edge moved, in pixels
     */
    resizeByEdges(window, output, windows, edges) {}

    /**
     * The user dropped a tiled window at a new position. Reorders the windows if it was dropped onto another one.
     */
    dropWindow(window, output, windows) {}

    /**
     * Resizes a window by keyboard.
     * @param {"left"|"right"|"up"|"down"} dir "right" and "down" grow the window, "left" and "up" shrink it
     * @returns {boolean} True if a retile is needed
     */
    resizeWindow(window, dir, step, output) {
        return false;
    }

    /**
     * Optional hook for layout-specific custom actions (e.g. Niri consume/expel).
     * @returns {boolean} True if the layout handled it and requires a retile.
     */
    handleCustomAction(action, window, output) {
        return false;
    }

    /**
     * Optional hook to allow layouts to natively handle window swaps (e.g. 2D grids)
     * @returns {boolean} True if the layout handled it natively, false to fallback to flat array swapping
     */
    swapWindows(winA, winB, output) {
        return false;
    }

    /**
     * Seats the windows in the given order, keeping the shape and sizes of the layout.
     * Called when a surface switches to this layout, so an order made in one layout carries over to the next.
     */
    adoptOrder(surfaceId, windows) {}

    /** Drops every reference to a closed window. */
    forgetWindow(window) {}

    /**
     * Every Map of this layout that is keyed by surface ID, so they can be migrated together.
     * @returns {Map<string, any>[]}
     */
    getSurfaceMaps() {
        return [];
    }
}
