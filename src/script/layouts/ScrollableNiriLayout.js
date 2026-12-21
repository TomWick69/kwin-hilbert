// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

import { LayoutEngine } from "../core/LayoutEngine.js";
import { WorkspaceUtils } from "../utils/WorkspaceUtils.js";
import { GeometryUtils } from "../utils/GeometryUtils.js";
import { NiriGrid } from "./niri/NiriGrid.js";
import { NiriViewport } from "./niri/NiriViewport.js";

export class ScrollableNiriLayout extends LayoutEngine {
    constructor() {
        super("niri-scrollable", "Scrollable Columns (Niri)");
        this.scrollOffsets = new Map();
        this.gridStates = new Map();
    }

    _getGrid(stateKey) {
        let grid = this.gridStates.get(stateKey);
        if (!grid) {
            grid = new NiriGrid();
            this.gridStates.set(stateKey, grid);
        }
        return grid;
    }

    applyLayout(rootTile, windows, output, surfaceId = null) {
        const stateKey = surfaceId || WorkspaceUtils.computeSurfaceId(output, typeof workspace !== "undefined" ? workspace.currentDesktop : null);
        if (!windows || windows.length === 0 || !output) {
            if (stateKey) {
                this.scrollOffsets.delete(stateKey);
                this.gridStates.delete(stateKey);
            }
            return;
        }

        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id);
        }
        
        const safeArea = {
            x: area.x + gaps.outerLeft,
            y: area.y + gaps.outerTop,
            width: Math.max(100, area.width - (gaps.outerLeft + gaps.outerRight)),
            height: Math.max(100, area.height - (gaps.outerTop + gaps.outerBottom))
        };

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function") ? this.engine.configManager.getGeneralSettings() : {};
        const scrollMode = gen.niriScrollingMode || 0;
        const edgeClamping = gen.niriEdgeClamping === true;

        // Build O(1) lookup map once for this layout pass
        const winById = new Map();
        for (let i = 0; i < windows.length; i++) {
            winById.set(String(windows[i].internalId), windows[i]);
        }

        const grid = this._getGrid(stateKey);
        grid.syncWindows(windows);

        // Process any pending keyboard actions (consume left/right, stack toggle)
        if (typeof workspace !== "undefined" && workspace.activeWindow && workspace.activeWindow._hilbertPendingNiriAction) {
            const osdCallback = this.engine && this.engine.sendOsdMessage ? this.engine.sendOsdMessage.bind(this.engine) : null;
            grid.handleInteractiveEvent(workspace.activeWindow, windows, false, osdCallback, safeArea, 0, winById);
        }

        let widthOne = typeof gen.niriWidthOne === "number" ? gen.niriWidthOne / 100 : 1.0;
        let widthTwo = typeof gen.niriWidthTwo === "number" ? gen.niriWidthTwo / 100 : 0.5;
        let widthThree = typeof gen.niriWidthThree === "number" ? gen.niriWidthThree / 100 : 0.4;
        
        if (gen.niriSizingMode === 0) { // Fancy Auto
            widthOne = 1.0; widthTwo = 0.5; widthThree = 0.4;
        } else if (gen.niriSizingMode === 1) { // Baked App Preferred
            widthOne = 0.0; widthTwo = 0.0; widthThree = 0.0;
        }

        const sizingMode = typeof gen.niriSizingMode === "number" ? gen.niriSizingMode : 0;
        const colWidths = NiriViewport.calculateColumnWidths(grid, windows, safeArea, widthOne, widthTwo, widthThree, gaps.innerHoriz, sizingMode, winById);

        let activeColIdx = -1;
        if (typeof workspace !== "undefined" && workspace.activeWindow) {
            const actId = String(workspace.activeWindow.internalId);
            for (let c = 0; c < grid.columns.length; c++) {
                if (grid.columns[c].windowIds.indexOf(actId) !== -1) {
                    activeColIdx = c;
                    break;
                }
            }
        }

        let currentScrollPx = this.scrollOffsets.get(stateKey) || 0;

        if (activeColIdx !== -1) {
            let activeWinLeft = 0;
            for (let i = 0; i < activeColIdx; i++) {
                activeWinLeft += colWidths[i] + gaps.innerHoriz;
            }
            const activeWinWidth = colWidths[activeColIdx];
            const defaultW = Math.floor(safeArea.width * widthThree);
            
            currentScrollPx = NiriViewport.calculateScrollOffset(scrollMode, edgeClamping, currentScrollPx, activeWinLeft, activeWinWidth, safeArea.width, defaultW, gaps.innerHoriz, grid.columns.length, activeColIdx);
        }

        let totalContentWidth = grid.columns.length > 1 ? (grid.columns.length - 1) * gaps.innerHoriz : 0;
        for (let i = 0; i < colWidths.length; i++) totalContentWidth += colWidths[i];
        currentScrollPx = NiriViewport.applyGracefulClamping(currentScrollPx, totalContentWidth, safeArea.width, edgeClamping, scrollMode);
        this.scrollOffsets.set(stateKey, currentScrollPx);

        let currentX = safeArea.x - currentScrollPx;
        for (let c = 0; c < grid.columns.length; c++) {
            const col = grid.columns[c];
            const w = colWidths[c];
            const colWindows = [];
            for (let k = 0; k < col.windowIds.length; k++) {
                const winObj = winById.get(col.windowIds[k]);
                if (winObj) colWindows.push(winObj);
            }
            
            let currentY = safeArea.y;
            const colLen = colWindows.length;
            const usableHeightForCol = safeArea.height - (colLen > 1 ? (colLen - 1) * gaps.innerVert : 0);

            for (let r = 0; r < colLen; r++) {
                const win = colWindows[r];
                const winId = String(win.internalId);
                const ratio = (col.heightRatios && typeof col.heightRatios[winId] === "number") ? col.heightRatios[winId] : (1.0 / colLen);
                
                const actualH = (r === colLen - 1) ? (safeArea.height - (currentY - safeArea.y)) : Math.floor(usableHeightForCol * ratio);
                
                let box = win._hilbertNiriBox;
                if (box) {
                    box.x = currentX; box.y = currentY; box.width = w; box.height = actualH; box.allowOffscreenX = true;
                } else {
                    box = { x: currentX, y: currentY, width: w, height: actualH, allowOffscreenX: true };
                    win._hilbertNiriBox = box;
                }
                GeometryUtils.assignWindowRect(win, box);
                
                currentY += actualH + gaps.innerVert;
            }
            currentX += w + gaps.innerHoriz;
        }
    }

    handleWindowInteractiveEvent(window, output, windows, isDrop = false) {
        if (!window || !windows) return;
        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);

        const safeArea = (typeof WorkspaceUtils !== "undefined") ? WorkspaceUtils.getUsableArea(output, window) : output.geometry;
        const osdCallback = this.engine && this.engine.sendOsdMessage ? this.engine.sendOsdMessage.bind(this.engine) : null;
        let dragAction = 0;
        const cm = this.configManager || (this.engine && this.engine.configManager);
        if (cm && typeof cm.getGeneralSettings === "function") {
            const gen = cm.getGeneralSettings();
            if (typeof gen.dragAction === "number") dragAction = gen.dragAction;
        }
        return grid.handleInteractiveEvent(window, windows, isDrop, osdCallback, safeArea, dragAction);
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

        const widthOneRatio = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function") 
            ? (this.engine.configManager.getGeneralSettings().niriWidthOne || 100) / 100 : 1.0;

        return grid.resizeWindow(window, dir, step, widthOneRatio);
    }

    scrollViewport(dir, output, windows) {
        if (!output || !windows || windows.length === 0) return false;
        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        let gaps = { outerTop: 8, outerBottom: 8, outerLeft: 8, outerRight: 8, innerVert: 8, innerHoriz: 8 };
        if (this.engine && this.engine.configManager && typeof this.engine.configManager.getGapsForLayout === "function") {
            gaps = this.engine.configManager.getGapsForLayout(this.id);
        }
        const safeArea = {
            x: area.x + gaps.outerLeft,
            y: area.y + gaps.outerTop,
            width: Math.max(100, area.width - (gaps.outerLeft + gaps.outerRight)),
            height: Math.max(100, area.height - (gaps.outerTop + gaps.outerBottom))
        };

        const currentDesktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        const stateKey = WorkspaceUtils.computeSurfaceId(output, currentDesktop);
        const grid = this._getGrid(stateKey);
        grid.syncWindows(windows);

        const count = grid.columns.length;
        if (count <= 1) return false;

        const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function") ? this.engine.configManager.getGeneralSettings() : {};
        let widthOne = typeof gen.niriWidthOne === "number" ? gen.niriWidthOne / 100 : 1.0;
        let widthTwo = typeof gen.niriWidthTwo === "number" ? gen.niriWidthTwo / 100 : 0.5;
        let widthThree = typeof gen.niriWidthThree === "number" ? gen.niriWidthThree / 100 : 0.4;
        const sizingMode = typeof gen.niriSizingMode === "number" ? gen.niriSizingMode : 0;
        if (sizingMode === 0) { widthOne = 1.0; widthTwo = 0.5; widthThree = 0.4; }
        else if (sizingMode === 1) { widthOne = 0.0; widthTwo = 0.0; widthThree = 0.0; }

        const winById = new Map();
        for (let i = 0; i < windows.length; i++) {
            winById.set(String(windows[i].internalId), windows[i]);
        }

        const colWidths = NiriViewport.calculateColumnWidths(grid, windows, safeArea, widthOne, widthTwo, widthThree, gaps.innerHoriz, sizingMode, winById);
        let totalContentWidth = (count - 1) * gaps.innerHoriz;
        for (let i = 0; i < colWidths.length; i++) totalContentWidth += colWidths[i];
        if (totalContentWidth <= safeArea.width) return false;

        const maxScroll = totalContentWidth - safeArea.width;
        const currentScrollPx = Math.max(0, Math.min(maxScroll, this.scrollOffsets.get(stateKey) || 0));

        const colLefts = [];
        const colRights = [];
        let acc = 0;
        for (let c = 0; c < count; c++) {
            colLefts.push(acc);
            colRights.push(acc + colWidths[c]);
            acc += colWidths[c] + gaps.innerHoriz;
        }

        const peekMargin = NiriViewport.getPeekWidth(safeArea.width) + gaps.innerHoriz;
        let targetCol = -1;
        let newScrollPx = currentScrollPx;

        if (dir === "right") {
            // Find the first column extending off the right edge of the viewport
            for (let c = 0; c < count; c++) {
                if (colRights[c] - currentScrollPx > safeArea.width + 2) {
                    targetCol = c;
                    break;
                }
            }
            if (targetCol === -1) return false;
            const rightMargin = (targetCol < count - 1) ? peekMargin : 0;
            newScrollPx = colRights[targetCol] - (safeArea.width - rightMargin);
        } else if (dir === "left") {
            // Find the rightmost column extending off the left edge of the viewport
            for (let c = count - 1; c >= 0; c--) {
                if (colLefts[c] - currentScrollPx < -2) {
                    targetCol = c;
                    break;
                }
            }
            if (targetCol === -1) return false;
            const leftMargin = (targetCol > 0) ? peekMargin : 0;
            newScrollPx = colLefts[targetCol] - leftMargin;
        } else {
            return false;
        }

        newScrollPx = Math.max(0, Math.min(maxScroll, Math.round(newScrollPx)));
        this.scrollOffsets.set(stateKey, newScrollPx);

        // Focus the newly revealed column so typing works immediately and windowActivated stays in sync
        const colWinIds = grid.columns[targetCol].windowIds;
        if (colWinIds && colWinIds.length > 0 && typeof workspace !== "undefined") {
            const targetWin = winById.get(colWinIds[0]);
            if (targetWin && workspace.activeWindow !== targetWin) {
                workspace.activeWindow = targetWin;
            }
        }
        return true;
    }

    handleCustomAction(action, window, output) {
        if (action === "scroll_left" || action === "scroll_right") {
            if (!output || !this.engine) return false;
            const desktop = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
            const surfaceId = WorkspaceUtils.computeSurfaceId(output, desktop);
            let windows = this.engine.windowOrderMap ? this.engine.windowOrderMap.get(surfaceId) : null;
            if (!windows || windows.length === 0) {
                windows = WindowFilter.getValidWindowsForSurface(output, desktop, this.engine) || [];
            }
            return this.scrollViewport(action === "scroll_right" ? "right" : "left", output, windows);
        }
        if (!window) return false;
        window._hilbertPendingNiriAction = action;
        return true;
    }
}
