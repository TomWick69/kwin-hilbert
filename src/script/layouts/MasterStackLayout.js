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

export class MasterStackLayout extends LayoutEngine {
    constructor(masterCount = 1, masterRatio = 0.55) {
        super("master-stack", "Master & Stack");
        this.masterCount = Math.max(1, masterCount || 1);
        this.defaultMasterRatio = masterRatio;
        this.masterRatios = new Map();       // surfaceId -> number
        this.stackHeightRatios = new Map();  // surfaceId -> Map<window, number>
    }

    _getKey(output, surfaceId = null) {
        if (surfaceId) return surfaceId;
        const cd = typeof workspace !== "undefined" ? workspace.currentDesktop : null;
        return WorkspaceUtils.computeSurfaceId(output, cd);
    }

    _getMasterRatio(key) {
        return this.masterRatios.has(key) ? this.masterRatios.get(key) : this.defaultMasterRatio;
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

    _getMinW(w, maxAllowedW) {
        let mw = 100;
        if (!w) return mw;
        const ms = w.minSize;
        if (ms && typeof ms.width === "number" && ms.width > mw && ms.width <= maxAllowedW) mw = Math.ceil(ms.width);
        const effW = w._hilbertMinEffectiveWidth;
        if (typeof effW === "number" && effW > mw && effW <= maxAllowedW) mw = Math.ceil(effW);
        return mw;
    }

    _getMinH(w, maxAllowedH) {
        if (!w) return 0;
        let mh = 0;
        const ms = w.minSize;
        if (ms && typeof ms.height === "number" && ms.height > 0 && ms.height <= maxAllowedH) mh = Math.ceil(ms.height);
        const effH = w._hilbertMinEffectiveHeight;
        if (typeof effH === "number" && effH > mh && effH <= maxAllowedH) mh = Math.ceil(effH);
        return mh;
    }

    _getStackWeights(key, stackWins) {
        const map = this.stackHeightRatios.get(key);
        const len = stackWins.length;
        const weights = new Array(len);
        for (let i = 0; i < len; i++) {
            const val = map ? map.get(stackWins[i]) : undefined;
            weights[i] = (typeof val === "number" && val > 0 && isFinite(val)) ? val : (1.0 / len);
        }
        return weights;
    }

    applyLayout(rootTile, windows, output, surfaceId = null) {
        const key = this._getKey(output, surfaceId);
        if (!windows || windows.length === 0 || !output) {
            this.masterRatios.delete(key);
            this.stackHeightRatios.delete(key);
            return;
        }

        const area = WorkspaceUtils.getUsableArea(output, windows[0]);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        if (windows.length === 1) {
            GeometryUtils.assignWindowRect(windows[0], {
                x: safeArea.x,
                y: safeArea.y,
                width: safeArea.width,
                height: safeArea.height
            });
            return;
        }

        const actualMasterCount = Math.max(1, Math.min(this.masterCount, windows.length - 1));
        const masterWins = windows.slice(0, actualMasterCount);
        const stackWins = windows.slice(actualMasterCount);
        const numStack = stackWins.length;

        const effInnerH = Math.min(gaps.innerHoriz, Math.max(0, safeArea.width - 40));
        const availW = Math.max(40, safeArea.width - effInnerH);

        let masterMinW = 100;
        for (let i = 0; i < masterWins.length; i++) {
            masterMinW = Math.max(masterMinW, this._getMinW(masterWins[i], safeArea.width));
        }
        let stackWinMinW = 100;
        for (let i = 0; i < numStack; i++) {
            stackWinMinW = Math.max(stackWinMinW, this._getMinW(stackWins[i], safeArea.width));
        }

        const ratio = this._getMasterRatio(key);
        let masterColW = Math.floor(availW * ratio);
        if (masterMinW + stackWinMinW <= availW) {
            masterColW = Math.max(masterMinW, Math.min(availW - stackWinMinW, masterColW));
        } else {
            const minBound = Math.min(20, Math.floor(availW / 2));
            masterColW = Math.max(minBound, Math.min(availW - minBound, Math.floor(availW * (masterMinW / Math.max(1, masterMinW + stackWinMinW)))));
        }
        const stackAreaW = Math.max(20, availW - masterColW);

        // Layout Master pane (supports masterCount >= 1)
        const masterMinsH = new Array(masterWins.length);
        for (let i = 0; i < masterWins.length; i++) {
            masterMinsH[i] = this._getMinH(masterWins[i], safeArea.height);
        }
        const masterDist = GeometryUtils.distributeSizes(safeArea.height, masterWins.length, gaps.innerVert, null, masterMinsH);
        let masterY = safeArea.y;
        for (let i = 0; i < masterWins.length; i++) {
            const mh = masterDist.sizes[i];
            GeometryUtils.assignWindowRect(masterWins[i], {
                x: safeArea.x,
                y: masterY,
                width: masterColW,
                height: mh
            });
            masterY += mh + masterDist.gap;
        }

        // Determine if the right Stack fits cleanly in 1 vertical column or needs multi-column wrapping to avoid overlap
        const stackMinsH = new Array(numStack);
        let sumHardMinH = 0;
        let maxSoftMinH = 0;
        for (let i = 0; i < numStack; i++) {
            const mh = this._getMinH(stackWins[i], safeArea.height);
            stackMinsH[i] = mh;
            sumHardMinH += mh;
            // KWin decorated windows have a 150px minimum frame height; wrap before vertical crowding hits it
            const softMh = Math.max(mh, 150);
            if (softMh > maxSoftMinH) maxSoftMinH = softMh;
        }

        const singleColHardNeed = sumHardMinH + (numStack > 1 ? (numStack - 1) * gaps.innerVert : 0);
        const singleColSoftNeed = numStack * 150 + (numStack > 1 ? (numStack - 1) * gaps.innerVert : 0);
        const needsWrap = (numStack > 1) && (singleColHardNeed > safeArea.height || singleColSoftNeed > safeArea.height);

        const stackStartX = safeArea.x + masterColW + effInnerH;

        if (!needsWrap) {
            // Classic single vertical Stack column honoring per-window minSize.height and stackHeightRatios
            const weights = this._getStackWeights(key, stackWins);
            const stackDist = GeometryUtils.distributeSizes(safeArea.height, numStack, gaps.innerVert, weights, stackMinsH);
            let curY = safeArea.y;
            for (let i = 0; i < numStack; i++) {
                const h = stackDist.sizes[i];
                GeometryUtils.assignWindowRect(stackWins[i], {
                    x: stackStartX,
                    y: curY,
                    width: stackAreaW,
                    height: h
                });
                curY += h + stackDist.gap;
            }
            return;
        }

        // Multi-column Stack wrapping: choose minimum sub-columns that fit inside safeArea.height without violating minSize.width
        const minSubColW = Math.max(150, stackWinMinW);
        const maxColsByWidth = Math.max(1, Math.floor((stackAreaW + gaps.innerHoriz) / (minSubColW + gaps.innerHoriz)));
        let numCols = 2;
        if (maxColsByWidth > 1) {
            // Compute how many windows can fit per column at max(realMinH, 150)
            const avgMinH = Math.max(150, Math.ceil(sumHardMinH / numStack));
            const maxPerCol = Math.max(1, Math.floor((safeArea.height + gaps.innerVert) / (avgMinH + gaps.innerVert)));
            numCols = Math.min(maxColsByWidth, Math.max(2, Math.ceil(numStack / maxPerCol)));
        } else {
            numCols = 1;
        }

        // Partition stack windows evenly across numCols sub-columns
        const colDist = GeometryUtils.distributeSizes(stackAreaW, numCols, gaps.innerHoriz, null, null);
        let curX = stackStartX;
        let idx = 0;
        for (let c = 0; c < numCols; c++) {
            const remainingCols = numCols - c;
            const remainingWins = numStack - idx;
            const countInCol = Math.ceil(remainingWins / remainingCols);
            const colWins = stackWins.slice(idx, idx + countInCol);
            const colMinsH = stackMinsH.slice(idx, idx + countInCol);
            idx += countInCol;

            const colW = colDist.sizes[c];
            const rowDist = GeometryUtils.distributeSizes(safeArea.height, colWins.length, gaps.innerVert, null, colMinsH);
            let curY = safeArea.y;
            for (let r = 0; r < colWins.length; r++) {
                const rh = rowDist.sizes[r];
                GeometryUtils.assignWindowRect(colWins[r], {
                    x: curX,
                    y: curY,
                    width: colW,
                    height: rh
                });
                curY += rh + rowDist.gap;
            }
            curX += colW + colDist.gap;
        }
    }

    resizeWindow(window, dir, step, output) {
        if (!window || !output) return false;
        const key = this._getKey(output);
        const area = WorkspaceUtils.getUsableArea(output, window);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        const list = (this.engine && this.engine.windowOrderMap) ? this.engine.windowOrderMap.get(key) : null;
        const winIdx = list ? list.indexOf(window) : -1;
        const actualMasterCount = list ? Math.max(1, Math.min(this.masterCount, Math.max(1, list.length - 1))) : this.masterCount;
        const isMaster = (winIdx === -1) ? true : (winIdx < actualMasterCount);

        if (dir === "left" || dir === "right") {
            const delta = (step || 40) / Math.max(200, safeArea.width);
            // Master window: right grows master (+), left shrinks master (-).
            // Stack window: right grows focused stack window (shrinks master, -), left shrinks stack (grows master, +).
            const baseSign = (dir === "right") ? 1 : -1;
            const sign = isMaster ? baseSign : -baseSign;
            const current = this._getMasterRatio(key);
            const next = Math.max(0.2, Math.min(0.85, current + sign * delta));
            this.masterRatios.set(key, next);
            return true;
        }

        if ((dir === "up" || dir === "down") && !isMaster && list && list.length > actualMasterCount + 1) {
            const stackWins = list.slice(actualMasterCount);
            const sIdx = stackWins.indexOf(window);
            if (sIdx === -1) return false;
            const n = stackWins.length;

            let map = this.stackHeightRatios.get(key);
            if (!map) {
                map = new Map();
                this.stackHeightRatios.set(key, map);
            }
            let sum = 0;
            for (let i = 0; i < n; i++) {
                let v = map.get(stackWins[i]);
                if (typeof v !== "number" || !isFinite(v) || v <= 0) v = 1.0 / n;
                map.set(stackWins[i], v);
                sum += v;
            }
            if (sum > 0 && Math.abs(sum - 1.0) > 1e-4) {
                for (let i = 0; i < n; i++) {
                    map.set(stackWins[i], map.get(stackWins[i]) / sum);
                }
            }

            const baseStep = Math.max(0.01, Math.min(0.4, (step || 40) / Math.max(200, safeArea.height)));
            let delta = (dir === "down") ? baseStep : -baseStep;
            const adjIdx = sIdx < n - 1 ? sIdx + 1 : sIdx - 1;
            const adjWin = stackWins[adjIdx];
            const curR = map.get(window);
            const adjR = map.get(adjWin);
            const minRatio = Math.min(0.1, 0.5 / n);

            if (delta > 0) {
                delta = Math.min(delta, Math.max(0, adjR - minRatio));
            } else {
                delta = -Math.min(-delta, Math.max(0, curR - minRatio));
            }
            if (delta === 0) return false;

            map.set(window, curR + delta);
            map.set(adjWin, adjR - delta);
            return true;
        }

        return false;
    }

    handleWindowInteractiveEvent(window, output, windows, isDrop = false) {
        if (!window || !windows || windows.length < 2) return;
        const geom = window.frameGeometry;
        if (!geom) return;

        const key = this._getKey(output);
        const area = WorkspaceUtils.getUsableArea(output, window);
        const gaps = this._getGaps();
        const safeArea = GeometryUtils.computeSafeArea(area, gaps);

        if (isDrop) {
            const gen = (this.engine && this.engine.configManager && typeof this.engine.configManager.getGeneralSettings === "function")
                ? this.engine.configManager.getGeneralSettings() : {};
            const dragAction = typeof gen.dragAction === "number" ? gen.dragAction : 0;
            const cell = window._hilbertCellRect;
            const movedPos = !cell || Math.abs(geom.x - cell.x) > 15 || Math.abs(geom.y - cell.y) > 15;
            if (dragAction === 1 && (window._hilbertInteractiveMoved || movedPos)) {
                return { float: true };
            }

            const centerX = geom.x + geom.width / 2.0;
            const centerY = geom.y + geom.height / 2.0;

            for (let i = 0; i < windows.length; i++) {
                const target = windows[i];
                if (target === window) continue;
                const tGeo = target._hilbertCellRect || target.frameGeometry;
                if (!tGeo) continue;

                if (centerX >= tGeo.x && centerX <= tGeo.x + tGeo.width && centerY >= tGeo.y && centerY <= tGeo.y + tGeo.height) {
                    if (this.engine && this.engine.registry) {
                        const entryA = this.engine.registry.getEntry(window);
                        const entryB = this.engine.registry.getEntry(target);
                        if (entryA && entryB && typeof entryA.layoutPosition === "number" && typeof entryB.layoutPosition === "number") {
                            const tempPos = entryA.layoutPosition;
                            entryA.layoutPosition = entryB.layoutPosition;
                            entryB.layoutPosition = tempPos;
                            print(`[Hilbert MasterStack] Swapped places between '${window.caption}' and '${target.caption}'`);
                            return;
                        }
                    }
                }
            }
        }

        // Mouse border drag resize (both live and on drop if resized without swapping)
        if (!isDrop && (!window.resize || window.move)) return;
        const cell = window._hilbertCellRect;
        if (!cell) return;

        const widthDiff = Math.abs(geom.width - cell.width);
        const heightDiff = Math.abs(geom.height - cell.height);
        if (widthDiff <= 6 && heightDiff <= 6) return;

        const actualMasterCount = Math.max(1, Math.min(this.masterCount, windows.length - 1));
        const winIdx = windows.indexOf(window);
        if (winIdx === -1) return;
        const isMaster = winIdx < actualMasterCount;

        if (widthDiff >= heightDiff) {
            const effInnerH = Math.min(gaps.innerHoriz, Math.max(0, safeArea.width - 40));
            const availW = Math.max(40, safeArea.width - effInnerH);
            const nextRatio = isMaster
                ? (geom.width / availW)
                : ((availW - geom.width) / availW);
            this.masterRatios.set(key, Math.max(0.2, Math.min(0.85, nextRatio)));
        } else if (!isMaster && windows.length > actualMasterCount + 1) {
            const stackWins = windows.slice(actualMasterCount);
            const sIdx = stackWins.indexOf(window);
            if (sIdx === -1) return;
            const n = stackWins.length;
            const totalUsableH = Math.max(20, safeArea.height - (n - 1) * gaps.innerVert);
            let map = this.stackHeightRatios.get(key);
            if (!map) {
                map = new Map();
                this.stackHeightRatios.set(key, map);
            }
            for (let i = 0; i < n; i++) {
                if (typeof map.get(stackWins[i]) !== "number") map.set(stackWins[i], 1.0 / n);
            }
            const minRatio = Math.min(0.1, 0.5 / n);
            const adjIdx = sIdx < n - 1 ? sIdx + 1 : sIdx - 1;
            const adjWin = stackWins[adjIdx];
            const curR = map.get(window);
            const adjR = map.get(adjWin);
            const targetR = Math.max(minRatio, Math.min(1.0 - minRatio * (n - 1), geom.height / totalUsableH));
            let diff = targetR - curR;
            if (diff > 0) diff = Math.min(diff, Math.max(0, adjR - minRatio));
            else diff = -Math.min(-diff, Math.max(0, curR - minRatio));
            map.set(window, curR + diff);
            map.set(adjWin, adjR - diff);
        }
    }
}
