// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { WorkspaceUtils } from "./WorkspaceUtils.js";
import { TileNodeUtils } from "./TileNodeUtils.js";

export const GeometryUtils = {};

GeometryUtils._qrectFactory = null;

GeometryUtils.resetCache = function() {
    GeometryUtils._qrectFactory = null;
};

GeometryUtils.toQRect = function(x, y, width, height) {
    const rx = isFinite(x) ? Math.round(x) : 0;
    const ry = isFinite(y) ? Math.round(y) : 0;
    const rw = Math.max(20, isFinite(width) ? Math.round(width) : 20);
    const rh = Math.max(20, isFinite(height) ? Math.round(height) : 20);
    let fn = GeometryUtils._qrectFactory;
    if (!fn) {
        if (typeof Qt !== "undefined" && typeof Qt.rect === "function") {
            fn = Qt.rect;
        } else if (typeof workspace !== "undefined" && workspace && typeof workspace._hilbertMakeQRect === "function") {
            fn = workspace._hilbertMakeQRect;
        } else if (typeof Workspace !== "undefined" && Workspace && typeof Workspace._hilbertMakeQRect === "function") {
            fn = Workspace._hilbertMakeQRect;
        } else {
            fn = function(a, b, c, d) { return { x: a, y: b, width: c, height: d }; };
        }
        GeometryUtils._qrectFactory = fn;
    }
    return fn(rx, ry, rw, rh);
};

/**
 * Computes a guaranteed-positive, in-bounds safe area from monitor usable area and gap settings.
 */
GeometryUtils.computeSafeArea = function(area, gaps) {
    const g = gaps || {};
    const outerTop = Math.max(0, typeof g.outerTop === "number" && isFinite(g.outerTop) ? g.outerTop : 0);
    const outerBottom = Math.max(0, typeof g.outerBottom === "number" && isFinite(g.outerBottom) ? g.outerBottom : 0);
    const outerLeft = Math.max(0, typeof g.outerLeft === "number" && isFinite(g.outerLeft) ? g.outerLeft : 0);
    const outerRight = Math.max(0, typeof g.outerRight === "number" && isFinite(g.outerRight) ? g.outerRight : 0);

    const minDim = 40;
    const maxW = Math.max(20, area.width);
    const maxH = Math.max(20, area.height);
    const availW = area.width - (outerLeft + outerRight);
    const availH = area.height - (outerTop + outerBottom);

    const w = availW >= minDim ? availW : Math.min(maxW, Math.max(20, Math.floor(maxW * 0.8)));
    const h = availH >= minDim ? availH : Math.min(maxH, Math.max(20, Math.floor(maxH * 0.8)));
    const x = availW >= minDim ? (area.x + outerLeft) : (area.x + Math.floor((area.width - w) / 2));
    const y = availH >= minDim ? (area.y + outerTop) : (area.y + Math.floor((area.height - h) / 2));

    return { x: x, y: y, width: w, height: h };
};

/**
 * Fast O(K) water-filling 1D size distributor.
 * Guarantees:
 * - sum(sizes) + (count - 1) * gap === totalSize (when totalSize >= count)
 * - Every size >= 1 (never negative, never overflows totalSize)
 * - Respects per-item minSizes whenever sum(minSizes) <= usable
 */
GeometryUtils.distributeSizes = function(totalSize, count, gap, weights, minSizes) {
    if (count <= 0) return { sizes: [], gap: 0 };
    const total = Math.max(count, Math.round(isFinite(totalSize) ? totalSize : count * 20));
    if (count === 1) {
        return { sizes: [Math.max(20, total)], gap: 0 };
    }

    const rawGap = Math.max(0, typeof gap === "number" && isFinite(gap) ? Math.round(gap) : 0);
    const effGap = Math.min(rawGap, Math.max(0, Math.floor((total - count * 20) / (count - 1))));
    const usable = Math.max(count, total - (count - 1) * effGap);

    const w = new Array(count);
    let totalW = 0;
    for (let i = 0; i < count; i++) {
        const wi = (weights && typeof weights[i] === "number" && weights[i] > 0 && isFinite(weights[i])) ? weights[i] : 1;
        w[i] = wi;
        totalW += wi;
    }
    if (totalW <= 0) {
        for (let i = 0; i < count; i++) w[i] = 1;
        totalW = count;
    }

    const mins = new Array(count);
    let sumMin = 0;
    for (let i = 0; i < count; i++) {
        const mi = (minSizes && typeof minSizes[i] === "number" && minSizes[i] > 0 && isFinite(minSizes[i])) ? Math.ceil(minSizes[i]) : 0;
        mins[i] = mi;
        sumMin += mi;
    }

    const sizes = new Array(count);
    if (sumMin >= usable && sumMin > 0) {
        let acc = 0;
        for (let i = 0; i < count; i++) {
            const s = (i === count - 1) ? Math.max(1, usable - acc) : Math.max(1, Math.floor(usable * (mins[i] / sumMin)));
            sizes[i] = s;
            acc += s;
        }
        return { sizes: sizes, gap: effGap };
    }

    const locked = new Array(count);
    for (let i = 0; i < count; i++) locked[i] = false;
    let remSpace = usable;
    let remWeight = totalW;
    let unlockedCount = count;

    for (let pass = 0; pass < count; pass++) {
        let newlyLocked = false;
        for (let i = 0; i < count; i++) {
            if (locked[i]) continue;
            const share = remWeight > 0 ? (remSpace * (w[i] / remWeight)) : (remSpace / Math.max(1, unlockedCount));
            if (share < mins[i]) {
                sizes[i] = mins[i];
                locked[i] = true;
                remSpace -= mins[i];
                remWeight -= w[i];
                unlockedCount--;
                newlyLocked = true;
            }
        }
        if (!newlyLocked) break;
    }

    let acc = 0;
    let lastUnlocked = -1;
    for (let i = 0; i < count; i++) {
        if (!locked[i]) {
            const s = Math.max(mins[i], Math.max(1, Math.floor(remWeight > 0 ? (remSpace * (w[i] / remWeight)) : (remSpace / Math.max(1, unlockedCount)))));
            sizes[i] = s;
            lastUnlocked = i;
        }
        acc += sizes[i];
    }

    const diff = usable - acc;
    if (diff !== 0) {
        const targetIdx = lastUnlocked !== -1 ? lastUnlocked : (count - 1);
        sizes[targetIdx] = Math.max(1, sizes[targetIdx] + diff);
    }

    return { sizes: sizes, gap: effGap };
};

/** True if two rectangles differ by at most `position` pixels in x and y and `size` pixels in width and height. */
GeometryUtils.isNear = function(a, b, position, size) {
    return Math.abs(a.x - b.x) <= position && Math.abs(a.y - b.y) <= position &&
        Math.abs(a.width - b.width) <= size && Math.abs(a.height - b.height) <= size;
};

/** True if `inner` is completely inside `outer`. */
GeometryUtils.containsRect = function(outer, inner) {
    return inner.x >= outer.x && inner.y >= outer.y &&
        inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
};

/** Smallest width a window accepts, or 0 if it sets none that fits into `limit`. */
GeometryUtils.getMinWidth = function(window, limit) {
    if (!window) return 0;
    const own = window.minSize ? window.minSize.width : 0;
    const learned = window._hilbertMinEffectiveWidth;
    let min = 0;
    if (typeof own === "number" && own > 0 && own <= limit) min = Math.ceil(own);
    if (typeof learned === "number" && learned > min && learned <= limit) min = Math.ceil(learned);
    return min;
};

/** Smallest height a window accepts, or 0 if it sets none that fits into `limit`. */
GeometryUtils.getMinHeight = function(window, limit) {
    if (!window) return 0;
    const own = window.minSize ? window.minSize.height : 0;
    const learned = window._hilbertMinEffectiveHeight;
    let min = 0;
    if (typeof own === "number" && own > 0 && own <= limit) min = Math.ceil(own);
    if (typeof learned === "number" && learned > min && learned <= limit) min = Math.ceil(learned);
    return min;
};

/**
 * How far each edge of a window moved between two geometries (positive = right or down).
 * Changes of a few pixels are noise, e.g. a terminal rounding to whole characters.
 */
GeometryUtils.getEdgeDeltas = function(before, after) {
    const settle = (delta) => (Math.abs(delta) > 4 ? delta : 0);
    return {
        left: settle(after.x - before.x),
        top: settle(after.y - before.y),
        right: settle((after.x + after.width) - (before.x + before.width)),
        bottom: settle((after.y + after.height) - (before.y + before.height))
    };
};

/**
 * Moves the borders around one item of a stack, in place. Only the neighbour across each border changes.
 * @param {number[]} sizes Current sizes in pixels
 * @param {number} index Item being resized
 * @param {number} startDelta Movement of its top/left edge
 * @param {number} endDelta Movement of its bottom/right edge
 * @param {number[]} mins Smallest size allowed for each item
 * @returns {boolean} True if any size changed
 */
GeometryUtils.resizeStackItem = function(sizes, index, startDelta, endDelta, mins) {
    const last = sizes.length - 1;
    if (last < 1) return false;
    // The outer edges of a stack cannot move, so the opposite border takes over the change in size
    if (index === 0) { endDelta -= startDelta; startDelta = 0; }
    if (index === last) { startDelta -= endDelta; endDelta = 0; }

    let changed = false;
    const grow = (neighbour, amount) => {
        const max = Math.max(0, sizes[neighbour] - mins[neighbour]);
        const min = Math.min(0, mins[index] - sizes[index]);
        const applied = Math.max(min, Math.min(max, amount));
        if (applied === 0) return;
        sizes[index] += applied;
        sizes[neighbour] -= applied;
        changed = true;
    };
    if (startDelta !== 0) grow(index - 1, -startDelta);
    if (endDelta !== 0) grow(index + 1, endDelta);
    return changed;
};

/**
 * Gives a window that leaves the grid a sensible floating size and position.
 * - saved.placed: where the user last had it floating; restored as it was
 * - otherwise: centred at the app's own size, or at a comfortable size if that is unusable
 * @param {KWin.Window} window
 * @param {{x: number, y: number, width: number, height: number, placed?: boolean}|null} saved
 * @param {KWin.Output} output
 * @param {number} [staggerOffset] Shift from the centre, to cascade several windows
 */
GeometryUtils.centerAndOptimizeFloatingWindow = function(window, saved, output, staggerOffset = 0) {
    if (!window || !window.normalWindow) return;
    const area = WorkspaceUtils.getUsableArea(output, window);
    if (!area) return;

    const usable = !!saved && saved.width >= 100 && saved.height >= 60;
    const restore = usable && saved.placed === true;
    const fillsScreen = usable && (saved.width >= area.width - 80 || saved.height >= area.height * 0.82);

    let targetW = 0;
    let targetH = 0;
    if (restore || (usable && !fillsScreen)) {
        targetW = saved.width;
        targetH = saved.height;
    } else {
        targetW = Math.floor(area.width * 0.62);
        targetH = Math.floor(area.height * 0.65);
    }

    const minSize = window.minSize;
    if (minSize) {
        if (minSize.width > 0) targetW = Math.max(targetW, minSize.width);
        if (minSize.height > 0) targetH = Math.max(targetH, minSize.height);
    }
    const maxSize = window.maxSize;
    if (maxSize) {
        if (maxSize.width > 0) targetW = Math.min(targetW, maxSize.width);
        if (maxSize.height > 0) targetH = Math.min(targetH, maxSize.height);
    }
    const margin = restore ? 0 : 80;
    targetW = Math.max(20, Math.min(targetW, area.width > margin ? area.width - margin : area.width));
    targetH = Math.max(20, Math.min(targetH, area.height > margin ? area.height - margin : area.height));

    let px = restore ? saved.x : area.x + Math.floor((area.width - targetW) / 2);
    let py = restore ? saved.y : area.y + Math.floor((area.height - targetH) / 2);
    const offset = (!restore && staggerOffset > 0 && isFinite(staggerOffset)) ? Math.round(staggerOffset) : 0;
    if (offset > 0) {
        const marginX = Math.min(24, Math.max(0, Math.floor((area.width - targetW) / 4)));
        const marginY = Math.min(24, Math.max(0, Math.floor((area.height - targetH) / 4)));
        const minX = area.x + marginX;
        const minY = area.y + marginY;
        const spanX = Math.max(0, area.width - targetW - 2 * marginX) + 1;
        const spanY = Math.max(0, area.height - targetH - 2 * marginY) + 1;
        px = minX + ((px - minX + offset) % spanX);
        py = minY + ((py - minY + offset) % spanY);
    }

    // Never leave a floating window outside its monitor
    px = Math.max(area.x, Math.min(px, area.x + area.width - targetW));
    py = Math.max(area.y, Math.min(py, area.y + area.height - targetH));

    delete window._hilbertCellRect;

    const fg = window.frameGeometry;
    const needsUpdate = !fg || Math.abs(fg.x - px) > 3 || Math.abs(fg.y - py) > 3 || Math.abs(fg.width - targetW) > 4 || Math.abs(fg.height - targetH) > 4;
    if (needsUpdate) {
        TileNodeUtils.untileWindow(window, true);
        window.frameGeometry = GeometryUtils.toQRect(px, py, targetW, targetH);
    }
};

/** Size of a pseudo-tiled window: its own size, as far as the tile and the app's limits allow. */
GeometryUtils._getPseudoSize = function(window, tile) {
    const wanted = window._hilbertPseudoSize || window.frameGeometry;
    const min = window.minSize || { width: 0, height: 0 };
    const max = window.maxSize || { width: 0, height: 0 };
    const fit = (size, minimum, maximum, available) => {
        let result = Math.max(100, size, minimum);
        if (maximum > 0) result = Math.min(result, maximum);
        return Math.min(result, Math.max(20, available));
    };
    return {
        width: fit(wanted.width, min.width, max.width, tile.width),
        height: fit(wanted.height, min.height, max.height, tile.height)
    };
};

/** A length between an app's minimum (ignored if it does not fit into `limit`) and maximum (0 = none). */
GeometryUtils._limitLength = function(length, minimum, maximum, limit) {
    let result = length;
    if (minimum > result && minimum <= limit) result = minimum;
    if (maximum > 0 && maximum < result) result = maximum;
    return Math.max(20, result);
};

/** The wanted size, as far as the app's limits allow. */
GeometryUtils._getAllowedSize = function(window, wanted, screen) {
    const min = window.minSize;
    const max = window.maxSize;
    return {
        width: GeometryUtils._limitLength(wanted.width, min ? min.width : 0, max ? max.width : 0, screen.width),
        height: GeometryUtils._limitLength(wanted.height, min ? min.height : 0, max ? max.height : 0, screen.height)
    };
};

/** Position closest to `position` where something of this size is inside the monitor. */
GeometryUtils._keepOnScreen = function(position, size, screen) {
    return {
        x: Math.max(screen.x, Math.min(position.x, screen.x + screen.width - size.width)),
        y: Math.max(screen.y, Math.min(position.y, screen.y + screen.height - size.height))
    };
};

/** Moves or resizes a floating window, but not beyond its monitor. */
GeometryUtils.placeFloatingWindow = function(window, rect) {
    const screen = WorkspaceUtils.getWindowOutput(window).geometry;
    const size = GeometryUtils._getAllowedSize(window, rect, screen);
    const position = GeometryUtils._keepOnScreen(rect, size, screen);
    TileNodeUtils.untileWindow(window, false);
    window.frameGeometry = GeometryUtils.toQRect(position.x, position.y, size.width, size.height);
};

/**
 * Moves a window into its tile.
 * @param {KWin.Window} window
 * @param {{x: number, y: number, width: number, height: number, allowOffscreen?: boolean}} rect The tile
 * @param {KWin.Output} output Monitor being laid out. KWin may still report another one for a window on the move.
 */
GeometryUtils.assignWindowRect = function(window, rect, output) {
    if (!isFinite(rect.x) || !isFinite(rect.y) || !isFinite(rect.width) || !isFinite(rect.height)) return;

    const screen = output.geometry;
    const pseudo = !!window._hilbertPseudo;
    const size = pseudo ? GeometryUtils._getPseudoSize(window, rect) : GeometryUtils._getAllowedSize(window, rect, screen);
    let position = rect;
    if (pseudo) {
        position = { x: rect.x + Math.floor((rect.width - size.width) / 2), y: rect.y + Math.floor((rect.height - size.height) / 2) };
    } else if (!rect.allowOffscreen) {
        // For an app that insists on being larger than its tile
        position = GeometryUtils._keepOnScreen(rect, size, screen);
    }

    const target = {
        x: Math.round(position.x), y: Math.round(position.y),
        width: Math.max(20, Math.round(size.width)), height: Math.max(20, Math.round(size.height))
    };
    const last = window._hilbertLastTargetRect;
    const targetChanged = !last || !GeometryUtils.isNear(last, target, 0, 0);
    if (targetChanged) window._hilbertTargetSeq = (window._hilbertTargetSeq || 0) + 1;
    window._hilbertLastTargetRect = target;
    window._hilbertTargetOutput = output.name;
    window._hilbertCellRect = {
        x: Math.round(rect.x), y: Math.round(rect.y),
        width: Math.max(20, Math.round(rect.width)), height: Math.max(20, Math.round(rect.height))
    };

    // KWin would move a maximized or snapped window back sooner or later, even if it is in the right place now
    const held = WorkspaceUtils.isMaximized(window) || TileNodeUtils.isSnapped(window);
    // Apps such as terminals round their size, so a few pixels of difference are fine
    const inPlace = GeometryUtils.isNear(window.frameGeometry, target, pseudo ? 15 : 4, pseudo ? 35 : 8);
    if (!held && !targetChanged && !window._hilbertWasDragged && inPlace) return;
    window._hilbertWasDragged = false;
    if (held) TileNodeUtils.untileWindow(window, true);
    window.frameGeometry = GeometryUtils.toQRect(target.x, target.y, target.width, target.height);
};
