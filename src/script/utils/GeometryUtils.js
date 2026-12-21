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

GeometryUtils.centerAndOptimizeFloatingWindow = function(window, savedGeometry, staggerOffset = 0) {
    if (!window || !window.normalWindow) return;
    const output = window.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
    const area = WorkspaceUtils.getUsableArea(output, window);
    if (!area) return;

    let targetW = 0;
    let targetH = 0;

    const checkGeo = savedGeometry || window.frameGeometry;
    const isTiledOrHuge = checkGeo && (checkGeo.width >= area.width - 80 || checkGeo.height >= area.height - 80 || checkGeo.height >= area.height * 0.82 || window.fullScreen || window.maximizeMode !== 0);
    const isTooSmall = !checkGeo || checkGeo.width < 300 || checkGeo.height < 200;

    if (checkGeo && savedGeometry && !isTiledOrHuge && !isTooSmall) {
        targetW = checkGeo.width;
        targetH = checkGeo.height;
    } else {
        targetW = Math.floor(area.width * 0.62);
        targetH = Math.floor(area.height * 0.65);
    }

    if (window.minSize) {
        if (typeof window.minSize.width === "number" && window.minSize.width > 0) targetW = Math.max(targetW, window.minSize.width);
        if (typeof window.minSize.height === "number" && window.minSize.height > 0) targetH = Math.max(targetH, window.minSize.height);
    }
    if (window.maxSize) {
        if (typeof window.maxSize.width === "number" && window.maxSize.width > 0 && window.maxSize.width < targetW) {
            targetW = window.maxSize.width;
        }
        if (typeof window.maxSize.height === "number" && window.maxSize.height > 0 && window.maxSize.height < targetH) {
            targetH = window.maxSize.height;
        }
    }

    const maxCapW = area.width > 80 ? (area.width - 80) : Math.max(20, area.width);
    const maxCapH = area.height > 80 ? (area.height - 80) : Math.max(20, area.height);
    targetW = Math.max(20, Math.min(targetW, maxCapW));
    targetH = Math.max(20, Math.min(targetH, maxCapH));

    // Re-apply maxSize strictly in case maxCap exceeded it (already handled above) and ensure target fits monitor
    targetW = Math.min(targetW, Math.max(20, area.width));
    targetH = Math.min(targetH, Math.max(20, area.height));

    const baseX = area.x + Math.floor((area.width - targetW) / 2);
    const baseY = area.y + Math.floor((area.height - targetH) / 2);
    const safeOffset = (typeof staggerOffset === "number" && isFinite(staggerOffset) && staggerOffset > 0) ? Math.round(staggerOffset) : 0;

    let px = baseX;
    let py = baseY;
    if (safeOffset > 0) {
        const marginX = Math.min(24, Math.max(0, Math.floor((area.width - targetW) / 4)));
        const marginY = Math.min(24, Math.max(0, Math.floor((area.height - targetH) / 4)));
        const minX = area.x + marginX;
        const maxX = Math.max(minX, area.x + area.width - targetW - marginX);
        const minY = area.y + marginY;
        const maxY = Math.max(minY, area.y + area.height - targetH - marginY);
        const spanX = maxX - minX + 1;
        const spanY = maxY - minY + 1;
        px = minX + (((baseX - minX) + safeOffset) % spanX);
        py = minY + (((baseY - minY) + safeOffset) % spanY);
    }

    // Hard viewport clamp: never place floating windows outside monitor bounds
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

GeometryUtils.assignWindowRect = function(window, rect) {
    if (!window || !window.normalWindow || !rect) return;
    if (!isFinite(rect.x) || !isFinite(rect.y) || !isFinite(rect.width) || !isFinite(rect.height)) return;

    const toQRect = GeometryUtils.toQRect;
    const fg = window.frameGeometry;
    const maxMode = window.maximizeMode;
    const isMaximized = typeof maxMode === "number" && maxMode !== 0;

    if (window._hilbertPseudo) {
        const pseudoSrc = window._hilbertPseudoSize || fg || { width: 600, height: 400 };
        let desiredW = Math.max(100, pseudoSrc.width || 600);
        let desiredH = Math.max(100, pseudoSrc.height || 400);
        if (window.minSize) {
            if (typeof window.minSize.width === "number" && window.minSize.width > 0) desiredW = Math.max(desiredW, window.minSize.width);
            if (typeof window.minSize.height === "number" && window.minSize.height > 0) desiredH = Math.max(desiredH, window.minSize.height);
        }
        if (window.maxSize) {
            if (typeof window.maxSize.width === "number" && window.maxSize.width > 0) desiredW = Math.min(desiredW, window.maxSize.width);
            if (typeof window.maxSize.height === "number" && window.maxSize.height > 0) desiredH = Math.min(desiredH, window.maxSize.height);
        }

        const pw = Math.min(desiredW, Math.max(20, rect.width));
        const ph = Math.min(desiredH, Math.max(20, rect.height));
        const px = rect.x + Math.floor((rect.width - pw) / 2);
        const py = rect.y + Math.floor((rect.height - ph) / 2);
        const targetGeo = toQRect(px, py, pw, ph);
        const lastTarget = window._hilbertLastTargetRect;
        const targetChanged = !lastTarget || lastTarget.x !== targetGeo.x || lastTarget.y !== targetGeo.y || lastTarget.width !== targetGeo.width || lastTarget.height !== targetGeo.height;
        if (lastTarget) {
            lastTarget.x = targetGeo.x; lastTarget.y = targetGeo.y; lastTarget.width = targetGeo.width; lastTarget.height = targetGeo.height;
        } else {
            window._hilbertLastTargetRect = { x: targetGeo.x, y: targetGeo.y, width: targetGeo.width, height: targetGeo.height };
        }

        const waylandMatches = fg && Math.abs(fg.x - targetGeo.x) <= 15 && Math.abs(fg.y - targetGeo.y) <= 15 && Math.abs(fg.width - targetGeo.width) <= 35 && Math.abs(fg.height - targetGeo.height) <= 35;
        if (targetChanged || !waylandMatches || isMaximized) {
            if (isMaximized || window.tile !== null || (window.quickTileMode && window.quickTileMode !== 0)) {
                TileNodeUtils.untileWindow(window, true);
            }
            window.frameGeometry = targetGeo;
        }
        const cell = window._hilbertCellRect;
        if (cell) {
            cell.x = Math.round(rect.x); cell.y = Math.round(rect.y); cell.width = Math.round(rect.width); cell.height = Math.round(rect.height);
        } else {
            window._hilbertCellRect = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
        }
        return;
    }

    let w = Math.max(20, rect.width);
    let h = Math.max(20, rect.height);

    const output = window.output || workspace.activeScreen || (workspace.screens && workspace.screens[0]);
    const outGeo = output ? output.geometry : null;
    const screenW = (outGeo && outGeo.width > 100) ? outGeo.width : 1920;
    const screenH = (outGeo && outGeo.height > 100) ? outGeo.height : 1080;

    const minSize = window.minSize;
    if (minSize) {
        const minW = minSize.width;
        const minH = minSize.height;
        if (typeof minW === "number" && minW > 0 && minW <= screenW && minW > w) w = minW;
        if (typeof minH === "number" && minH > 0 && minH <= screenH && minH > h) h = minH;
    }
    const maxSize = window.maxSize;
    if (maxSize) {
        const maxW = maxSize.width;
        const maxH = maxSize.height;
        if (typeof maxW === "number" && maxW > 0 && maxW < w) w = Math.max(20, maxW);
        if (typeof maxH === "number" && maxH > 0 && maxH < h) h = Math.max(20, maxH);
    }

    const rxCell = Math.round(rect.x);
    const ryCell = Math.round(rect.y);
    const rwCell = Math.max(20, Math.round(rect.width));
    const rhCell = Math.max(20, Math.round(rect.height));
    const cell = window._hilbertCellRect;
    if (cell) {
        cell.x = rxCell; cell.y = ryCell; cell.width = rwCell; cell.height = rhCell;
    } else {
        window._hilbertCellRect = { x: rxCell, y: ryCell, width: rwCell, height: rhCell };
    }

    let targetX = rect.x;
    let targetY = rect.y;

    if (outGeo) {
        if (!rect.allowOffscreenX) {
            const screenX = outGeo.x;
            targetX = Math.max(screenX, Math.min(targetX, screenX + screenW - w));
        }
        if (!rect.allowOffscreenY) {
            const screenY = outGeo.y;
            targetY = Math.max(screenY, Math.min(targetY, screenY + screenH - h));
        }
    }

    const rx = Math.round(targetX);
    const ry = Math.round(targetY);
    const rw = Math.max(20, Math.round(w));
    const rh = Math.max(20, Math.round(h));

    const lastTarget = window._hilbertLastTargetRect;
    const targetChanged = !lastTarget || lastTarget.x !== rx || lastTarget.y !== ry || lastTarget.width !== rw || lastTarget.height !== rh;
    if (lastTarget) {
        lastTarget.x = rx; lastTarget.y = ry; lastTarget.width = rw; lastTarget.height = rh;
    } else {
        window._hilbertLastTargetRect = { x: rx, y: ry, width: rw, height: rh };
    }
    if (targetChanged) {
        window._hilbertTargetSeq = (window._hilbertTargetSeq || 0) + 1;
    }

    const waylandMatches = !isMaximized && fg && Math.abs(fg.x - rx) <= 4 && Math.abs(fg.y - ry) <= 4 && Math.abs(fg.width - rw) <= 8 && Math.abs(fg.height - rh) <= 8;
    if (targetChanged || !waylandMatches) {
        if (isMaximized || window.tile !== null || (window.quickTileMode && window.quickTileMode !== 0)) {
            TileNodeUtils.untileWindow(window, true);
        }
        try {
            window.frameGeometry = toQRect(rx, ry, rw, rh);
        } catch (e) {
            print("[Hilbert GeometryUtils] ERROR setting frameGeometry: " + e);
        }
    }
};

GeometryUtils.swapWindowsIfDropped = function(draggedWindow, windows, registry) {
    if (!draggedWindow || !windows || !registry) return false;
    try {
        const geom = draggedWindow.frameGeometry;
        if (!geom) return false;

        const centerX = geom.x + geom.width / 2.0;
        const centerY = geom.y + geom.height / 2.0;

        for (let i = 0; i < windows.length; i++) {
            const target = windows[i];
            if (target === draggedWindow || !target.frameGeometry) continue;

            const tx = target.frameGeometry.x;
            const ty = target.frameGeometry.y;
            const tw = target.frameGeometry.width;
            const th = target.frameGeometry.height;

            if (centerX >= tx && centerX <= tx + tw && centerY >= ty && centerY <= ty + th) {
                const entryA = registry.getEntry(draggedWindow);
                const entryB = registry.getEntry(target);
                if (entryA && entryB && typeof entryA.layoutPosition === "number" && typeof entryB.layoutPosition === "number") {
                    const temp = entryA.layoutPosition;
                    entryA.layoutPosition = entryB.layoutPosition;
                    entryB.layoutPosition = temp;
                    print(`[Hilbert] Universal swap: swapped positions of '${draggedWindow.caption}' and '${target.caption}'`);
                    return true;
                }
                break;
            }
        }
    } catch (e) {
        print(`[Hilbert] Error in swapWindowsIfDropped: ${e}`);
    }
    return false;
};
