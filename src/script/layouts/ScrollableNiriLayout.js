// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Scrollable Columns Layout Engine (Niri style)
 * ============================================================================
 * An endless strip of columns seen through the monitor as a sliding viewport.
 * NiriGrid holds the columns, NiriViewport the width and scroll math.
 * KWin cannot clip a window at a monitor's edge, so on a side with another
 * monitor a column is narrowed to the part that fits, or parked out of sight.
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { NiriGrid } from "./niri/NiriGrid.js";
import { NiriViewport } from "./niri/NiriViewport.js";

const NIRI_MIN_VISIBLE_WIDTH = 160; // A narrower strip of a column is parked instead of shown
const NIRI_PARK_DISTANCE = 100; // Keeps the shadow of a parked window off the monitor

function rectsOverlap(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export class ScrollableNiriLayout extends LayoutEngine {
    constructor() {
        super("niri-scrollable", "Scrollable Columns (Niri)");
        this.gridStates = new Map(); // surfaceId -> NiriGrid
        this.scrollOffsets = new Map(); // surfaceId -> pixels
        this._manualScrollTargets = new Map(); // surfaceId -> { col, scrollPx }, used by the next layout pass
    }

    getSurfaceMaps() {
        return [this.gridStates, this.scrollOffsets];
    }

    _getWidthSettings() {
        const gen = this.getSettings();
        const mode = gen.niriSizingMode;
        if (mode === 0) return { sizingMode: 0, widthOne: 1.0, widthTwo: 0.5, widthThree: 0.4 };
        if (mode === 1) return { sizingMode: 1, widthOne: 0.65, widthTwo: 0.5, widthThree: 0.4 };
        return {
            sizingMode: 2,
            widthOne: gen.niriWidthOne / 100,
            widthTwo: gen.niriWidthTwo / 100,
            widthThree: gen.niriWidthThree / 100
        };
    }

    _findActiveColumn(columns) {
        const active = workspace.activeWindow;
        return active ? columns.findIndex((col) => col.visible.indexOf(active) !== -1) : -1;
    }

    // --- Staying on the own monitor ---

    /** True if KWin would show any part of this column on another monitor, or count it as being there. */
    _reachesOtherScreen(x, width, safeArea, output) {
        const screens = workspace.screens;
        const column = { x: x, y: safeArea.y, width: width, height: safeArea.height };
        for (let i = 0; i < screens.length; i++) {
            if (screens[i].name !== output.name && rectsOverlap(column, screens[i].geometry)) return true;
        }
        const centerX = x + width / 2;
        return WorkspaceUtils.getNearestScreen(centerX, safeArea.y).name !== output.name ||
            WorkspaceUtils.getNearestScreen(centerX, safeArea.y + safeArea.height).name !== output.name;
    }

    /** Finds a place next to the monitor where a window is invisible but still belongs to it, or null. */
    _findParkingSpot(width, height, output) {
        const geo = output.geometry;
        const midX = geo.x + Math.floor((geo.width - width) / 2);
        const midY = geo.y + Math.floor((geo.height - height) / 2);
        const spots = [
            { x: midX, y: geo.y + geo.height + NIRI_PARK_DISTANCE },
            { x: midX, y: geo.y - height - NIRI_PARK_DISTANCE },
            { x: geo.x - width - NIRI_PARK_DISTANCE, y: midY },
            { x: geo.x + geo.width + NIRI_PARK_DISTANCE, y: midY }
        ];
        const screens = workspace.screens;
        for (let i = 0; i < spots.length; i++) {
            const rect = { x: spots[i].x, y: spots[i].y, width: width, height: height };
            let free = WorkspaceUtils.getNearestScreen(rect.x + width / 2, rect.y + height / 2).name === output.name;
            for (let s = 0; s < screens.length && free; s++) free = !rectsOverlap(rect, screens[s].geometry);
            if (free) return rect;
        }
        return null;
    }

    /**
     * Horizontal position and size a column gets on screen.
     * @returns {{x: number, width: number, parked: boolean}}
     */
    _fitColumn(x, width, minWidth, safeArea, output) {
        if (workspace.screens.length < 2 || !this._reachesOtherScreen(x, width, safeArea, output)) {
            return { x: x, width: width, parked: false };
        }
        const left = Math.max(x, safeArea.x);
        const right = Math.min(x + width, safeArea.x + safeArea.width);
        if (right - left >= Math.max(minWidth, NIRI_MIN_VISIBLE_WIDTH)) {
            return { x: left, width: right - left, parked: false };
        }
        // If the window has to stay on screen after all, keep it inside the monitor, behind the active one
        const inside = Math.max(safeArea.x, Math.min(x, safeArea.x + safeArea.width - width));
        return { x: inside, width: width, parked: true };
    }

    // --- Layout pass ---

    applyLayout(rootTile, windows, output, surfaceId, away = []) {
        let grid = this.gridStates.get(surfaceId);
        if (!grid) {
            grid = new NiriGrid();
            this.gridStates.set(surfaceId, grid);
        }
        grid.sync(windows, away);
        if (grid.columns.length === 0) {
            this.scrollOffsets.delete(surfaceId);
            this.gridStates.delete(surfaceId);
            this._manualScrollTargets.delete(surfaceId);
        }
        if (windows.length === 0) return;

        const gaps = this.getGaps();
        const safeArea = this.getSafeArea(output, windows[0]);
        const gen = this.getSettings();

        grid.enforceVerticalFit(safeArea.height, gaps.innerVert);
        const columns = grid.getVisibleColumns();
        const ws = this._getWidthSettings();
        const widths = NiriViewport.calculateColumnWidths(columns, safeArea, ws, gaps.innerHoriz, this.engine.registry);

        const lefts = new Array(columns.length);
        let contentWidth = 0;
        for (let c = 0; c < columns.length; c++) {
            lefts[c] = contentWidth + (c > 0 ? gaps.innerHoriz : 0);
            contentWidth = lefts[c] + widths[c];
        }

        const activeIdx = this._findActiveColumn(columns);
        const manual = this._manualScrollTargets.get(surfaceId);
        this._manualScrollTargets.delete(surfaceId);
        let scrollPx = this.scrollOffsets.get(surfaceId) || 0;
        if (manual && manual.col === activeIdx) {
            scrollPx = manual.scrollPx;
        } else if (activeIdx !== -1) {
            scrollPx = NiriViewport.calculateScrollOffset(
                gen.niriScrollingMode, gen.niriEdgeClamping, scrollPx, lefts[activeIdx], widths[activeIdx], safeArea.width,
                Math.floor(safeArea.width * ws.widthThree), gaps.innerHoriz, columns.length, activeIdx
            );
        } else {
            // Nothing to follow, e.g. the focus is on another monitor: just never scroll past the last column
            const last = columns.length - 1;
            const first = (widths[0] - safeArea.width) / 2;
            scrollPx = Math.round(Math.max(first, Math.min(scrollPx, lefts[last] + (widths[last] - safeArea.width) / 2)));
        }
        scrollPx = NiriViewport.applyGracefulClamping(scrollPx, contentWidth, safeArea.width, gen.niriEdgeClamping, gen.niriScrollingMode);
        this.scrollOffsets.set(surfaceId, scrollPx);

        for (let c = 0; c < columns.length; c++) {
            this._layoutColumn(columns[c], safeArea.x + lefts[c] - scrollPx, safeArea, gaps.innerVert, output);
        }
        this._publishOrder(surfaceId, grid, windows);
    }

    _layoutColumn(col, x, safeArea, gap, output) {
        const windows = col.visible;
        const count = windows.length;
        const weights = windows.map((w) => (col.weights ? col.weights.get(w) : 1));
        const minHeights = windows.map((w) => GeometryUtils.getMinHeight(w, safeArea.height));
        const dist = GeometryUtils.distributeSizes(safeArea.height, count, gap, weights, minHeights);
        const fit = this._fitColumn(x, col.width, NiriViewport.getMinColumnWidth(col, safeArea.width), safeArea, output);

        let y = safeArea.y;
        for (let r = 0; r < count; r++) {
            const window = windows[r];
            const height = dist.sizes[r];
            const spot = fit.parked ? this._findParkingSpot(fit.width, height, output) : null;
            const box = {
                x: spot ? spot.x : fit.x,
                y: spot ? spot.y : y,
                width: fit.width,
                height: height,
                allowOffscreen: true
            };
            window._hilbertNiriBox = box;
            GeometryUtils.assignWindowRect(window, box, output);

            // Directional focus needs the place in the strip, not where the window is hidden
            const cell = window._hilbertCellRect;
            cell.x = Math.round(x);
            cell.y = Math.round(y);
            cell.width = col.width;

            this._queueDriftFix(window, output);
            y += height + dist.gap;
        }
    }

    /** KWin may pull an off-screen window back into view at once; the dispatcher then moves it out again. */
    _queueDriftFix(window, output) {
        const target = window._hilbertLastTargetRect;
        const fg = window.frameGeometry;
        if (Math.abs(fg.width - target.width) > 12 || GeometryUtils.isNear(fg, target, 4, Infinity)) return;
        if (GeometryUtils.containsRect(output.geometry, target)) return;
        this.engine._pendingNiriDriftWindows.push(window);
    }

    // --- Window order ---

    _publishOrder(surfaceId, grid, currentOrder) {
        const order = grid.getVisibleOrder();
        for (let i = 0; i < order.length; i++) {
            if (order[i] !== currentOrder[i]) {
                this.engine.setWindowOrder(surfaceId, order);
                return;
            }
        }
    }

    adoptOrder(surfaceId, windows) {
        const grid = this.gridStates.get(surfaceId);
        if (grid) grid.adoptOrder(windows);
    }

    forgetWindow(window) {
        this.gridStates.forEach((grid) => grid.remove(window));
    }

    swapWindows(winA, winB, output) {
        const grid = this.gridStates.get(WorkspaceUtils.getCurrentSurfaceId(output));
        return !!grid && grid.swapWindows(winA, winB);
    }

    dropWindow(window, output, windows) {
        const grid = this.gridStates.get(WorkspaceUtils.getCurrentSurfaceId(output));
        if (!grid) return;
        const geom = window.frameGeometry;
        const centerX = geom.x + geom.width / 2;
        const centerY = geom.y + geom.height / 2;
        const target = windows.find((w) => {
            const box = w._hilbertNiriBox;
            return w !== window && box && centerX >= box.x && centerX <= box.x + box.width &&
                centerY >= box.y && centerY <= box.y + box.height;
        });
        if (target) grid.swapWindows(window, target);
    }

    // --- Resizing ---

    resizeByEdges(window, output, windows, edges) {
        const grid = this.gridStates.get(WorkspaceUtils.getCurrentSurfaceId(output));
        if (!grid) return;
        const safeArea = this.getSafeArea(output, window);
        const growth = edges.right - edges.left;
        if (growth !== 0) grid.resizeWidth(window, growth, safeArea.width);
        if (edges.top !== 0 || edges.bottom !== 0) grid.resizeHeight(window, edges.top, edges.bottom, safeArea.height);
    }

    resizeWindow(window, dir, step, output) {
        const grid = this.gridStates.get(WorkspaceUtils.getCurrentSurfaceId(output));
        if (!grid) return false;
        const safeArea = this.getSafeArea(output, window);
        const growth = (dir === "right" || dir === "down") ? step : -step;
        if (dir === "left" || dir === "right") return grid.resizeWidth(window, growth, safeArea.width);
        return grid.resizeHeight(window, 0, growth, safeArea.height);
    }

    // --- Scrolling, consume and expel ---

    scrollViewport(dir, output) {
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const grid = this.gridStates.get(surfaceId);
        const columns = grid ? grid.getVisibleColumns() : [];
        const count = columns.length;
        if (count < 2) return false;

        const gaps = this.getGaps();
        const safeArea = this.getSafeArea(output, columns[0].visible[0]);
        const gen = this.getSettings();
        const scrollMode = gen.niriScrollingMode;
        const step = dir === "right" ? 1 : -1;

        const lefts = new Array(count);
        const rights = new Array(count);
        let contentWidth = 0;
        for (let c = 0; c < count; c++) {
            lefts[c] = contentWidth + (c > 0 ? gaps.innerHoriz : 0);
            rights[c] = lefts[c] + columns[c].width;
            contentWidth = rights[c];
        }

        const activeIdx = this._findActiveColumn(columns);
        const currentScrollPx = this.scrollOffsets.get(surfaceId) || 0;
        let target = -1;
        let scrollPx = currentScrollPx;

        if (scrollMode === 0) {
            // Strict Center: one column at a time, without fighting the negative offsets of centred content
            target = activeIdx === -1 ? Math.max(0, step) : activeIdx + step;
            if (target < 0 || target >= count) return false;
            scrollPx = lefts[target] - Math.max(0, Math.floor((safeArea.width - columns[target].width) / 2));
            scrollPx = NiriViewport.applyGracefulClamping(scrollPx, contentWidth, safeArea.width, gen.niriEdgeClamping, scrollMode);
        } else {
            if (contentWidth <= safeArea.width) return false;
            const peekMargin = NiriViewport.getPeekWidth(safeArea.width) + gaps.innerHoriz;
            for (let c = step > 0 ? 0 : count - 1; c >= 0 && c < count; c += step) {
                const cutOff = step > 0 ? rights[c] - currentScrollPx > safeArea.width + 2 : lefts[c] - currentScrollPx < -2;
                if (cutOff) { target = c; break; }
            }
            if (target === -1) {
                target = activeIdx + step;
                if (activeIdx === -1 || target < 0 || target >= count) return false;
            }
            if (step > 0) scrollPx = rights[target] - (safeArea.width - (target < count - 1 ? peekMargin : 0));
            else scrollPx = lefts[target] - (target > 0 ? peekMargin : 0);
            scrollPx = Math.max(0, Math.min(contentWidth - safeArea.width, Math.round(scrollPx)));
        }

        this.scrollOffsets.set(surfaceId, scrollPx);
        this._manualScrollTargets.set(surfaceId, { col: target, scrollPx: scrollPx });

        // Focus the target column without a second retile from windowActivated
        const window = columns[target].visible[0];
        if (workspace.activeWindow !== window) {
            this.engine._suppressActivateRetile = true;
            try {
                workspace.activeWindow = window;
            } finally {
                this.engine._suppressActivateRetile = false;
            }
        }
        return true;
    }

    handleCustomAction(action, window, output) {
        if (!output) return false;
        if (action === "scroll_left" || action === "scroll_right") {
            return this.scrollViewport(action === "scroll_right" ? "right" : "left", output);
        }
        const grid = this.gridStates.get(WorkspaceUtils.getCurrentSurfaceId(output));
        if (!grid || !window) return false;
        return grid.applyAction(action, window, this.getSafeArea(output, window).height, this.getGaps().innerVert);
    }
}
