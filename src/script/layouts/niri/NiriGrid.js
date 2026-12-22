// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { GeometryUtils } from "../../utils/GeometryUtils.js";

/**
 * The columns of one surface, and the windows stacked in each of them.
 *
 * Column: {
 *   windows:    every window of the column, top to bottom, including ones that are only away
 *   visible:    the windows laid out right now
 *   widthRatio: width chosen by the user as a share of the screen, or 0 for the automatic width
 *   weights:    Map<window, relative height>, or null when the heights are even
 *   width:      width in pixels at the last layout pass
 * }
 */
export class NiriGrid {
    constructor() {
        this.columns = [];
    }

    static _createColumn(windows, widthRatio = 0) {
        return { windows: windows, visible: windows.slice(), widthRatio: widthRatio, weights: null, width: 0 };
    }

    /** Columns with at least one visible window. A column whose windows are all away takes no space. */
    getVisibleColumns() {
        return this.columns.filter((col) => col.visible.length > 0);
    }

    findColumn(window) {
        for (let i = 0; i < this.columns.length; i++) {
            if (this.columns[i].windows.indexOf(window) !== -1) return this.columns[i];
        }
        return null;
    }

    getVisibleOrder() {
        const order = [];
        for (let i = 0; i < this.columns.length; i++) {
            const visible = this.columns[i].visible;
            for (let j = 0; j < visible.length; j++) order.push(visible[j]);
        }
        return order;
    }

    /**
     * Matches the grid to the windows of the surface. New windows get a column next to their
     * neighbour in the window order; windows that are away keep their slot.
     */
    sync(windows, away) {
        if (away.length === 0 && this._holdsExactly(windows)) return;
        const visible = new Set(windows);
        const hidden = new Set(away);
        const seated = new Set();

        for (let i = this.columns.length - 1; i >= 0; i--) {
            const col = this.columns[i];
            const kept = col.windows.filter((w) => visible.has(w) || hidden.has(w));
            if (kept.length === 0) {
                this.columns.splice(i, 1);
                continue;
            }
            if (kept.length !== col.windows.length) {
                col.windows = kept;
                col.weights = null;
            }
            col.visible = kept.filter((w) => visible.has(w));
            for (let j = 0; j < col.visible.length; j++) seated.add(col.visible[j]);
        }

        for (let i = 0; i < windows.length; i++) {
            if (seated.has(windows[i])) continue;
            const previous = i > 0 ? this.findColumn(windows[i - 1]) : null;
            const index = previous ? this.columns.indexOf(previous) + 1 : 0;
            this.columns.splice(index, 0, NiriGrid._createColumn([windows[i]]));
        }
    }

    /** True if the grid shows exactly these windows, in this order, and holds no others. */
    _holdsExactly(windows) {
        let next = 0;
        for (let i = 0; i < this.columns.length; i++) {
            const col = this.columns[i];
            if (col.visible.length !== col.windows.length) return false;
            for (let j = 0; j < col.visible.length; j++) {
                if (col.visible[j] !== windows[next++]) return false;
            }
        }
        return next === windows.length;
    }

    /** Removes a window from its column, and the column if that leaves it empty. */
    remove(window) {
        const col = this.findColumn(window);
        if (!col) return;
        col.windows = col.windows.filter((w) => w !== window);
        col.visible = col.visible.filter((w) => w !== window);
        col.weights = null;
        if (col.windows.length === 0) this.columns.splice(this.columns.indexOf(col), 1);
    }

    /** Seats the windows in the given order without changing the columns or their sizes. */
    adoptOrder(windows) {
        const wanted = new Set(windows);
        const present = new Set();
        for (let i = 0; i < this.columns.length; i++) {
            const list = this.columns[i].windows;
            for (let j = 0; j < list.length; j++) {
                if (wanted.has(list[j])) present.add(list[j]);
            }
        }
        const order = windows.filter((w) => present.has(w));
        let next = 0;
        for (let i = 0; i < this.columns.length; i++) {
            const col = this.columns[i];
            const weights = col.weights ? col.windows.map((w) => col.weights.get(w)) : null;
            col.windows = col.windows.map((w) => (present.has(w) ? order[next++] : w));
            if (weights) col.weights = new Map(col.windows.map((w, row) => [w, weights[row]]));
        }
    }

    /**
     * Splits columns whose minimum heights do not fit on the screen, so tall windows never overlap.
     */
    enforceVerticalFit(height, gap) {
        for (let i = 0; i < this.columns.length; i++) {
            const col = this.columns[i];
            let used = 0;
            for (let r = 0; r < col.visible.length; r++) {
                const min = GeometryUtils.getMinHeight(col.visible[r], height);
                used += min + (r > 0 ? gap : 0);
                if (r > 0 && min > 0 && used > height) {
                    const overflow = NiriGrid._createColumn(col.windows.splice(col.windows.indexOf(col.visible[r])), col.widthRatio);
                    overflow.visible = col.visible.splice(r);
                    col.weights = null;
                    this.columns.splice(i + 1, 0, overflow);
                    break;
                }
            }
        }
    }

    _canJoin(col, window, height, gap) {
        let total = GeometryUtils.getMinHeight(window, height);
        for (let i = 0; i < col.visible.length; i++) {
            total += GeometryUtils.getMinHeight(col.visible[i], height) + gap;
        }
        return total <= height || total === col.visible.length * gap;
    }

    _moveInto(col, window) {
        this.remove(window);
        col.windows.push(window);
        col.visible.push(window);
        col.weights = null;
    }

    /**
     * Consume (join the neighbouring column) and expel (leave a shared column).
     * @returns {boolean} True if the grid changed
     */
    applyAction(action, window, height, gap) {
        const columns = this.getVisibleColumns();
        const col = this.findColumn(window);
        const index = columns.indexOf(col);
        if (index === -1 || col.visible.indexOf(window) === -1) return false;

        if (action === "consume_into_column") {
            const right = columns[index + 1];
            if (!right || !this._canJoin(col, right.visible[0], height, gap)) return false;
            this._moveInto(col, right.visible[0]);
            return true;
        }

        const toLeft = action === "consume_left";
        if (!toLeft && action !== "consume_right") return false;
        if (col.visible.length > 1) {
            this.remove(window);
            const at = this.columns.indexOf(col) + (toLeft ? 0 : 1);
            this.columns.splice(at, 0, NiriGrid._createColumn([window]));
            return true;
        }
        const neighbour = columns[index + (toLeft ? -1 : 1)];
        if (!neighbour || !this._canJoin(neighbour, window, height, gap)) return false;
        this._moveInto(neighbour, window);
        return true;
    }

    swapWindows(winA, winB) {
        const colA = this.findColumn(winA);
        const colB = this.findColumn(winB);
        if (!colA || !colB || winA === winB) return false;

        const swapped = (w) => (w === winA ? winB : (w === winB ? winA : w));
        const swapIn = (col) => {
            const weights = col.weights ? col.windows.map((w) => col.weights.get(w)) : null;
            col.windows = col.windows.map(swapped);
            col.visible = col.visible.map(swapped);
            // A height belongs to the slot, not to the window
            if (weights) col.weights = new Map(col.windows.map((w, row) => [w, weights[row]]));
        };
        swapIn(colA);
        if (colB !== colA) {
            swapIn(colB);
            // A chosen width travels with its window
            const ratio = colA.widthRatio;
            colA.widthRatio = colB.widthRatio;
            colB.widthRatio = ratio;
        }
        return true;
    }

    /** Changes the width of a window's column, starting from the width it really has. */
    resizeWidth(window, delta, screenWidth) {
        const col = this.findColumn(window);
        if (!col || col.width <= 0) return false;
        const ratio = Math.max(0.1, Math.min(1.0, (col.width + delta) / Math.max(20, screenWidth)));
        if (Math.abs(ratio - col.widthRatio) < 0.001) return false;
        col.widthRatio = ratio;
        return true;
    }

    /**
     * Moves the borders above and below a window of a shared column.
     * @param {number} height Usable screen height
     */
    resizeHeight(window, topDelta, bottomDelta, height) {
        const col = this.findColumn(window);
        const index = col ? col.visible.indexOf(window) : -1;
        const count = index === -1 ? 0 : col.visible.length;
        if (count < 2) return false;

        const floor = Math.floor(height * Math.min(0.1, 0.5 / count));
        const sizes = col.visible.map((w) => w._hilbertNiriBox.height);
        const mins = col.visible.map((w) => Math.max(floor, GeometryUtils.getMinHeight(w, height)));
        if (!GeometryUtils.resizeStackItem(sizes, index, topDelta, bottomDelta, mins)) return false;

        // Rescale so windows of this column that are away keep their share
        const weights = col.weights || new Map(col.windows.map((w) => [w, 1]));
        const visibleWeight = col.visible.reduce((sum, w) => sum + weights.get(w), 0);
        const visibleSize = sizes.reduce((sum, size) => sum + size, 0);
        for (let i = 0; i < count; i++) weights.set(col.visible[i], sizes[i] / visibleSize * visibleWeight);
        col.weights = weights;
        return true;
    }
}
