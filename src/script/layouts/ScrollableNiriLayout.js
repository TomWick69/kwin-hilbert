// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { WindowFilter } from "../utils/WindowFilter.js";
import { NiriGrid } from "./niri/NiriGrid.js";
import { NiriViewport } from "./niri/NiriViewport.js";

export class ScrollableNiriLayout extends LayoutEngine {
    constructor() {
        super("niri-scrollable", "Scrollable Columns (Niri)");
        this.scrollOffsets = new Map();
        this.gridStates = new Map();
        this._manualScrollTargets = new Map();
    }

    _getGrid(stateKey) {
        let grid = this.gridStates.get(stateKey);
        if (!grid) {
            grid = new NiriGrid();
            this.gridStates.set(stateKey, grid);
        }
        return grid;
    }

    _getGaps() {
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id) || gaps;
        }
        return {
            outerTop: Math.max(0, typeof gaps.outerTop === "number" && isFinite(gaps.outerTop) ? gaps.outerTop : 8),
            outerBottom: Math.max(0, typeof gaps.outerBottom === "number" && isFinite(gaps.outerBottom) ? gaps.outerBottom : 8),
            outerLeft: Math.max(0, typeof gaps.outerLeft === "number" && isFinite(gaps.outerLeft) ? gaps.outerLeft : 8),
            outerRight: Math.max(0, typeof gaps.outerRight === "number" && isFinite(gaps.outerRight) ? gaps.outerRight : 8),
            innerVert: Math.max(0, typeof gaps.innerVert === "number" && isFinite(gaps.innerVert) ? gaps.innerVert : 8),
            innerHoriz: Math.max(0, typeof gaps.innerHoriz === "number" && isFinite(gaps.innerHoriz) ? gaps.innerHoriz : 8)
        };
    }

    _getWidthSettings(gen) {
        const sizingMode = typeof gen.niriSizingMode === "number" ? gen.niriSizingMode : 0;
        if (sizingMode === 0) {
            return { sizingMode: 0, widthOne: 1.0, widthTwo: 0.5, widthThree: 0.4 };
        }
        if (sizingMode === 1) {
            return { sizingMode: 1, widthOne: 0.65, widthTwo: 0.5, widthThree: 0.4 };
        }
        const w1 = typeof gen.niriWidthOne === "number" ? Math.max(10, Math.min(100, gen.niriWidthOne)) / 100 : 1.0;
        const w2 = typeof gen.niriWidthTwo === "number" ? Math.max(10, Math.min(100, gen.niriWidthTwo)) / 100 : 0.5;
        const w3 = typeof gen.niriWidthThree === "number" ? Math.max(10, Math.min(100, gen.niriWidthThree)) / 100 : 0.4;
        return { sizingMode: 2, widthOne: w1, widthTwo: w2, widthThree: w3 };
    }

    applyLayout(rootTile, windows, output, surfaceId = null) {
        const stateKey = surfaceId || WorkspaceUtils.computeSurfaceId(output, typeof workspace !== "undefined" ? workspace.currentDesktop : null);
        if (!windows || windows.length === 0 || !output) {
            if (stateKey) {
                this.scrollOffsets.delete(stateKey);
                this.gridStates.delete(stateKey);
                this._manualScrollTargets.delete(stateKey);
            }
            return;
        }

        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
            ? this.engine.configManager.getGeneralSettings() : {};
        const scrollMode = gen.niriScrollingMode || 0;
        const edgeClamping = gen.niriEdgeClamping === true;

        const grid = this._getGrid(stateKey);
        grid.syncWindows(windows);

        // Build O(1) collision-proof lookup map once for this layout pass
        const winById = new Map();
        for (let i = 0; i < windows.length; i++) {
            winById.set(grid.getWindowId(windows[i]), windows[i]);
        }

        // Drain any pending custom actions stamped on ANY window (not only activeWindow)
        for (let i = 0; i < windows.length; i++) {
            const w = windows[i];
            if (w && w._hilbertPendingNiriAction) {
                const pendingAction = w._hilbertPendingNiriAction;
                w._hilbertPendingNiriAction = null;
                grid.applyAction(pendingAction, w, safeArea, gaps.innerVert, winById);
            }
        }

        // Automatically split columns whose hard minSize.height values exceed safeArea.height
        grid.enforceVerticalFit(safeArea.height, gaps.innerVert, winById);

        const ws = this._getWidthSettings(gen);
        const registry = this.engine ? this.engine.registry : null;
        const colWidths = NiriViewport.calculateColumnWidths(
            grid, windows, safeArea, ws.widthOne, ws.widthTwo, ws.widthThree,
            gaps.innerHoriz, ws.sizingMode, winById, registry
        );

        let activeColIdx = -1;
        if (typeof workspace !== "undefined" && workspace.activeWindow) {
            const actId = grid.getWindowId(workspace.activeWindow);
            for (let c = 0; c < grid.columns.length; c++) {
                if (grid.columns[c].windowIds.indexOf(actId) !== -1) {
                    activeColIdx = c;
                    break;
                }
            }
        }

        let currentScrollPx = this.scrollOffsets.get(stateKey) || 0;
        const manualTarget = this._manualScrollTargets.get(stateKey);
        if (manualTarget) {
            this._manualScrollTargets.delete(stateKey);
        }

        if (manualTarget && manualTarget.col === activeColIdx) {
            currentScrollPx = manualTarget.scrollPx;
        } else if (activeColIdx !== -1) {
            let activeWinLeft = 0;
            for (let i = 0; i < activeColIdx; i++) {
                activeWinLeft += colWidths[i] + gaps.innerHoriz;
            }
            const activeWinWidth = colWidths[activeColIdx];
            const defaultW = Math.floor(safeArea.width * ws.widthThree);
            currentScrollPx = NiriViewport.calculateScrollOffset(
                scrollMode, edgeClamping, currentScrollPx,
                activeWinLeft, activeWinWidth, safeArea.width,
                defaultW, gaps.innerHoriz, grid.columns.length, activeColIdx
            );
        }

        let totalContentWidth = grid.columns.length > 1 ? (grid.columns.length - 1) * gaps.innerHoriz : 0;
        for (let i = 0; i < colWidths.length; i++) totalContentWidth += colWidths[i];
        currentScrollPx = NiriViewport.applyGracefulClamping(currentScrollPx, totalContentWidth, safeArea.width, edgeClamping, scrollMode);
        this.scrollOffsets.set(stateKey, currentScrollPx);

        const outGeo = output ? output.geometry : null;
        let currentX = safeArea.x - currentScrollPx;
        for (let c = 0; c < grid.columns.length; c++) {
            const col = grid.columns[c];
            const w = colWidths[c];
            const colWindows = [];
            for (let k = 0; k < col.windowIds.length; k++) {
                const winObj = winById.get(col.windowIds[k]);
                if (winObj) colWindows.push(winObj);
            }

            const colLen = colWindows.length;
            if (colLen === 0) {
                currentX += w + gaps.innerHoriz;
                continue;
            }

            const weights = new Array(colLen);
            const minHeights = new Array(colLen);
            for (let r = 0; r < colLen; r++) {
                const win = colWindows[r];
                const winId = grid.getWindowId(win);
                weights[r] = (col.heightRatios && typeof col.heightRatios[winId] === "number" && col.heightRatios[winId] > 0)
                    ? col.heightRatios[winId]
                    : (1.0 / colLen);
                minHeights[r] = NiriGrid.getWindowMinHeight(win, safeArea.height);
            }

            const dist = GeometryUtils.distributeSizes(safeArea.height, colLen, gaps.innerVert, weights, minHeights);
            const heights = dist.sizes;
            const effVertGap = dist.gap;
            const usableH = Math.max(colLen, safeArea.height - (colLen - 1) * effVertGap);

            let currentY = safeArea.y;
            for (let r = 0; r < colLen; r++) {
                const win = colWindows[r];
                const actualH = heights[r];
                win._hilbertNiriColUsableH = usableH;

                let box = win._hilbertNiriBox;
                if (box) {
                    box.x = currentX; box.y = currentY; box.width = w; box.height = actualH; box.allowOffscreenX = true;
                } else {
                    box = { x: currentX, y: currentY, width: w, height: actualH, allowOffscreenX: true };
                    win._hilbertNiriBox = box;
                }
                GeometryUtils.assignWindowRect(win, box);

                // Detect synchronous KWin keepInArea(100px) pull-back on offscreen columns so EngineDispatcher corrects it immediately
                if (outGeo && this.engine) {
                    const tr = win._hilbertLastTargetRect;
                    const fg = win.frameGeometry;
                    if (tr && fg && (tr.x < outGeo.x || tr.x + tr.width > outGeo.x + outGeo.width)) {
                        if (Math.abs(fg.x - tr.x) > 4 && Math.abs(fg.width - tr.width) <= 12) {
                            if (!this.engine._pendingNiriDriftWindows) this.engine._pendingNiriDriftWindows = [];
                            this.engine._pendingNiriDriftWindows.push(win);
                        }
                    }
                }

                currentY += actualH + effVertGap;
            }
            currentX += w + gaps.innerHoriz;
        }
    }

    handleWindowInteractiveEvent(window, output, windows, isDrop = false) {
        if (!window || !windows) return;
        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);

        const area = WorkspaceUtils.getUsableArea(output, window);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        let dragAction = 0;
        const cm = this.configManager || (this.engine && this.engine.configManager);
        if (cm && typeof cm.getGeneralSettings === "function") {
            const gen = cm.getGeneralSettings();
            if (typeof gen.dragAction === "number") dragAction = gen.dragAction;
        }
        return grid.handleInteractiveEvent(window, windows, isDrop, safeArea, dragAction, null, gaps.innerVert);
    }

    swapWindows(winA, winB, output) {
        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);

        const success = grid.swapWindows(winA, winB);
        if (success && typeof print !== "undefined") print(`[Hilbert Niri] Natively swapped windows in 2D Grid!`);
        return success;
    }

    resizeWindow(window, dir, step, output) {
        if (!window || !output) return false;
        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);

        const area = WorkspaceUtils.getUsableArea(output, window);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
            ? this.engine.configManager.getGeneralSettings() : {};
        const widthOneRatio = (typeof gen.niriWidthOne === "number" ? Math.max(10, Math.min(100, gen.niriWidthOne)) : 100) / 100;

        return grid.resizeWindow(window, dir, step, widthOneRatio, safeArea);
    }

    scrollViewport(dir, output, windows) {
        if (!output || !windows || windows.length === 0) return false;
        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);
        grid.syncWindows(windows);

        const count = grid.columns.length;
        if (count <= 1) return false;

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
            ? this.engine.configManager.getGeneralSettings() : {};
        const scrollMode = gen.niriScrollingMode || 0;
        const edgeClamping = gen.niriEdgeClamping === true;
        const ws = this._getWidthSettings(gen);

        const winById = new Map();
        for (let i = 0; i < windows.length; i++) {
            winById.set(grid.getWindowId(windows[i]), windows[i]);
        }

        const registry = this.engine ? this.engine.registry : null;
        const colWidths = NiriViewport.calculateColumnWidths(
            grid, windows, safeArea, ws.widthOne, ws.widthTwo, ws.widthThree,
            gaps.innerHoriz, ws.sizingMode, winById, registry
        );
        let totalContentWidth = (count - 1) * gaps.innerHoriz;
        for (let i = 0; i < colWidths.length; i++) totalContentWidth += colWidths[i];

        // Preserve exact currentScrollPx (including negative centered offsets in Strict Center mode!)
        const currentScrollPx = this.scrollOffsets.has(stateKey) ? this.scrollOffsets.get(stateKey) : 0;

        const colLefts = new Array(count);
        const colRights = new Array(count);
        let acc = 0;
        for (let c = 0; c < count; c++) {
            colLefts[c] = acc;
            colRights[c] = acc + colWidths[c];
            acc += colWidths[c] + gaps.innerHoriz;
        }

        let activeColIdx = -1;
        if (typeof workspace !== "undefined" && workspace.activeWindow) {
            const actId = grid.getWindowId(workspace.activeWindow);
            for (let c = 0; c < count; c++) {
                if (grid.columns[c].windowIds.indexOf(actId) !== -1) {
                    activeColIdx = c;
                    break;
                }
            }
        }

        let targetCol = -1;
        let newScrollPx = currentScrollPx;

        if (scrollMode === 0) {
            // Strict Center: step cleanly 1 column at a time without skipping columns or fighting negative offsets
            if (dir === "right") {
                if (activeColIdx === -1) targetCol = Math.min(count - 1, 1);
                else if (activeColIdx < count - 1) targetCol = activeColIdx + 1;
                else return false;
            } else if (dir === "left") {
                if (activeColIdx === -1) targetCol = 0;
                else if (activeColIdx > 0) targetCol = activeColIdx - 1;
                else return false;
            } else {
                return false;
            }
            const minX = Math.max(0, Math.floor((safeArea.width - colWidths[targetCol]) / 2));
            newScrollPx = colLefts[targetCol] - minX;
            newScrollPx = NiriViewport.applyGracefulClamping(newScrollPx, totalContentWidth, safeArea.width, edgeClamping, scrollMode);
        } else {
            if (totalContentWidth <= safeArea.width) return false;
            const maxScroll = totalContentWidth - safeArea.width;
            const peekMargin = NiriViewport.getPeekWidth(safeArea.width) + gaps.innerHoriz;

            if (dir === "right") {
                for (let c = 0; c < count; c++) {
                    if (colRights[c] - currentScrollPx > safeArea.width + 2) {
                        targetCol = c;
                        break;
                    }
                }
                if (targetCol === -1) {
                    if (activeColIdx !== -1 && activeColIdx < count - 1) targetCol = activeColIdx + 1;
                    else return false;
                }
                const rightMargin = (targetCol < count - 1) ? peekMargin : 0;
                newScrollPx = colRights[targetCol] - (safeArea.width - rightMargin);
            } else if (dir === "left") {
                for (let c = count - 1; c >= 0; c--) {
                    if (colLefts[c] - currentScrollPx < -2) {
                        targetCol = c;
                        break;
                    }
                }
                if (targetCol === -1) {
                    if (activeColIdx !== -1 && activeColIdx > 0) targetCol = activeColIdx - 1;
                    else return false;
                }
                const leftMargin = (targetCol > 0) ? peekMargin : 0;
                newScrollPx = colLefts[targetCol] - leftMargin;
            } else {
                return false;
            }
            newScrollPx = Math.max(0, Math.min(maxScroll, Math.round(newScrollPx)));
        }

        this.scrollOffsets.set(stateKey, newScrollPx);
        this._manualScrollTargets.set(stateKey, { col: targetCol, scrollPx: newScrollPx });

        // Focus target column without triggering a redundant double-retile from windowActivated
        const colWinIds = grid.columns[targetCol].windowIds;
        if (colWinIds && colWinIds.length > 0 && typeof workspace !== "undefined") {
            const targetWin = winById.get(colWinIds[0]);
            if (targetWin && workspace.activeWindow !== targetWin) {
                if (this.engine) this.engine._suppressActivateRetile = true;
                try {
                    workspace.activeWindow = targetWin;
                } finally {
                    if (this.engine) this.engine._suppressActivateRetile = false;
                }
            }
        }
        return true;
    }

    handleCustomAction(action, window, output) {
        if (!output || !this.engine) return false;
        const desktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);
        let windows = this.engine.windowOrderMap ? this.engine.windowOrderMap.get(surfaceId) : null;
        if (!windows || windows.length === 0) {
            windows = WindowFilter.getValidWindowsForSurface(output, desktop, this.engine) || [];
        }

        if (action === "scroll_left" || action === "scroll_right") {
            return this.scrollViewport(action === "scroll_right" ? "right" : "left", output, windows);
        }

        if (!window || windows.length === 0) return false;
        const area = WorkspaceUtils.getUsableArea(output, window);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        const grid = this._getGrid(surfaceId);
        grid.syncWindows(windows);
        const winById = new Map();
        for (let i = 0; i < windows.length; i++) {
            winById.set(grid.getWindowId(windows[i]), windows[i]);
        }
        // Execute synchronously (eliminates stuck _hilbertPendingNiriAction flags when focus changes)
        return grid.applyAction(action, window, safeArea, gaps.innerVert, winById);
    }
}
