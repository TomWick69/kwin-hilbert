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
    if (!w) return null;
    const reg = this.engine ? this.engine.registry : null;
    const entry = reg ? reg.getEntry(w) : null;
    if (entry && entry.state === "tiled" && w._hilbertCellRect) {
        return w._hilbertCellRect;
    }
    return w.frameGeometry;
};

/**
 * Retrieves visible normal windows on the exact same screen output and virtual desktop.
 * @param {KWin.Window} basis
 * @param {boolean} [tiledOnly=false] When true, excludes floating, ignored, and maximized windows.
 * @returns {KWin.Window[]}
 */
DirectionalEngine.prototype.getWindowsInContext = function(basis, tiledOnly = false) {
    if (!basis || !basis.normalWindow) return [];
    const allWin = WorkspaceUtils.getWorkspaceWindows();
    const basisOutput = basis.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
    const currentDesktop = workspace.currentDesktop;
    const reg = this.engine ? this.engine.registry : null;

    const results = [];
    for (let i = 0; i < allWin.length; i++) {
        const w = allWin[i];
        if (!w || !w.normalWindow || w.specialWindow || w.minimized || w.lockScreen || w.splash || w.dock || w.fullScreen || w === basis) {
            continue;
        }
        if (this.engine.closingWindows && this.engine.closingWindows.has(w)) {
            continue;
        }

        if (reg) {
            const entry = reg.getEntry(w);
            if (entry && entry.state === "ignored") continue;
            if (tiledOnly) {
                if (!entry || entry.state !== "tiled") continue;
                if (typeof w.maximizeMode === "number" && w.maximizeMode !== 0) continue;
            }
        } else if (tiledOnly && typeof w.maximizeMode === "number" && w.maximizeMode !== 0) {
            continue;
        }

        if (!WorkspaceUtils.isWindowOnScreen(w, basisOutput)) continue;
        if (!WorkspaceUtils.isWindowOnDesktop(w, currentDesktop)) continue;

        results.push(w);
    }
    return results;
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
    if (this.engine && this.engine.isPaused) return;
    const basis = workspace.activeWindow;
    if (!basis || !basis.normalWindow || basis.fullScreen) return;

    const entry = this.engine.registry ? this.engine.registry.getEntry(basis) : null;
    if (entry && entry.state === "ignored") return;

    let isFloating = entry ? (entry.state === "floating") : (basis.tile === null);
    const output = basis.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
    if (!isFloating && this.engine && this.engine.layoutManager && output) {
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
        if (this.engine.layoutManager.getActiveLayoutId(surfaceId) === "floating") {
            isFloating = true;
        }
    }

    if (isFloating) {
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
        GeometryUtils.assignWindowRect(basis, { x: nx, y: ny, width: fg.width, height: fg.height });
        delete basis._hilbertCellRect;
        return;
    }

    // Do not swap a maximized window with tiled siblings
    if (typeof basis.maximizeMode === "number" && basis.maximizeMode !== 0) return;

    // Tiled window: strictly pick a TILED neighbor (never floating/ignored/maximized windows)
    const neighbor = this.getNeighborByDirection(basis, dir, true);
    if (!neighbor) return;

    let didNativeSwap = false;
    if (this.engine.layoutManager && output) {
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, workspace.currentDesktop);
        const activeLayout = this.engine.layoutManager.getActiveLayout(surfaceId);
        if (activeLayout && typeof activeLayout.swapWindows === "function" && activeLayout.swapWindows(basis, neighbor, output)) {
            didNativeSwap = true;
        }
    }

    if (didNativeSwap) {
        // Keep windowOrderMap & registry layoutPosition synchronized after native 2D/tree swaps
        if (typeof this.engine._syncSwappedOrder === "function") {
            this.engine._syncSwappedOrder(basis, neighbor);
        }
    } else if (typeof this.engine.swapWindowsInOrder === "function") {
        this.engine.swapWindowsInOrder(basis, neighbor);
    } else {
        const tmpTile = basis.tile;
        basis.tile = neighbor.tile;
        neighbor.tile = tmpTile;
    }

    if (output && typeof this.engine.retileScreen === "function") {
        this.engine.retileScreen(output);
    }
    workspace.activeWindow = basis;
};
