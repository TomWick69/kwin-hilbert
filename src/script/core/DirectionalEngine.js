// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert Core: Directional Focus and Move Engine (Hyprland / Krohnkite inspired)
 * ============================================================================
 * Implements precise spatial geometry calculations for directional focus and
 * directional window moving (swapping inside the layout tile tree).
 *
 * Strict spatial constraints enforced:
 * 1. Focus / move is strictly restricted to the CURRENT screen (output) and
 *    CURRENT virtual desktop. When reaching the edge of the monitor or desktop,
 *    switching stops completely without jumping across monitors or desktops.
 * 2. Spatial tie-breaking behavior (when multiple adjacent candidates align):
 *    - Left / Right: prioritize the above (topmost) window (geometry.y ascending).
 *    - Up / Down: prioritize the left (leftmost) window (geometry.x ascending).
 */

export function DirectionalEngine(hilbertEngine) {
    this.engine = hilbertEngine;
}


    /**
     * Checks if two ranges [aMin, aMax] and [bMin, bMax] overlap.
     */
DirectionalEngine.overlap = function(aMin, aMax, bMin, bMax) {
        return Math.max(aMin, bMin) < Math.min(aMax, bMax);
    }

    /**
     * Retrieves all visible normal windows on the exact same screen output
     * and virtual desktop as the reference window (`basis`).
     * @param {KWin.Window} basis
     * @returns {KWin.Window[]}
     */
DirectionalEngine.prototype.getWindowsInContext = function(basis) {
        if (!basis || !basis.normalWindow) return [];
        const allWin = WorkspaceUtils.getWorkspaceWindows();
        const basisOutput = basis.output || workspace.activeScreen || workspace.screens[0];
        const basisOutputName = basisOutput ? basisOutput.name : "";
        const currentDesktop = workspace.currentDesktop;

        const results = [];
        for (let i = 0; i < allWin.length; i++) {
            const w = allWin[i];
            if (!w || !w.normalWindow || w.specialWindow || w.minimized || w.lockScreen || w.splash || w === basis) {
                continue;
            }
            if (this.engine.closingWindows && this.engine.closingWindows.has(w)) {
                continue;
            }

            // Strictly check output
            if (!WorkspaceUtils.isWindowOnScreen(w, basisOutput)) continue;

            // Strictly check virtual desktop
            if (!WorkspaceUtils.isWindowOnDesktop(w, currentDesktop)) continue;

            results.push(w);
        }
        return results;
    }

    /**
     * Finds the nearest spatial neighbor in a given direction ("left", "right", "up", "down").
     * @param {KWin.Window} basis
     * @param {string} dir
     * @returns {KWin.Window|null}
     */
DirectionalEngine.prototype.getNeighborByDirection = function(basis, dir) {
        if (!basis) return null;
        const bg = basis._hilbertCellRect || basis.frameGeometry;
        if (!bg) return null;
        const candidates = this.getWindowsInContext(basis);
        if (candidates.length === 0) return null;

        const bgMaxX = bg.x + bg.width;
        const bgMaxY = bg.y + bg.height;

        let vertical = false;
        let sign = 1;
        switch (dir.toLowerCase()) {
            case "up":
                vertical = true;
                sign = -1;
                break;
            case "down":
                vertical = true;
                sign = 1;
                break;
            case "left":
                vertical = false;
                sign = -1;
                break;
            case "right":
                vertical = false;
                sign = 1;
                break;
            default:
                return null;
        }

        // Single pass classifies Stage 1 (strict directional + orthogonal overlap) and Stage 2 (strict directional)
        const overlapping = [];
        const directional = [];
        for (let i = 0; i < candidates.length; i++) {
            const w = candidates[i];
            const fg = w._hilbertCellRect || w.frameGeometry;
            if (!fg) continue;
            const fgMaxX = fg.x + fg.width;
            const fgMaxY = fg.y + fg.height;

            if (vertical) {
                const isDir = sign < 0 ? fgMaxY <= bg.y + 8 : fg.y >= bgMaxY - 8;
                if (!isDir) continue;
                const dist = sign < 0 ? Math.abs(bg.y - fgMaxY) : Math.abs(fg.y - bgMaxY);
                const item = { w: w, fg: fg, dist: dist };
                directional.push(item);
                if (DirectionalEngine.overlap(bg.x, bgMaxX, fg.x, fgMaxX)) {
                    overlapping.push(item);
                }
            } else {
                const isDir = sign < 0 ? fgMaxX <= bg.x + 8 : fg.x >= bgMaxX - 8;
                if (!isDir) continue;
                const dist = sign < 0 ? Math.abs(bg.x - fgMaxX) : Math.abs(fg.x - bgMaxX);
                const item = { w: w, fg: fg, dist: dist };
                directional.push(item);
                if (DirectionalEngine.overlap(bg.y, bgMaxY, fg.y, fgMaxY)) {
                    overlapping.push(item);
                }
            }
        }

        const pool = overlapping.length > 0 ? overlapping : directional;

        // Stage 3: Fallback for slightly overlapping or floating windows using center-point direction
        if (pool.length === 0) {
            const bgCx = bg.x + bg.width / 2.0;
            const bgCy = bg.y + bg.height / 2.0;
            let bestWin = null;
            let bestDistSq = Infinity;
            for (let i = 0; i < candidates.length; i++) {
                const w = candidates[i];
                const fg = w._hilbertCellRect || w.frameGeometry;
                if (!fg) continue;
                const fgCx = fg.x + fg.width / 2.0;
                const fgCy = fg.y + fg.height / 2.0;
                const matches = vertical
                    ? (sign < 0 ? fgCy < bgCy - 10 : fgCy > bgCy + 10)
                    : (sign < 0 ? fgCx < bgCx - 10 : fgCx > bgCx + 10);
                if (!matches) continue;
                const dx = fgCx - bgCx;
                const dy = fgCy - bgCy;
                const d2 = dx * dx + dy * dy;
                if (d2 < bestDistSq) {
                    bestDistSq = d2;
                    bestWin = w;
                }
            }
            return bestWin;
        }

        // Find closest edge distance and tie-break in one pass without sorting allocations:
        // Left / Right -> prioritize topmost (y ascending); Up / Down -> prioritize leftmost (x ascending)
        let minEdgeDist = Infinity;
        for (let i = 0; i < pool.length; i++) {
            if (pool[i].dist < minEdgeDist) minEdgeDist = pool[i].dist;
        }

        let best = null;
        let bestTie = Infinity;
        for (let i = 0; i < pool.length; i++) {
            const item = pool[i];
            if (Math.abs(item.dist - minEdgeDist) <= 24) {
                const tie = vertical ? (item.fg.x || 0) : (item.fg.y || 0);
                if (tie < bestTie) {
                    bestTie = tie;
                    best = item.w;
                }
            }
        }

        return best;
    }

    /**
     * Focuses the adjacent window in the specified direction.
     * Restricts focus strictly to the current output and virtual desktop.
     * @param {string} dir "left", "right", "up", "down"
     */
DirectionalEngine.prototype.focusDirection = function(dir) {
        const basis = workspace.activeWindow;
        if (!basis || !basis.normalWindow) return;

        const neighbor = this.getNeighborByDirection(basis, dir);
        if (neighbor) {
            workspace.activeWindow = neighbor;
        }
    }

    /**
     * Moves (swaps) the focused window in the specified direction.
     * For floating windows, nudges spatial geometry by 60px.
     * For tiled windows, swaps positions with the adjacent neighbor and retiles instantly.
     * @param {string} dir "left", "right", "up", "down"
     */
DirectionalEngine.prototype.moveDirection = function(dir) {
        const basis = workspace.activeWindow;
        if (!basis || !basis.normalWindow) return;

        const entry = this.engine.registry ? this.engine.registry.getEntry(basis) : null;
        let isFloating = entry ? (entry.state === "floating") : (basis.tile === null);
        if (!isFloating && this.engine && this.engine.layoutManager && typeof WorkspaceUtils !== "undefined") {
            const surfaceId = WorkspaceUtils.computeSurfaceId(basis.output, workspace.currentDesktop);
            if (this.engine.layoutManager.getActiveLayoutId(surfaceId) === "floating") {
                isFloating = true;
            }
        }

        if (isFloating) {
            // Nudge floating geometry
            const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function") ? this.engine.configManager.getGeneralSettings() : {};
            const step = (typeof gen.moveStep === "number") ? gen.moveStep : 60;
            const fg = basis.frameGeometry;
            if (!fg) return;
            let nx = fg.x;
            let ny = fg.y;
            switch (dir.toLowerCase()) {
                case "left":  nx -= step; break;
                case "right": nx += step; break;
                case "up":    ny -= step; break;
                case "down":  ny += step; break;
            }
            if (typeof WorkspaceUtils !== "undefined") {
                GeometryUtils.assignWindowRect(basis, { x: nx, y: ny, width: fg.width, height: fg.height });
            } else {
                basis.frameGeometry = { x: nx, y: ny, width: fg.width, height: fg.height };
            }
            return;
        }

        // Tiled window: find neighbor and swap
        const neighbor = this.getNeighborByDirection(basis, dir);
        if (!neighbor) {
            return;
        }

        let didNativeSwap = false;
        const output = basis.output || workspace.activeScreen || workspace.screens[0];
        
        if (typeof this.engine.layoutManager !== "undefined" && typeof WorkspaceUtils !== "undefined") {
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
            const activeLayout = this.engine.layoutManager.getActiveLayout(surfaceId);
            if (activeLayout && typeof activeLayout.swapWindows === "function" && activeLayout.swapWindows(basis, neighbor, output)) {
                didNativeSwap = true;
            }
        }

        if (!didNativeSwap) {
            if (typeof this.engine.swapWindowsInOrder === "function") {
                this.engine.swapWindowsInOrder(basis, neighbor);
            } else {
                const tmpTile = basis.tile;
                basis.tile = neighbor.tile;
                neighbor.tile = tmpTile;
            }
        }

        if (output && typeof this.engine.retileScreen === "function") {
            this.engine.retileScreen(output);
        }
        workspace.activeWindow = basis;
    }
