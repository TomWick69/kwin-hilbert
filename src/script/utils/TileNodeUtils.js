// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export const DIRECTION_HORIZONTAL = 0;
export const DIRECTION_VERTICAL = 1;

export const TileNodeUtils = {};

TileNodeUtils.splitTile = function(tile, direction) {
        if (!tile) return;
        tile.split(direction);
    }

    /**
     * Collects all leaf tiles (tiles with no children) under a root or parent tile.
     * @param {KWin.Tile} tile Root or parent tile
     * @returns {KWin.Tile[]} Array of leaf tiles
     */
TileNodeUtils.getLeafTiles = function(tile) {
        if (!tile) return [];
        if (!tile.isLayout || !tile.childTiles || tile.childTiles.length === 0) {
            return [tile];
        }

        const leaves = [];
        for (const child of tile.childTiles) {
            const childLeaves = TileNodeUtils.getLeafTiles(child);
            for (let i = 0; i < childLeaves.length; i++) {
                leaves.push(childLeaves[i]);
            }
        }
        return leaves;
    }

    /**
     * Resets a root tile by removing all child splits so layout engines can rebuild cleanly.
     * @param {KWin.Tile} rootTile
     */
TileNodeUtils.resetRootTile = function(rootTile) {
        if (!rootTile || !rootTile.childTiles) return;
        // In KWin Plasma 6, removing child tiles or resetting can be done by iteratively
        // removing children or re-initializing the root tile structure.
        while (rootTile.childTiles.length > 0) {
            const child = rootTile.childTiles[rootTile.childTiles.length - 1];
            if (typeof rootTile.removeChild === "function") {
                rootTile.removeChild(child);
            } else {
                break;
            }
        }
    }

    /**
     * Safe assignment of a window to a specific tile node.
     * Setting `window.tile = null` untiles/floats the window.
     * @param {KWin.Window} window
     * @param {KWin.Tile|null} tile
     */
TileNodeUtils.assignWindowToTile = function(window, tile) {
        if (!window || !window.normalWindow) return;
        if (window.tile !== tile) {
            window.tile = tile;
        }
        if (tile && tile.absoluteGeometry) {
            window.frameGeometry = tile.absoluteGeometry;
        }
    }

    /**
     * Floats a window by detaching it from any KWin tile.
     * @param {KWin.Window} window
     */
TileNodeUtils.untileWindow = function(window, unmaximize = true) {
        if (!window) return;
        if (unmaximize) {
            const maxMode = window.maximizeMode;
            if (typeof maxMode === "number" && maxMode !== 0 && typeof window.setMaximize === "function") {
                try { window.setMaximize(false, false); } catch (e) {}
            }
        }
        if (window.tile !== null) {
            window.tile = null;
        }
        const qtm = window.quickTileMode;
        if (typeof qtm !== "undefined" && qtm !== 0) {
            window.quickTileMode = 0; // QuickTileFlag.None
        }
    }

    /**
     * Centers and resizes a floating window to an optimal size (or app preferred dimensions)
     * right in the middle of the screen without taking up the entire screen or being too small.
     * @param {KWin.Window} window
     * @param {Object} [savedGeometry]
     */
TileNodeUtils.getLongestEdgeDirection = function(tile) {
        if (!tile || !tile.relativeGeometry) return DIRECTION_HORIZONTAL;
        const geom = tile.relativeGeometry;
        return geom.width >= geom.height ? DIRECTION_HORIZONTAL : DIRECTION_VERTICAL;
    }

    /**
     * Universal drag-and-drop array swapper for layouts based on Registry layoutPositions.
     * Checks if the dropped window's center coordinates fall within the bounds of another window.
     * If so, swaps their layoutPosition in the registry.
     * @returns {boolean} true if a swap occurred
     */
