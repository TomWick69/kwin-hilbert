// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert: Master-Stack Layout Engine (DWM / Krohnkite style)
 * ============================================================================
 * Splits the screen into two main regions:
 * - Left column: Master area holding the primary window(s) (honors masterCount)
 * - Right column: Stack area holding remaining windows (auto-wraps to sub-columns
 *   only when single-column minSize/height would cause overlaps)
 * Per-surface masterRatio & stack height proportions, mouse border resize,
 * and direction-correct keyboard width/height resize for both Master and Stack.
 */

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";

const MASTER_MIN_RATIO = 0.2;
const MASTER_MAX_RATIO = 0.85;
const STACK_SOFT_MIN_HEIGHT = 150; // KWin's minimum frame height for decorated windows

export class MasterStackLayout extends LayoutEngine {
    constructor(masterCount = 1, masterRatio = 0.55) {
        super("master-stack", "Master & Stack");
        this.masterCount = Math.max(1, masterCount || 1);
        this.defaultMasterRatio = masterRatio;
        this.masterRatios = new Map();       // surfaceId -> number
        this.stackHeightRatios = new Map();  // surfaceId -> Map<window, relative height>
    }

    getSurfaceMaps() {
        return [this.masterRatios, this.stackHeightRatios];
    }

    forgetWindow(window) {
        this.stackHeightRatios.forEach((ratios) => ratios.delete(window));
    }

    _getMasterRatio(surfaceId) {
        return this.masterRatios.has(surfaceId) ? this.masterRatios.get(surfaceId) : this.defaultMasterRatio;
    }

    _getMasterCount(windowCount) {
        return Math.max(1, Math.min(this.masterCount, windowCount - 1));
    }

    _getAvailableWidth(safeArea, gaps) {
        return Math.max(40, safeArea.width - Math.min(gaps.innerHoriz, Math.max(0, safeArea.width - 40)));
    }

    /** Widest minimum width in a column of windows. */
    _getColumnMinWidth(windows, limit) {
        return windows.reduce((min, w) => Math.max(min, GeometryUtils.getMinWidth(w, limit)), 100);
    }

    /** Stacks windows from top to bottom in one column. */
    _layoutColumn(windows, area, gap, weights, minHeights, output) {
        const dist = GeometryUtils.distributeSizes(area.height, windows.length, gap, weights, minHeights);
        let y = area.y;
        for (let i = 0; i < windows.length; i++) {
            GeometryUtils.assignWindowRect(windows[i], { x: area.x, y: y, width: area.width, height: dist.sizes[i] }, output);
            y += dist.sizes[i] + dist.gap;
        }
    }

    /**
     * Deals the stack into sub-columns of nearly equal length.
     * @returns {number[]|null} How many windows go into each, or null if their minimum heights do not fit
     */
    _dealStack(minHeights, columnCount, height, gap) {
        const counts = [];
        let next = 0;
        for (let c = 0; c < columnCount; c++) {
            const count = Math.ceil((minHeights.length - next) / (columnCount - c));
            let needed = (count - 1) * gap;
            for (let i = next; i < next + count; i++) needed += Math.max(minHeights[i], STACK_SOFT_MIN_HEIGHT);
            if (needed > height) return null;
            counts.push(count);
            next += count;
        }
        return counts;
    }

    /**
     * Chooses the sub-columns of the stack. One column is preferred, and more are added only until every
     * window has its minimum height. The stack may take width from the master for this, down to the
     * master's own minimum. If even that is not enough, windows with large minimum sizes will overlap.
     */
    _planStack(minHeights, stackWidth, maxStackWidth, minColumnWidth, height, gaps) {
        const fitsColumns = (width) => Math.max(1, Math.floor((width + gaps.innerHoriz) / (minColumnWidth + gaps.innerHoriz)));
        const limit = Math.min(minHeights.length, fitsColumns(maxStackWidth));
        for (let columns = 1; columns <= limit; columns++) {
            const counts = this._dealStack(minHeights, columns, height, gaps.innerVert);
            if (!counts) continue;
            const needed = columns * minColumnWidth + (columns - 1) * gaps.innerHoriz;
            return { counts: counts, width: columns === 1 ? stackWidth : Math.max(stackWidth, needed) };
        }
        const counts = [];
        for (let c = 0, left = minHeights.length; c < limit; c++) {
            const count = Math.ceil(left / (limit - c));
            counts.push(count);
            left -= count;
        }
        return { counts: counts, width: maxStackWidth };
    }

    applyLayout(rootTile, windows, output, surfaceId, away = []) {
        if (windows.length === 0) {
            if (away.length === 0) {
                this.masterRatios.delete(surfaceId);
                this.stackHeightRatios.delete(surfaceId);
            }
            return;
        }

        const gaps = this.getGaps();
        const safeArea = this.getSafeArea(output, windows[0]);
        if (windows.length === 1) {
            GeometryUtils.assignWindowRect(windows[0], safeArea, output);
            return;
        }

        const masterCount = this._getMasterCount(windows.length);
        const masters = windows.slice(0, masterCount);
        const stack = windows.slice(masterCount);
        const available = this._getAvailableWidth(safeArea, gaps);
        const minHeights = (list) => list.map((w) => GeometryUtils.getMinHeight(w, safeArea.height));

        const masterMinW = this._getColumnMinWidth(masters, safeArea.width);
        const stackMinW = this._getColumnMinWidth(stack, safeArea.width);
        let masterW = Math.floor(available * this._getMasterRatio(surfaceId));
        let maxStackW;
        if (masterMinW + stackMinW <= available) {
            masterW = Math.max(masterMinW, Math.min(available - stackMinW, masterW));
            maxStackW = available - masterMinW;
        } else {
            const minBound = Math.min(20, Math.floor(available / 2));
            const share = Math.floor(available * (masterMinW / (masterMinW + stackMinW)));
            masterW = Math.max(minBound, Math.min(available - minBound, share));
            maxStackW = available - masterW;
        }

        const stackMinH = minHeights(stack);
        const plan = this._planStack(stackMinH, available - masterW, maxStackW, Math.max(150, stackMinW), safeArea.height, gaps);
        masterW = available - plan.width;

        this._layoutColumn(masters, { x: safeArea.x, y: safeArea.y, width: masterW, height: safeArea.height },
            gaps.innerVert, null, minHeights(masters), output);

        // Heights chosen by the user only apply while the stack is a single column
        const ratios = this.stackHeightRatios.get(surfaceId);
        const weights = (ratios && plan.counts.length === 1) ? stack.map((w) => ratios.get(w) || 1) : null;
        const columns = GeometryUtils.distributeSizes(plan.width, plan.counts.length, gaps.innerHoriz, null, null);
        let x = safeArea.x + safeArea.width - plan.width;
        let next = 0;
        for (let c = 0; c < plan.counts.length; c++) {
            const end = next + plan.counts[c];
            this._layoutColumn(stack.slice(next, end), { x: x, y: safeArea.y, width: columns.sizes[c], height: safeArea.height },
                gaps.innerVert, weights, stackMinH.slice(next, end), output);
            x += columns.sizes[c] + columns.gap;
            next = end;
        }
    }

    // --- Resizing ---

    /** Grows (or shrinks) the master or stack side of the border between them. */
    _resizeWidth(surfaceId, windows, window, growth, output) {
        if (windows.length < 2) return false;
        const masterCount = this._getMasterCount(windows.length);
        const available = this._getAvailableWidth(this.getSafeArea(output, window), this.getGaps());
        const masterCell = windows[0]._hilbertCellRect;
        if (!masterCell) return false;
        const delta = windows.indexOf(window) < masterCount ? growth : -growth;
        const ratio = Math.max(MASTER_MIN_RATIO, Math.min(MASTER_MAX_RATIO, (masterCell.width + delta) / available));
        if (Math.abs(ratio - this._getMasterRatio(surfaceId)) < 0.001) return false;
        this.masterRatios.set(surfaceId, ratio);
        return true;
    }

    /** Moves the borders above and below a stack window. */
    _resizeHeight(surfaceId, windows, window, topDelta, bottomDelta, output) {
        const stack = windows.slice(this._getMasterCount(windows.length));
        const index = stack.indexOf(window);
        const cells = stack.map((w) => w._hilbertCellRect);
        // A stack that wrapped into sub-columns has even heights
        if (index === -1 || stack.length < 2 || cells.some((cell) => !cell || cell.x !== cells[0].x)) return false;

        const height = this.getSafeArea(output, window).height;
        const floor = Math.floor(height * Math.min(0.1, 0.5 / stack.length));
        const sizes = cells.map((cell) => cell.height);
        const mins = stack.map((w) => Math.max(floor, GeometryUtils.getMinHeight(w, height)));
        if (!GeometryUtils.resizeStackItem(sizes, index, topDelta, bottomDelta, mins)) return false;

        // Heights average 1, so a window without one gets an even share
        let ratios = this.stackHeightRatios.get(surfaceId);
        if (!ratios) {
            ratios = new Map();
            this.stackHeightRatios.set(surfaceId, ratios);
        }
        const average = sizes.reduce((sum, size) => sum + size, 0) / sizes.length;
        for (let i = 0; i < stack.length; i++) ratios.set(stack[i], sizes[i] / average);
        return true;
    }

    resizeByEdges(window, output, windows, edges) {
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const growth = edges.right - edges.left;
        if (growth !== 0) this._resizeWidth(surfaceId, windows, window, growth, output);
        if (edges.top !== 0 || edges.bottom !== 0) {
            this._resizeHeight(surfaceId, windows, window, edges.top, edges.bottom, output);
        }
    }

    resizeWindow(window, dir, step, output) {
        const surfaceId = WorkspaceUtils.getCurrentSurfaceId(output);
        const windows = this.engine.getWindowOrder(surfaceId);
        if (windows.indexOf(window) === -1) return false;
        const growth = (dir === "right" || dir === "down") ? step : -step;
        if (dir === "left" || dir === "right") return this._resizeWidth(surfaceId, windows, window, growth, output);
        return this._resizeHeight(surfaceId, windows, window, 0, growth, output);
    }

    dropWindow(window, output, windows) {
        const geom = window.frameGeometry;
        const centerX = geom.x + geom.width / 2;
        const centerY = geom.y + geom.height / 2;
        const target = windows.find((w) => {
            const cell = w._hilbertCellRect;
            return w !== window && cell && centerX >= cell.x && centerX <= cell.x + cell.width &&
                centerY >= cell.y && centerY <= cell.y + cell.height;
        });
        const from = windows.indexOf(window);
        if (!target || from === -1) return;
        const order = windows.slice();
        order[windows.indexOf(target)] = window;
        order[from] = target;
        this.engine.setWindowOrder(WorkspaceUtils.getCurrentSurfaceId(output), order);
    }
}
