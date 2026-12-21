// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

export const GeometryUtils = {};

GeometryUtils._qrectFactory = null;

GeometryUtils.resetCache = function() {
        GeometryUtils._qrectFactory = null;
    };

GeometryUtils.toQRect = function(x, y, width, height) {
        const rx = Math.round(x);
        const ry = Math.round(y);
        const rw = Math.max(20, Math.round(width));
        const rh = Math.max(20, Math.round(height));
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

GeometryUtils.centerAndOptimizeFloatingWindow = function(window, savedGeometry, staggerOffset = 0) {
        if (!window || !window.normalWindow) return;
        const output = window.output || workspace.activeScreen || workspace.screens[0];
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
            if (typeof window.maxSize.width === "number" && window.maxSize.width > 0 && window.maxSize.width >= targetW) targetW = Math.min(targetW, window.maxSize.width);
            if (typeof window.maxSize.height === "number" && window.maxSize.height > 0 && window.maxSize.height >= targetH) targetH = Math.min(targetH, window.maxSize.height);
        }

        targetW = Math.min(targetW, Math.max(300, area.width - 80));
        targetH = Math.min(targetH, Math.max(200, area.height - 80));

        const px = area.x + Math.floor((area.width - targetW) / 2) + staggerOffset;
        const py = area.y + Math.floor((area.height - targetH) / 2) + staggerOffset;

        const fg = window.frameGeometry;
        const needsUpdate = !fg || Math.abs(fg.x - px) > 3 || Math.abs(fg.y - py) > 3 || Math.abs(fg.width - targetW) > 4 || Math.abs(fg.height - targetH) > 4;
        if (needsUpdate) {
            TileNodeUtils.untileWindow(window, true);
            window.frameGeometry = GeometryUtils.toQRect(px, py, targetW, targetH);
        }
    }

GeometryUtils.assignWindowRect = function(window, rect) {

        if (!window || !window.normalWindow || !rect) return;

        const toQRect = GeometryUtils.toQRect;
        const fg = window.frameGeometry;
        const maxMode = window.maximizeMode;
        const isMaximized = typeof maxMode === "number" && maxMode !== 0;

        if (window._hilbertPseudo) {
            const pfg = fg || { width: 600, height: 400, x: 0, y: 0 };
            const pw = Math.min(Math.max(100, pfg.width), Math.max(100, rect.width));
            const ph = Math.min(Math.max(100, pfg.height), Math.max(100, rect.height));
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

            const waylandMatches = Math.abs(pfg.x - targetGeo.x) <= 15 && Math.abs(pfg.y - targetGeo.y) <= 15 && Math.abs(pfg.width - targetGeo.width) <= 35 && Math.abs(pfg.height - targetGeo.height) <= 35;
            if (targetChanged || !waylandMatches || isMaximized) {
                if (isMaximized || window.tile !== null || (window.quickTileMode && window.quickTileMode !== 0)) {
                    TileNodeUtils.untileWindow(window, true);
                }
                window.frameGeometry = targetGeo;
            }
            const cell = window._hilbertCellRect;
            if (cell) {
                cell.x = rect.x; cell.y = rect.y; cell.width = rect.width; cell.height = rect.height;
            } else {
                window._hilbertCellRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
            }
            return;
        }

        let w = Math.max(20, rect.width);
        let h = Math.max(20, rect.height);

        const output = window.output || workspace.activeScreen || workspace.screens[0];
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
        const rwCell = Math.round(rect.width);
        const rhCell = Math.round(rect.height);
        const cell = window._hilbertCellRect;
        if (cell) {
            cell.x = rxCell; cell.y = ryCell; cell.width = rwCell; cell.height = rhCell;
        } else {
            window._hilbertCellRect = { x: rxCell, y: ryCell, width: rwCell, height: rhCell };
        }

        let targetX = rect.x;
        let targetY = rect.y;

        // Screen Edge Clamping (ensure window stays inside screen bounds without centering across left/top neighbors)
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
                print("[Hilbert WorkspaceUtils] ERROR setting frameGeometry: " + e);
            }
        }
    }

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
                
                // Check if dropped center falls within the target's bounding box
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
    }

WorkspaceUtils.perDesktopIsolation = true;
