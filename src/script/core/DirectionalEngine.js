// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert Core: Directional Focus and Move Engine (Hyprland / Krohnkite inspired)
 * ============================================================================
 * Spatial geometry calculations for directional focus and window swapping.
 * Strictly restricted to the current screen output and virtual desktop.
 */

import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

export function DirectionalEngine(hilbertEngine) {
    this.engine = hilbertEngine;
}

DirectionalEngine.overlap = function(aMin, aMax, bMin, bMax) {
    return Math.max(aMin, bMin) < Math.min(aMax, bMax);
};

DirectionalEngine.prototype._getWindowRect = function(w) {
    return (this.engine.registry.getState(w) === "tiled" && w._hilbertCellRect) || w.frameGeometry;
};

/**
 * Retrieves the other visible windows on the same monitor and the desktop it is showing.
 * @param {KWin.Window} basis
 * @param {boolean} [tiledOnly=false] When true, only windows that are in the grid right now.
 * @returns {KWin.Window[]}
 */
DirectionalEngine.prototype.getWindowsInContext = function(basis, tiledOnly = false) {
    const output = WorkspaceUtils.getWindowOutput(basis);
    if (tiledOnly) {
        return this.engine.getWindowOrder(WorkspaceUtils.getCurrentSurfaceId(output)).filter((w) => w !== basis);
    }
    const desktop = WorkspaceUtils.getCurrentDesktop(output);
    const registry = this.engine.registry;
    return WorkspaceUtils.getWorkspaceWindows().filter((w) => {
        return w && w !== basis && registry.getState(w) !== "ignored" && !w.minimized && !w.fullScreen &&
            WorkspaceUtils.isWindowOnScreen(w, output) && WorkspaceUtils.isWindowOnDesktop(w, desktop) &&
            WorkspaceUtils.isWindowOnCurrentActivity(w);
    });
};

DirectionalEngine.prototype.getNeighborByDirection = function(basis, dir, tiledOnly = false) {
    if (!basis) return null;
    const bg = this._getWindowRect(basis);
    if (!bg) return null;
    const candidates = this.getWindowsInContext(basis, tiledOnly);
    if (candidates.length === 0) return null;

    const bgMaxX = bg.x + bg.width;
    const bgMaxY = bg.y + bg.height;

    let vertical = false;
    let sign = 1;
    switch (dir.toLowerCase()) {
        case "up":    vertical = true;  sign = -1; break;
        case "down":  vertical = true;  sign = 1;  break;
        case "left":  vertical = false; sign = -1; break;
        case "right": vertical = false; sign = 1;  break;
        default:      return null;
    }

    const overlapping = [];
    const directional = [];
    for (let i = 0; i < candidates.length; i++) {
        const w = candidates[i];
        const fg = this._getWindowRect(w);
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

    if (pool.length === 0) {
        const bgCx = bg.x + bg.width / 2.0;
        const bgCy = bg.y + bg.height / 2.0;
        let bestWin = null;
        let bestDistSq = Infinity;
        for (let i = 0; i < candidates.length; i++) {
            const w = candidates[i];
            const fg = this._getWindowRect(w);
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
};

DirectionalEngine.prototype.focusDirection = function(dir) {
    const basis = workspace.activeWindow;
    if (!basis || !basis.normalWindow) return;

    const neighbor = this.getNeighborByDirection(basis, dir, false);
    if (neighbor) {
        workspace.activeWindow = neighbor;
    }
};

DirectionalEngine.prototype.moveDirection = function(dir) {
    if (this.engine.isPaused) return;
    const basis = workspace.activeWindow;
    if (!basis || !basis.normalWindow || basis.fullScreen || WorkspaceUtils.isMaximized(basis)) return;
    if (this.engine.registry.getState(basis) === "ignored") return;

    if (this.engine.isWindowFloating(basis)) {
        const step = this.engine.configManager.getGeneralSettings().moveStep;
        const fg = basis.frameGeometry;
        const dx = dir === "left" ? -step : (dir === "right" ? step : 0);
        const dy = dir === "up" ? -step : (dir === "down" ? step : 0);
        GeometryUtils.placeFloatingWindow(basis, { x: fg.x + dx, y: fg.y + dy, width: fg.width, height: fg.height });
        return;
    }

    // Tiled windows only swap with each other
    const neighbor = this.getNeighborByDirection(basis, dir, true);
    if (neighbor && this.engine.swapWindows(basis, neighbor)) workspace.activeWindow = basis;
};
